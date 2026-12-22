import { one, Params, sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { conditionLabel } from "./conditions.ts";
import { listFunnels } from "./funnels.ts";
import type { Range } from "./range.ts";

export interface AccountRow {
  id: string; props: Record<string, string | number | boolean>; created_at: Date | null; first_seen_at: Date | null; last_seen_at: Date | null; excluded: boolean; channel: string | null;
  events: number; activeDays: number; users: number; revenue: number;
}
export type AccountStatus = "all" | "active" | "quiet" | "inactive" | "excluded";
export type AccountSort = "last_seen" | "created" | "events" | "revenue";

const STATUS: Record<AccountStatus, string> = {
  all: "not a.excluded", active: "not a.excluded and a.last_seen_at > now() - interval '7 days'",
  quiet: "not a.excluded and a.last_seen_at <= now() - interval '7 days' and a.last_seen_at > now() - interval '30 days'",
  inactive: "not a.excluded and (a.last_seen_at is null or a.last_seen_at <= now() - interval '30 days')", excluded: "a.excluded",
};
const SORT: Record<AccountSort, string> = { last_seen: "a.last_seen_at desc nulls last", created: "coalesce(a.created_at, a.first_seen_at) desc nulls last", events: "events desc", revenue: "revenue desc" };

export async function listAccounts(site: Site, options: { search?: string; status?: AccountStatus; sort?: AccountSort; page?: number; perPage?: number } = {}) {
  const { search = "", status = "all", sort = "last_seen", page = 1, perPage = 50 } = options;
  const params = new Params();
  const where = [`a.site_id = ${params.add(site.id)}`, STATUS[status]];
  if (search.trim()) { const term = params.add(search.trim().toLowerCase()); where.push(`(position(${term} in lower(a.id)) > 0 or position(${term} in lower(a.props::text)) > 0 or position(${term} in lower(coalesce(a.channel, ''))) > 0)`); }
  const currency = params.add(site.currency);
  const rows = await sql<AccountRow & { total: number }>(`
    select a.id, a.props, a.created_at, a.first_seen_at, a.last_seen_at, a.excluded, a.channel, coalesce(e.events, 0) as events, coalesce(e.days, 0) as "activeDays",
      (select count(*) from frondsight.users u where u.site_id = a.site_id and u.account_id = a.id) as users, coalesce(r.revenue, 0)::float8 as revenue, count(*) over () as total
    from frondsight.accounts a
    left join (select account_id, count(*) as events, count(distinct (ts at time zone ${params.add(site.timezone)})::date) as days from frondsight.events where site_id = $1 and account_id is not null and ts > now() - interval '30 days' and ts <= now() group by 1) e on e.account_id = a.id
    left join (select account_id, sum(revenue) as revenue from frondsight.events where site_id = $1 and revenue is not null and currency = ${currency} group by 1) r on r.account_id = a.id
    where ${where.join(" and ")} order by ${SORT[sort]}, a.id limit ${params.add(perPage)} offset ${params.add((Math.max(1, page) - 1) * perPage)}`, params.values);
  return { rows, total: rows[0]?.total ?? 0 };
}

export async function accountCounts(site: Site): Promise<Record<AccountStatus, number>> {
  const row = await one(`select ${Object.entries(STATUS).map(([key, test]) => `count(*) filter (where ${test}) as "${key}"`).join(", ")} from frondsight.accounts a where site_id = $1`, [site.id]);
  return row as Record<AccountStatus, number>;
}

export interface TimelineEvent { id: number; ts: Date; name: string; source: string; path: string | null; props: Record<string, unknown>; user_id: string | null; revenue: number | null; currency: string | null; device: string | null; country: string | null }

export async function accountTimeline(site: Site, accountId: string, options: { before?: number; limit?: number; hidePages?: boolean } = {}): Promise<TimelineEvent[]> {
  const params = new Params(), { before, limit = 100, hidePages } = options;
  return sql<TimelineEvent>(`
    select id, ts, name, source, path, props, user_id, revenue, currency, device, country from frondsight.events
    where site_id = ${params.add(site.id)} and account_id = ${params.add(accountId)} ${hidePages ? "and name <> '$pageview'" : ""}
      ${before ? `and (ts, id) < (select ts, id from frondsight.events where id = ${params.add(before)} and site_id = $1)` : ""}
    order by ts desc, id desc limit ${params.add(limit)}`, params.values);
}

export interface AccountDetail {
  account: AccountRow & { referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; landing_path: string | null; attributed_by: string | null };
  days: { date: string; events: number }[]; topEvents: { name: string; count: number; last: Date }[]; users: { id: string; last_seen_at: Date | null; events: number }[];
  funnels: { id: string; name: string; reached: number; steps: string[]; since: string; waiting: boolean }[];
}

export async function accountDetail(site: Site, accountId: string): Promise<AccountDetail | undefined> {
  const account = await one(`
    select a.*, (select count(*) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days') as events,
      (select count(distinct (ts at time zone $3)::date) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and ts > now() - interval '30 days') as "activeDays",
      (select count(*) from frondsight.users u where u.site_id = a.site_id and u.account_id = a.id) as users,
      (select coalesce(sum(revenue), 0)::float8 from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.currency = $4) as revenue
    from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId, site.timezone, site.currency]);
  if (!account) return undefined;
  const [days, topEvents, users, funnels] = await Promise.all([
    sql(`select to_char(d, 'YYYY-MM-DD') as date, coalesce(e.n, 0) as events
         from generate_series((now() at time zone $3)::date - 89, (now() at time zone $3)::date, interval '1 day') d
         left join (select (ts at time zone $3)::date as day, count(*) as n from frondsight.events where site_id = $1 and account_id = $2 and ts > now() - interval '91 days' group by 1) e on e.day = d::date order by d`, [site.id, accountId, site.timezone]),
    sql("select name, count(*) as count, max(ts) as last from frondsight.events where site_id = $1 and account_id = $2 and name <> '$pageview' group by 1 order by 2 desc limit 12", [site.id, accountId]),
    sql("select u.id, u.last_seen_at, (select count(*) from frondsight.events e where e.site_id = u.site_id and e.user_id = u.id) as events from frondsight.users u where site_id = $1 and account_id = $2 order by last_seen_at desc nulls last limit 50", [site.id, accountId]),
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
    const rows = await sql(`select 'x' as entity, (extract(epoch from e.ts) * 1000)::float8 as at, (${tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ")})::int as mask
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

export interface ProductTotals { active: number; created: number; revenue: number; paying: number }

export async function productTotals(site: Site, from: Date, to: Date): Promise<ProductTotals> {
  return (await one<ProductTotals>(`
    select (select count(distinct e.account_id) from frondsight.events e join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id and not a.excluded where e.site_id = $1 and e.ts >= $2 and e.ts < $3) as active,
      (select count(*) from frondsight.accounts a where a.site_id = $1 and not a.excluded and a.created_at >= $2 and a.created_at < $3) as created,
      r.revenue, r.paying
    from (select coalesce(sum(e.revenue), 0)::float8 as revenue, count(distinct e.account_id) filter (where e.revenue > 0) as paying from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
      where e.site_id = $1 and e.ts >= $2 and e.ts < $3 and e.revenue is not null and e.currency = $4 and not coalesce(a.excluded, false)) r`, [site.id, from, to, site.currency]))!;
}

export const propKeys = async (siteId: string) => (await sql<{ key: string }>("select key from frondsight.accounts a, jsonb_object_keys(a.props) key where site_id = $1 group by 1 order by count(*) desc, 1 limit 50", [siteId])).map(row => row.key);

export type RevenueBy = "channel" | "utm_source" | "utm_campaign" | "referrer_host" | "landing_path" | `prop:${string}`;
export interface RevenueRow { value: string; revenue: number; paying: number; accounts: number }
export interface RevenueReport {
  totals: ProductTotals; previous: ProductTotals; rows: RevenueRow[]; series: { at: string; revenue: number }[]; unattributed: number;
  otherCurrencies: { currency: string; revenue: number }[]; medianDaysToPay: number | null; recent: { id: number; ts: Date; account_id: string | null; name: string; revenue: number; source: string; channel: string | null; props: Record<string, unknown> | null }[];
}

/** Money by where the account first came from. Refunds count as negative amounts. */
export async function revenueReport(site: Site, range: Range, by: RevenueBy = "channel"): Promise<RevenueReport> {
  const field = by.startsWith("prop:") ? "a.props ->> $5" : `a.${["channel", "utm_source", "utm_campaign", "referrer_host", "landing_path"].includes(by) ? by : "channel"}`;
  const prop = by.startsWith("prop:") ? by.slice(5) : "";
  const money = "e.site_id = $1 and e.revenue is not null and e.ts >= $2 and e.ts < $3 and not coalesce(a.excluded, false)";
  const join = "frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id";
  const [totals, previous, rows, series, other, pay, recent] = await Promise.all([
    productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo),
    sql<RevenueRow>(`
      with money as (select coalesce(${field}, 'Unknown') as value, sum(e.revenue)::float8 as revenue, count(distinct e.account_id) filter (where e.revenue > 0) as paying from ${join} where ${money} and e.currency = $4 and $5::text is not null group by 1),
      born as (select coalesce(${field}, 'Unknown') as value, count(*) as accounts from frondsight.accounts a where a.site_id = $1 and not a.excluded and a.created_at >= $2 and a.created_at < $3 group by 1)
      select coalesce(m.value, b.value) as value, coalesce(m.revenue, 0) as revenue, coalesce(m.paying, 0) as paying, coalesce(b.accounts, 0) as accounts from money m full join born b on b.value = m.value order by 2 desc, 4 desc, 1 limit 100`,
      [site.id, range.from, range.to, site.currency, prop]),
    sql(`with slots as (select generate_series(date_trunc('${range.bucket}', $2::timestamptz at time zone $5), date_trunc('${range.bucket}', ($3::timestamptz - interval '1 second') at time zone $5), interval '1 ${range.bucket}') as slot),
      data as (select date_trunc('${range.bucket}', e.ts at time zone $5) as slot, sum(e.revenue)::float8 as revenue from ${join} where ${money} and e.currency = $4 group by 1)
      select to_char(slot, 'YYYY-MM-DD"T"HH24:MI') as at, coalesce(revenue, 0) as revenue from slots left join data using (slot) order by slot`, [site.id, range.from, range.to, site.currency, site.timezone]),
    sql(`select e.currency, sum(e.revenue)::float8 as revenue from ${join} where ${money} and e.currency <> $4 group by 1 order by 1`, [site.id, range.from, range.to, site.currency]),
    one(`select percentile_cont(0.5) within group (order by extract(epoch from p.first - a.created_at) / 86400) as days from frondsight.accounts a
      join (select account_id, min(ts) as first from frondsight.events where site_id = $1 and revenue > 0 group by 1) p on p.account_id = a.id
      where a.site_id = $1 and not a.excluded and p.first >= a.created_at and p.first >= $2 and p.first < $3`, [site.id, range.from, range.to]),
    sql(`select e.id, e.ts, e.account_id, e.name, e.revenue, e.source, a.channel, a.props from ${join} where ${money} and e.currency = $4 order by e.ts desc limit 25`, [site.id, range.from, range.to, site.currency]),
  ]);
  return { totals, previous, rows, series, unattributed: rows.find(row => row.value === "Unknown")?.revenue ?? 0, otherCurrencies: other, medianDaysToPay: pay?.days ?? null, recent } as RevenueReport;
}

