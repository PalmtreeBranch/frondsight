import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "./ask.ts";
import { columnOf, DIMENSIONS, eventsSince, NONE, notExcluded, sessionWhere, type Dimension, type Filters } from "./filters.ts";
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
  const each = deep ? `select ${key === "page" ? "e.path" : "e.name"} as value, base.visitor_id, count(*) as times from base join frondsight.events e on e.session_id = base.id
      where e.name ${key === "page" ? "=" : "<>"} '$pageview' and e.site_id = ${params.add(site.id)} and ${eventsSince("e", params.add(range.from), key === "event")} group by 1, 2`
    : `select ${isOptional(key) ? "value" : `coalesce(value, '${NONE}') as value`}, visitor_id, null::int as times from base ${isOptional(key) ? "where value is not null" : ""} group by 1, 2`;
  const rows = await ask<{ value: string; visitors: number; extra: number | null; total: number }>(site.id, `
    with base as (select s.id, s.visitor_id${deep ? "" : `, ${columnOf(key, "s")} as value`} from frondsight.sessions s where ${where}),
    each as (${each}), sums as (select value, count(*) as visitors, sum(times) as extra from each group by 1)
    select value, visitors, extra, (select count(distinct visitor_id) from base) as total from (select *, row_number() over (order by visitors desc, extra desc, value) as place from sums) x
    where place <= ${params.add(limit)}${also.length ? ` or value = any(${params.add(also)}::text[])` : ""} order by place`, params.values);
  return rows.map(({ total, extra, ...row }) => ({ ...row, share: total ? row.visitors / total : 0, ...(extra === null ? {} : { extra }) }));
}
