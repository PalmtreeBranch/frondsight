import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "./ask.ts";
import { DIMENSIONS, NONE, notExcluded, sessionWhere, type Dimension, type Filters } from "./filters.ts";
import type { Range } from "./range.ts";

export interface WebTotals { visitors: number; visits: number; pageviews: number; bounceRate: number; duration: number }

const totalsSql = (where: string) => `
  select count(distinct s.visitor_id) as visitors, count(*) as visits, coalesce(sum(s.pageviews), 0) as pageviews,
    coalesce(avg((s.pageviews <= 1 and s.custom_events = 0)::int), 0)::float8 as "bounceRate",
    coalesce(avg(extract(epoch from s.last_at - s.started_at)), 0)::float8 as duration
  from frondsight.sessions s where ${where}`;

async function totals(site: Site, from: Date, to: Date, filters: Filters): Promise<WebTotals> {
  const params = new Params();
  return (await ask<WebTotals>(site.id, totalsSql(sessionWhere(params, site.id, from, to, filters)), params.values))[0];
}

export interface SeriesPoint { at: string; visitors: number; visits: number; pageviews: number; bounceRate: number; duration: number }

/** Every bucket is returned, also the empty ones, so a quiet day reads as zero and not as a gap. */
async function series(site: Site, from: Date, to: Date, bucket: Range["bucket"], filters: Filters): Promise<SeriesPoint[]> {
  const params = new Params();
  const where = sessionWhere(params, site.id, from, to, filters);
  const tz = params.add(site.timezone), start = params.add(from), end = params.add(to);
  return ask<SeriesPoint>(site.id, `
    with slots as (select generate_series(date_trunc('${bucket}', ${start}::timestamptz at time zone ${tz}), date_trunc('${bucket}', (${end}::timestamptz - interval '1 second') at time zone ${tz}), interval '1 ${bucket}') as slot),
    data as (
      select date_trunc('${bucket}', s.started_at at time zone ${tz}) as slot, count(distinct s.visitor_id) as visitors, count(*) as visits, sum(s.pageviews) as pageviews,
        avg((s.pageviews <= 1 and s.custom_events = 0)::int)::float8 as "bounceRate", avg(extract(epoch from s.last_at - s.started_at))::float8 as duration
      from frondsight.sessions s where ${where} group by 1)
    select to_char(slots.slot, 'YYYY-MM-DD"T"HH24:MI') as at, coalesce(visitors, 0) as visitors, coalesce(visits, 0) as visits, coalesce(pageviews, 0) as pageviews,
      coalesce("bounceRate", 0) as "bounceRate", coalesce(duration, 0) as duration
    from slots left join data using (slot) order by slots.slot`, params.values);
}

export interface WebOverview { totals: WebTotals; previous: WebTotals; series: SeriesPoint[]; previousSeries: SeriesPoint[] }

export async function webOverview(site: Site, range: Range, filters: Filters = {}): Promise<WebOverview> {
  const [current, previous, now, before] = await Promise.all([
    totals(site, range.from, range.to, filters), totals(site, range.previousFrom, range.previousTo, filters),
    series(site, range.from, range.to, range.bucket, filters), series(site, range.previousFrom, range.previousTo, range.bucket, filters),
  ]);
  return { totals: current, previous, series: now, previousSeries: before };
}

export interface BreakdownRow { value: string; visitors: number; share: number; extra?: number }
export type BreakdownKey = Dimension | "page" | "event";
export const isBreakdownKey = (value: unknown): value is BreakdownKey => value === "page" || value === "event" || (typeof value === "string" && Object.hasOwn(DIMENSIONS, value));
/** Most visits carry none of these, so a list of them leaves those out. */
export const isOptional = (key: BreakdownKey) => key === "referrer" || key.startsWith("utm_");

