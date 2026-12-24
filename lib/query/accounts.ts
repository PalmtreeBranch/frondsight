import { scoreOn, scoreSql } from "../insights/score.ts";
import { Params } from "../core/db.ts";
import { plural, type Site } from "../core/sites.ts";
import { count } from "../format.ts";
import { ask, askOne } from "./ask.ts";
import { conditionLabel } from "./conditions.ts";
import { accountSql, accountsWhere, filterLabel, groupOf, isActivity, silentSql, silentTests, type FilterKey, type Filters } from "./filters.ts";
import { listFunnels } from "./funnels.ts";

export interface AccountRow {
  id: string; props: Record<string, string | number | boolean>; created_at: Date | null; first_seen_at: Date | null; last_seen_at: Date | null; excluded: boolean; channel: string | null;
  events: number; activeDays: number; users: number; revenue: number;
  /** How likely it is to pay, from 1 to 5. Null for whoever paid, and while nobody knows. */ score: number | null;
}
/** `visited` is whether any visit of theirs is known. Somebody without a source was never seen on the website, or only long after their account began. */
export interface ListedAccount extends AccountRow { visited: boolean }
export type AccountStatus = "all" | "active" | "quiet" | "inactive" | "excluded";
export type AccountSort = "last_seen" | "created" | "events" | "revenue" | "likely";

const STATUS: Record<AccountStatus, string> = {
  all: "not a.excluded", active: "not a.excluded and a.last_seen_at > now() - interval '7 days'",
  quiet: "not a.excluded and a.last_seen_at <= now() - interval '7 days' and a.last_seen_at > now() - interval '30 days'",
  inactive: "not a.excluded and (a.last_seen_at is null or a.last_seen_at <= now() - interval '30 days')", excluded: "a.excluded",
};
const SORT: Record<AccountSort, string> = { last_seen: "a.last_seen_at desc nulls last", created: "coalesce(a.created_at, a.first_seen_at) desc nulls last", events: "most.value desc nulls last", revenue: "most.value desc nulls last", likely: "a.score desc nulls last, a.last_seen_at desc nulls last" };

/** The accounts of one page are chosen first, and only those are looked up in the events. */
export async function listAccounts(site: Site, options: { search?: string; status?: AccountStatus; sort?: AccountSort; page?: number; perPage?: number; filters?: Filters; /** Only these. */ ids?: string[] } = {}): Promise<{ rows: ListedAccount[]; total: number }> {
  const { search = "", status = "all", sort = "last_seen", page = 1, perPage = 50, filters = {}, ids } = options;
  const which = (params: Params) => {
    const where = [`a.site_id = ${params.add(site.id)}`, STATUS[status], ...accountSql(params, site.id, filters)];
    if (ids) where.push(`a.id = any(${params.add(ids)}::text[])`);
    if (search.trim()) { const term = params.add(search.trim().toLowerCase()); where.push(`(position(${term} in lower(a.id)) > 0 or position(${term} in lower(a.props::text)) > 0 or position(${term} in lower(coalesce(a.channel, ''))) > 0)`); }
    return where.join(" and ");
  };
  const params = new Params(), where = which(params), all = new Params(), currency = params.add(site.currency), month = "ts > now() - interval '30 days' and ts <= now()";
  const most = sort === "events" ? `left join (select account_id, count(*) as value from frondsight.events x where site_id = $1 and account_id is not null and ${month} and ${isActivity("x")} group by 1) most on most.account_id = a.id`
    : sort === "revenue" ? `left join (select account_id, sum(revenue) as value from frondsight.events where site_id = $1 and revenue is not null and currency = ${currency} group by 1) most on most.account_id = a.id` : "";
  const [rows, [{ total }]] = await Promise.all([
    ask<ListedAccount>(site.id, `
      with page as (select a.*, row_number() over (order by ${SORT[sort]}, a.id) as place from frondsight.accounts a ${most} where ${where} order by ${SORT[sort]}, a.id limit ${params.add(perPage)} offset ${params.add((Math.max(1, page) - 1) * perPage)})
      select a.id, a.props, a.created_at, a.first_seen_at, a.last_seen_at, a.excluded, a.channel, exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id) as visited, e.events, e.days as "activeDays", u.users, r.revenue, ${scoreOn(site) ? scoreSql(site) : "null::int"} as score
      from page a,
        lateral (select count(*) as events, count(distinct (ts at time zone ${params.add(site.timezone)})::date) as days from frondsight.events x where site_id = $1 and account_id = a.id and ${month} and ${isActivity("x")}) e,
        lateral (select count(*) as users from frondsight.users where site_id = $1 and account_id = a.id) u,
        lateral (select coalesce(sum(revenue), 0)::float8 as revenue from frondsight.events where site_id = $1 and account_id = a.id and revenue is not null and currency = ${currency}) r
      order by a.place`, params.values),
    ask<{ total: number }>(site.id, `select count(*) as total from frondsight.accounts a where ${which(all)}`, all.values),
  ]);
  return { rows, total };
}

