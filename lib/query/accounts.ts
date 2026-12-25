import { scoreOn, scoreSql } from "../insights/score.ts";
import { Params } from "../core/db.ts";
import { plural, type Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { count } from "../format.ts";
import { ask, askOne } from "./ask.ts";
import { accountSql, accountsWhere, filterLabel, groupOf, isActivity, silentSql, silentTests, type FilterKey, type Filters } from "./filters.ts";
import { doneAt, gapsOf, isWaiting, listFunnels, stepLabel } from "./funnels.ts";
import { accountDays, type ActiveDay } from "./timeline.ts";

export interface AccountRow {
  id: string; props: Record<string, string | number | boolean>; created_at: Date | null; first_seen_at: Date | null; last_seen_at: Date | null; excluded: boolean; channel: string | null;
  events: number; activeDays: number; users: number; revenue: number;
  /** How likely it is to pay, from 1 to 5. Null for whoever paid, and while nobody knows. */ score: number | null;
  /** Where the visit was that brought it, and on what. */ country: string | null; device: string | null; browser: string | null; os: string | null;
  /** When it paid first, and when it was seen first in a visit. Without a source it never was, or only long after it began. */ firstPaid: Date | null; firstVisit: Date | null; trialEnds: Date | null; canceled: Date | null; /** Until when it has what it cancelled. */ runsUntil: Date | null;
  /** The one of its users whom the search is about. */ user: string | null;
}
export type AccountStatus = "all" | "active" | "quiet" | "inactive" | "excluded";
export type AccountSort = "last_seen" | "created" | "events" | "revenue" | "likely" | "first_paid" | "trial_ends" | "canceled";
export const SORTS: AccountSort[] = ["last_seen", "created", "events", "revenue", "likely", "first_paid", "trial_ends", "canceled"];
/** Who pays. Whoever cancelled stays a customer, because they paid. "Subscribed" is for those who pay now. */
export const PAYS = {
  customers: { label: "Customers", hint: "Paid at some time, also when they have cancelled since.", sort: "first_paid" },
  subscribed: { label: "Subscribed", hint: "Pay for a subscription now, in the currency of the site.", sort: "last_seen" },
  trial: { label: "On trial", hint: "Try a subscription and have not cancelled it. The next to end stands first.", sort: "trial_ends" },
  cancelled: { label: "Cancelled", hint: "Paid for a subscription, and have ended or cancelled every one. The last to cancel stands first.", sort: "canceled" },
} as const satisfies Record<string, { label: string; hint: string; sort: AccountSort }>;
export type Pays = keyof typeof PAYS;
export const isPays = (value: unknown): value is Pays => typeof value === "string" && Object.hasOwn(PAYS, value);

const STATUS: Record<AccountStatus, string> = {
  all: "not a.excluded", active: "not a.excluded and a.last_seen_at > now() - interval '7 days'",
  quiet: "not a.excluded and a.last_seen_at <= now() - interval '7 days' and a.last_seen_at > now() - interval '30 days'",
  inactive: "not a.excluded and (a.last_seen_at is null or a.last_seen_at <= now() - interval '30 days')", excluded: "a.excluded",
};
/** The subscriptions of account `a`. One that costs nothing is none that somebody pays for, and one whose first payment after the trial has not come in is none yet. */
const subs = (test: string) => `exists (select 1 from frondsight.subscriptions s where s.site_id = a.site_id and s.account_id = a.id and ${test})`, TRIES = "s.status = 'trial' and s.canceled_at is null and s.ends_at is null and (s.trial_ends_at is null or s.trial_ends_at > now())";
const COST = "exists (select 1 from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.monthly > 0 and c.how <> 'planned' and c.at <= now())";
const payTests = (params: Params, siteId: string, pays: Pays, currency: string): string[] => pays === "customers" ? accountSql(params, siteId, { reached: "paid" }) : pays === "subscribed" ? [subs(`s.status in ('active', 'late') and s.monthly > 0 and s.currency = ${params.add(currency)} and ${COST}`)]
  : pays === "trial" ? [subs(TRIES)] : [subs(COST), `not ${subs(`${COST} and s.status <> 'ended' and s.canceled_at is null and s.ends_at is null`)}`];
/** When accounts paid first, by the same rule as the path of one. */
const firstPaid = (site: string, which = "") => `(select account_id, min(at) as value from (select e.account_id, e.ts as at from frondsight.events e where e.site_id = ${site} and e.revenue > 0 and e.account_id is not null${which && ` and e.account_id = ${which}`}
  union all select s.account_id, c.at from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id where s.site_id = ${site} and s.account_id is not null${which && ` and s.account_id = ${which}`} and c.monthly > 0 and c.how <> 'planned' and c.at <= now()) x group by 1)`;
const SORT: Record<AccountSort, string> = { last_seen: "a.last_seen_at desc nulls last", created: "coalesce(a.created_at, a.first_seen_at) desc nulls last", events: "most.value desc nulls last", revenue: "most.value desc nulls last", likely: "a.score desc nulls last, a.last_seen_at desc nulls last",
  first_paid: "most.value desc nulls last", trial_ends: "most.value asc nulls last", canceled: "most.value desc nulls last" };
const MOST: Partial<Record<AccountSort, string>> = {
  first_paid: firstPaid("$1"), trial_ends: `(select s.account_id, min(s.trial_ends_at) as value from frondsight.subscriptions s where s.site_id = $1 and ${TRIES} group by 1)`,
  canceled: "(select s.account_id, max(coalesce(s.canceled_at, s.ended_at)) as value from frondsight.subscriptions s where s.site_id = $1 group by 1)",
};
/** Whether one of its users fits a search, by the id or what stands about them. */
const userFits = (term: string) => `u.site_id = a.site_id and u.account_id = a.id and u.id <> a.id and (position(${term} in lower(u.id)) > 0 or position(${term} in lower(u.props::text)) > 0)`;

/** Thirty times 24 hours back from noon touch 31 dates, and nobody was active on 31 of 30 days, so the days are counted up to 30. The accounts of one page are chosen first, and only those are looked up in the events. */
export async function listAccounts(site: Site, options: { search?: string; status?: AccountStatus; sort?: AccountSort; page?: number; perPage?: number; filters?: Filters; pays?: Pays | null; /** Only these. */ ids?: string[] } = {}): Promise<{ rows: AccountRow[]; total: number }> {
  const { search = "", status = "all", sort = "last_seen", page = 1, perPage = 50, filters = {}, pays, ids } = options, term = search.trim().toLowerCase();
  const which = (params: Params) => {
    const where = [`a.site_id = ${params.add(site.id)}`, STATUS[status], ...accountSql(params, site.id, filters), ...(pays ? payTests(params, site.id, pays, site.currency) : [])];
    if (ids) where.push(`a.id = any(${params.add(ids)}::text[])`);
    if (term) { const text = params.add(term); where.push(`(position(${text} in lower(a.id)) > 0 or position(${text} in lower(a.props::text)) > 0 or position(${text} in lower(coalesce(a.channel, ''))) > 0 or exists (select 1 from frondsight.users u where ${userFits(text)}))`); }
    return where.join(" and ");
  };
  const params = new Params(), where = which(params), all = new Params(), currency = params.add(site.currency), month = "ts > now() - interval '30 days' and ts <= now()";
  const most = sort === "events" ? `left join (select account_id, count(*) as value from frondsight.events x where site_id = $1 and account_id is not null and ${month} and ${isActivity("x")} group by 1) most on most.account_id = a.id`
    : sort === "revenue" ? `left join (select account_id, sum(revenue) as value from frondsight.events where site_id = $1 and revenue is not null and currency = ${currency} group by 1) most on most.account_id = a.id` : MOST[sort] ? `left join ${MOST[sort]} most on most.account_id = a.id` : "";
  const [rows, [{ total }]] = await Promise.all([
    ask<AccountRow>(site.id, `
      with page as (select a.*, row_number() over (order by ${SORT[sort]}, a.id) as place from frondsight.accounts a ${most} where ${where} order by ${SORT[sort]}, a.id limit ${params.add(perPage)} offset ${params.add((Math.max(1, page) - 1) * perPage)})
      select a.id, a.props, a.created_at, a.first_seen_at, a.last_seen_at, a.excluded, a.channel, e.events, e.days as "activeDays", u.users, r.revenue, ${scoreOn(site) ? scoreSql(site) : "null::int"} as score, a.country, a.device, a.browser, a.os,
        p.value as "firstPaid", (select min(s.started_at) from frondsight.sessions s where s.site_id = a.site_id and s.account_id = a.id) as "firstVisit", t.ends as "trialEnds", c.canceled, c.until as "runsUntil",
        ${term ? `(select u.id from frondsight.users u where ${userFits(params.add(term))} order by u.last_seen_at desc nulls last limit 1)` : "null::text"} as user
      from page a left join lateral ${firstPaid("$1", "a.id")} p on true
        left join lateral (select min(s.trial_ends_at) as ends from frondsight.subscriptions s where s.site_id = a.site_id and s.account_id = a.id and ${TRIES}) t on true
        left join lateral (select max(coalesce(s.canceled_at, s.ended_at)) as canceled, max(coalesce(s.ended_at, s.ends_at)) as until from frondsight.subscriptions s where s.site_id = a.site_id and s.account_id = a.id having bool_and(s.status = 'ended' or s.canceled_at is not null or s.ends_at is not null)) c on true,
        lateral (select count(*) as events, least(30, count(distinct (ts at time zone ${params.add(site.timezone)})::date)) as days from frondsight.events x where site_id = $1 and account_id = a.id and ${month} and ${isActivity("x")}) e,
        lateral (select count(*) as users from frondsight.users where site_id = $1 and account_id = a.id) u,
        lateral (select coalesce(sum(revenue), 0)::float8 as revenue from frondsight.events where site_id = $1 and account_id = a.id and revenue is not null and currency = ${currency}) r
      order by a.place`, params.values),
    ask<{ total: number }>(site.id, `select count(*) as total from frondsight.accounts a where ${which(all)}`, all.values),
  ]);
  return { rows, total };
}

/** A user who belongs to no account, by the whole id. A search among accounts finds nobody then, and can say why. */
export const loneUser = async (siteId: string, search: string): Promise<string | null> => (search.trim() ? (await askOne<{ id: string }>(siteId, "select id from frondsight.users where site_id = $1 and id = $2 and account_id is null", [siteId, search.trim()]))?.id ?? null : null);

export async function accountCounts(site: Site, filters: Filters = {}, pays?: Pays | null): Promise<Record<AccountStatus, number>> {
  const params = new Params(), where = [`a.site_id = ${params.add(site.id)}`, ...accountSql(params, site.id, filters), ...(pays ? payTests(params, site.id, pays, site.currency) : [])].join(" and ");
  const row = await askOne(site.id, `select ${Object.entries(STATUS).map(([key, test]) => `count(*) filter (where ${test}) as "${key}"`).join(", ")} from frondsight.accounts a where ${where}`, params.values);
  return row as Record<AccountStatus, number>;
}

export interface TimelineEvent { id: number; ts: Date; name: string; source: string; path: string | null; props: Record<string, unknown>; user_id: string | null; revenue: number | null; currency: string | null; device: string | null; country: string | null }

export async function accountTimeline(site: Site, accountId: string, options: { before?: number; limit?: number; hidePages?: boolean; user?: string } = {}): Promise<TimelineEvent[]> {
  const params = new Params(), { before, limit = 100, hidePages, user } = options;
  return ask<TimelineEvent>(site.id, `
    select id, ts, name, source, path, props, user_id, revenue, currency, device, country from frondsight.events
    where site_id = ${params.add(site.id)} and account_id = ${params.add(accountId)} ${hidePages ? "and name <> '$pageview'" : ""} ${user ? `and user_id = ${params.add(user)}` : ""}
      ${before ? `and (ts, id) < (select ts, id from frondsight.events where id = ${params.add(before)} and site_id = $1)` : ""}
    order by ts desc, id desc limit ${params.add(limit)}`, params.values);
}

export interface AccountDetail {
  account: AccountRow & { referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; landing_path: string | null; attributed_by: string | null; score_why: string[] | null; region: string | null; hostname: string | null };
  /** The last half year, for one person when that was asked. */ days: ActiveDay[]; topEvents: { name: string; count: number; last: Date }[]; users: { id: string; last_seen_at: Date | null; events: number; props: Record<string, unknown> }[];
  funnels: { id: string; name: string; reached: number; steps: string[]; since: string; waiting: boolean }[];
}

export async function accountDetail(site: Site, accountId: string, user?: string | null): Promise<AccountDetail | undefined> {
  const account = await askOne(site.id, `
    select a.*, ${scoreOn(site) ? scoreSql(site) : "null::int"} as score, (select count(*) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days' and ${isActivity("e")}) as events,
      (select least(30, count(distinct (ts at time zone $3)::date)) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days' and ${isActivity("e")}) as "activeDays",
      (select count(*) from frondsight.users u where u.site_id = a.site_id and u.account_id = a.id) as users,
      (select coalesce(sum(revenue), 0)::float8 from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.currency = $4) as revenue
    from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId, site.timezone, site.currency]);
  if (!account) return undefined;
  const [days, topEvents, users, funnels] = await Promise.all([
    accountDays(site, accountId, user),
    ask(site.id, "select name, count(*) as count, max(ts) as last from frondsight.events where site_id = $1 and account_id = $2 and name <> '$pageview' group by 1 order by 2 desc, 1 limit 12", [site.id, accountId]),
    ask(site.id, "select u.id, u.last_seen_at, u.props, (select count(*) from frondsight.events e where e.site_id = u.site_id and e.user_id = u.id) as events from frondsight.users u where site_id = $1 and account_id = $2 order by last_seen_at desc nulls last limit 50", [site.id, accountId]),
    accountFunnels(site, accountId),
  ]);
  return { account, days, topEvents, users, funnels } as AccountDetail;
}

/** Where this account stands in every saved account funnel, over its whole life. */
async function accountFunnels(site: Site, accountId: string): Promise<AccountDetail["funnels"]> {
  const funnels = (await listFunnels(site.id)).filter(funnel => funnel.entity === "account" && !funnel.off_at), now = new Date();
  const { walk } = await import("./funnel-math.ts");
  const { conditionSql } = await import("./conditions.ts");
  const called = await titles(site.id);
  return (await Promise.all(funnels.map(async funnel => {
    const params = new Params(), tests = funnel.steps.map(step => conditionSql(step, params));
    const rows = await ask(site.id, `select 'x' as entity, (extract(epoch from ${doneAt("e")}) * 1000)::float8 as at, (${tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ")})::int as mask
      from frondsight.events e where e.site_id = ${params.add(site.id)} and e.account_id = ${params.add(accountId)} and (${tests.join(" or ")}) order by e.ts, 3`, params.values);
    const lowest = (mask: number) => mask & -mask;
    rows.sort((a, b) => a.at - b.at || lowest(a.mask) - lowest(b.mask));
    const [progress] = walk(rows as any, funnel.steps.length, funnel.window_hours * 3_600_000, { from: -Infinity, to: Infinity }, funnel.ordering, undefined, gapsOf(funnel, now));
    return {
      id: funnel.id, name: funnel.name, steps: funnel.steps.map(step => stepLabel(step, called)), reached: progress?.reached ?? 0,
      since: progress ? new Date(progress.times[progress.times.length - 1]).toISOString() : "", waiting: progress ? isWaiting(progress, funnel.window_hours * 3_600_000, now) : false,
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