/** Visitors per value, the most first. For pages the extra number is page views, for events it is the count of events. `also` are values that must not be missing, however few visitors they have. */
export async function breakdown(site: Site, range: Range, key: BreakdownKey, filters: Filters = {}, limit = 100, also: string[] = []): Promise<BreakdownRow[]> {
  const params = new Params(), where = sessionWhere(params, site.id, range.from, range.to, filters), deep = key === "page" || key === "event";
  // One row per visitor and value first: counting those is much faster than telling visitors apart in one go.
  const each = deep ? `each as (select ${key === "page" ? "e.path" : "e.name"} as value, base.visitor_id, count(*) as times from base join frondsight.events e on e.session_id = base.id
      where e.name ${key === "page" ? "=" : "<>"} '$pageview' and e.site_id = ${params.add(site.id)} group by 1, 2),
    sums as (select value, count(*) as visitors, sum(times) as extra from each group by 1)`
    : `sums as (select coalesce(value, '${NONE}') as value, count(distinct visitor_id) as visitors, null::int as extra from base ${isOptional(key) ? "where value is not null" : ""} group by 1)`;
  const rows = await ask<{ value: string; visitors: number; extra: number | null; total: number }>(site.id, `
    with base as (select s.id, s.visitor_id${deep ? "" : `, s.${DIMENSIONS[key].column} as value`} from frondsight.sessions s where ${where}), ${each}
    select value, visitors, extra, (select count(distinct visitor_id) from base) as total from (select *, row_number() over (order by visitors desc, extra desc, value) as place from sums) x
    where place <= ${params.add(limit)}${also.length ? ` or value = any(${params.add(also)}::text[])` : ""} order by place`, params.values);
  return rows.map(({ total, extra, ...row }) => ({ ...row, share: total ? row.visitors / total : 0, ...(extra === null ? {} : { extra }) }));
}

export interface LiveSnapshot {
  visitors: number; minutes: number[]; pages: { path: string; visitors: number }[]; channels: { channel: string; visitors: number }[]; countries: { country: string; visitors: number }[];
  events: { id: number; ts: string; name: string; source: string; path: string | null; country: string | null; device: string | null; accountId: string | null; accountProps: Record<string, unknown> | null }[];
}

export async function live(site: Site): Promise<LiveSnapshot> {
  const [current, minutes, events] = await Promise.all([
    ask<{ visitor_id: string; exit_path: string; channel: string; country: string | null }>(site.id,
      `select distinct on (visitor_id) visitor_id, exit_path, channel, country from frondsight.sessions s where site_id = $1 and last_at > now() - interval '5 minutes' and ${notExcluded("s")} order by visitor_id, last_at desc`, [site.id]),
    ask<{ ago: number; n: number }>(site.id,
      `select floor(extract(epoch from now() - e.ts) / 60)::int as ago, count(*) as n from frondsight.events e where e.site_id = $1 and e.ts > now() - interval '30 minutes' and e.ts <= now() and e.name = '$pageview' and ${notExcluded("e")} group by 1`, [site.id]),
    ask(site.id,
      `select e.id, e.ts, e.name, e.source, e.path, e.country, e.device, e.account_id as "accountId", a.props as "accountProps"
       from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
       where e.site_id = $1 and e.ts > now() - interval '24 hours' and e.ts <= now() + interval '1 minute' and ${notExcluded("e")} order by e.ts desc, e.id desc limit 40`, [site.id]),
  ]);
  const group = <K extends string>(pick: (row: (typeof current)[number]) => string | null, key: K) => {
    const counts = new Map<string, number>();
    for (const row of current) { const value = pick(row) ?? "Unknown"; counts.set(value, (counts.get(value) ?? 0) + 1); }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, visitors]) => ({ [key]: value, visitors }) as Record<K, string> & { visitors: number });
  };
  const bars = Array.from({ length: 30 }, () => 0);
  for (const row of minutes) if (row.ago >= 0 && row.ago < 30) bars[29 - row.ago] = row.n;
  return { visitors: current.length, minutes: bars, pages: group(row => row.exit_path, "path"), channels: group(row => row.channel, "channel"), countries: group(row => row.country, "country"), events: events as LiveSnapshot["events"] };
}