export async function accountCounts(site: Site, filters: Filters = {}): Promise<Record<AccountStatus, number>> {
  const params = new Params(), where = [`a.site_id = ${params.add(site.id)}`, ...accountSql(params, site.id, filters)].join(" and ");
  const row = await askOne(site.id, `select ${Object.entries(STATUS).map(([key, test]) => `count(*) filter (where ${test}) as "${key}"`).join(", ")} from frondsight.accounts a where ${where}`, params.values);
  return row as Record<AccountStatus, number>;
}

export interface TimelineEvent { id: number; ts: Date; name: string; source: string; path: string | null; props: Record<string, unknown>; user_id: string | null; revenue: number | null; currency: string | null; device: string | null; country: string | null }

export async function accountTimeline(site: Site, accountId: string, options: { before?: number; limit?: number; hidePages?: boolean } = {}): Promise<TimelineEvent[]> {
  const params = new Params(), { before, limit = 100, hidePages } = options;
  return ask<TimelineEvent>(site.id, `
    select id, ts, name, source, path, props, user_id, revenue, currency, device, country from frondsight.events
    where site_id = ${params.add(site.id)} and account_id = ${params.add(accountId)} ${hidePages ? "and name <> '$pageview'" : ""}
      ${before ? `and (ts, id) < (select ts, id from frondsight.events where id = ${params.add(before)} and site_id = $1)` : ""}
    order by ts desc, id desc limit ${params.add(limit)}`, params.values);
}

export interface AccountDetail {
  account: AccountRow & { referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; landing_path: string | null; attributed_by: string | null; score_why: string[] | null };
  days: { date: string; events: number }[]; topEvents: { name: string; count: number; last: Date }[]; users: { id: string; last_seen_at: Date | null; events: number }[];
  funnels: { id: string; name: string; reached: number; steps: string[]; since: string; waiting: boolean }[];
}

export async function accountDetail(site: Site, accountId: string): Promise<AccountDetail | undefined> {
  const account = await askOne(site.id, `
    select a.*, ${scoreOn(site) ? scoreSql(site) : "null::int"} as score, (select count(*) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days' and ${isActivity("e")}) as events,
      (select count(distinct (ts at time zone $3)::date) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days' and ${isActivity("e")}) as "activeDays",
      (select count(*) from frondsight.users u where u.site_id = a.site_id and u.account_id = a.id) as users,
      (select coalesce(sum(revenue), 0)::float8 from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.currency = $4) as revenue
    from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId, site.timezone, site.currency]);
  if (!account) return undefined;
  const [days, topEvents, users, funnels] = await Promise.all([
    ask(site.id, `select to_char(d, 'YYYY-MM-DD') as date, coalesce(e.n, 0) as events
         from generate_series((now() at time zone $3)::date - 89, (now() at time zone $3)::date, interval '1 day') d
         left join (select (ts at time zone $3)::date as day, count(*) as n from frondsight.events x where site_id = $1 and account_id = $2 and ts > now() - interval '91 days' and ${isActivity("x")} group by 1) e on e.day = d::date order by d`, [site.id, accountId, site.timezone]),
    ask(site.id, "select name, count(*) as count, max(ts) as last from frondsight.events where site_id = $1 and account_id = $2 and name <> '$pageview' group by 1 order by 2 desc, 1 limit 12", [site.id, accountId]),
    ask(site.id, "select u.id, u.last_seen_at, (select count(*) from frondsight.events e where e.site_id = u.site_id and e.user_id = u.id) as events from frondsight.users u where site_id = $1 and account_id = $2 order by last_seen_at desc nulls last limit 50", [site.id, accountId]),
    accountFunnels(site, accountId),
  ]);
  return { account, days, topEvents, users, funnels } as AccountDetail;
}

/** Where this account stands in every saved account funnel, over its whole life. */
async function accountFunnels(site: Site, accountId: string): Promise<AccountDetail["funnels"]> {
  const funnels = (await listFunnels(site.id)).filter(funnel => funnel.entity === "account");
  const { walk } = await import("./funnel-math.ts");
  const { conditionSql } = await import("./conditions.ts");
  return (await Promise.all(funnels.map(async funnel => {
    const params = new Params(), tests = funnel.steps.map(step => conditionSql(step, params));
    const rows = await ask(site.id, `select 'x' as entity, (extract(epoch from e.ts) * 1000)::float8 as at, (${tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ")})::int as mask
      from frondsight.events e where e.site_id = ${params.add(site.id)} and e.account_id = ${params.add(accountId)} and (${tests.join(" or ")}) order by e.ts, 3`, params.values);
    const lowest = (mask: number) => mask & -mask;
    rows.sort((a, b) => a.at - b.at || lowest(a.mask) - lowest(b.mask));
    const [progress] = walk(rows as any, funnel.steps.length, funnel.window_hours * 3_600_000, { from: -Infinity, to: Infinity }, funnel.ordering);
    return {
      id: funnel.id, name: funnel.name, steps: funnel.steps.map(step => step.label || conditionLabel(step)), reached: progress?.reached ?? 0,
      since: progress ? new Date(progress.times[progress.times.length - 1]).toISOString() : "", waiting: progress ? progress.entered + funnel.window_hours * 3_600_000 > Date.now() : false,
    };
  }))).filter(funnel => funnel.reached > 0);
}

export interface ProductTotals { active: number; created: number; revenue: number; paying: number; leads: number }

/** Whether an account did anything in a period. One of its events says so, which is a tenth of the work of telling the accounts of all events apart. */
const activeIn = (account: string, from: string, to: string) => `exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = ${account} and e.ts >= ${from} and e.ts < ${to} and ${isActivity("e")})`;

export async function productTotals(site: Site, from: Date, to: Date): Promise<ProductTotals> {
  return (await askOne<ProductTotals>(site.id, `
    select (select count(*) from frondsight.accounts a where a.site_id = $1 and not a.excluded and ${activeIn("a.id", "$2", "$3")}) as active,
      (select count(*) from frondsight.accounts a where a.site_id = $1 and not a.excluded and a.created_at >= $2 and a.created_at < $3) as created,
      (select count(*) from frondsight.leads l left join frondsight.accounts a on a.site_id = l.site_id and a.id = l.account_id where l.site_id = $1 and l.at >= $2 and l.at < $3 and not coalesce(a.excluded, false)) as leads,
      r.revenue, r.paying
    from (select coalesce(sum(e.revenue), 0)::float8 as revenue, count(distinct e.account_id) filter (where e.revenue > 0) as paying from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
      where e.site_id = $1 and e.ts >= $2 and e.ts < $3 and e.revenue is not null and e.currency = $4 and not coalesce(a.excluded, false)) r`, [site.id, from, to, site.currency]))!;
}

/** The accounts that pass the filters: how many did something in a period, signed up in it and paid in it. What hangs on a visit, such as leads and revenue, is in `outcomes`. */
export async function accountTotals(site: Site, from: Date, to: Date, filters: Filters): Promise<Pick<ProductTotals, "active" | "created" | "paying">> {
  const params = new Params(), who = accountsWhere(params, site.id, filters), start = params.add(from), end = params.add(to);
  return (await askOne<ProductTotals>(site.id, `with who as materialized (select a.id, a.created_at from frondsight.accounts a where ${who})
    select (select count(*) from who where ${activeIn("who.id", start, end)}) as active, (select count(*) from who where who.created_at >= ${start} and who.created_at < ${end}) as created,
      (select count(distinct e.account_id) from frondsight.events e join who on who.id = e.account_id where e.site_id = $1 and e.ts >= ${start} and e.ts < ${end} and e.revenue > 0 and e.currency = ${params.add(site.currency)}) as paying`, params.values))!;
}

/** Those of whom nobody knows what the filters ask, such as the country of an account that no visit is known of. They are left out, and what goes by accounts says so. */
export interface Silent { /** What nobody knows. */ keys: FilterKey[]; many: number; of: number }
/** Of none of them it is known, so whatever is counted says nothing. */
export const allSilent = (silent: Silent | null): silent is Silent => silent !== null && silent.many === silent.of;
/** Counts them in `from`, with the tests of `silentTests`. */
export async function silentIn(siteId: string, asked: [FilterKey, string][], from: string, values: unknown[]): Promise<Silent | null> {
  if (!asked.length) return null;
  const row = (await askOne<{ many: number; of: number; each: number[] }>(siteId, `select count(*) filter (where ${asked.map(([, test]) => test).join(" or ")}) as many, count(*) as of, array[${asked.map(([, test]) => `count(*) filter (where ${test})`).join(", ")}]::int[] as each from ${from}`, values))!;
  return row.many ? { keys: asked.flatMap(([key], i) => (row.each[i] > 0 ? [key] : [])), many: row.many, of: row.of } : null;
}
export const silentAccounts = (site: Pick<Site, "id">, filters: Filters) => silentIn(site.id, silentTests(filters, key => silentSql(key, "a")), "frondsight.accounts a where a.site_id = $1 and not a.excluded", [site.id]);
const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });
/** The same in a sentence. Without it these accounts would seem to be somewhere else. `noun` is what they are, such as what the site calls an account. `so` is what follows where it goes for all of them, on a page that is not a list of them. Where one came from is all known or not at all, by whether its first visit is. */
export function silentWords({ keys, many, of }: Silent, noun: string, so?: string): string {
  const what = LIST.format([...new Set(keys.map(key => `the ${groupOf(key) === "from" || key === "entry" ? "visit behind them" : filterLabel(key).toLowerCase()}`))]);
  return allSilent({ keys, many, of }) ? `Nobody knows ${what} for any ${so ? noun : `of these ${plural(noun)}`}, so ${so ?? "none can be shown here"}.` : `For ${count(many)} of ${count(of)} ${plural(noun)} nobody knows ${what}, so ${many === 1 ? "it is" : "they are"} left out.`;
}

export const propKeys = async (siteId: string) => (await ask<{ key: string }>(siteId, "select key from frondsight.accounts a, jsonb_object_keys(a.props) key where site_id = $1 group by 1 order by count(*) desc, 1 limit 50", [siteId])).map(row => row.key);
