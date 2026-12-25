import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { aheadTo, BOTH, COUNTED, OWN, PAST, pastSql, visitsSince, type ListKey } from "../history/read.ts";
import type { Viewer } from "../share/view.ts";
import { ask } from "./ask.ts";
import { columnOf, eventsSince, isDimension, meanwhile, NONE, sessionWhere, type Dimension, type Filters } from "./filters.ts";
import { noMoney } from "./meaning.ts";
import { asNumber, visitorsOf, visitorsPer } from "./people.ts";
import { slotsOf, slotSql, startsOf, type Range } from "./range.ts";
import { wholeSql } from "./whole-link.ts";

/** `imported` is how many of the visitors were counted by day, in sums from another tool or of our own visits that are gone. Nobody knows what they did next, so a rate has `visitors - imported` below the line. */
export interface WebTotals { visitors: number; visits: number; pageviews: number; bounceRate: number; duration: number; imported: number }

/** They do not go by what a point of the chart stands for: a day that has no hours still has its visitors. */
async function totals(site: Site, from: Date, to: Date, filters: Filters, ahead: string | null): Promise<WebTotals> {
  const params = new Params(), where = sessionWhere(params, site.id, visitsSince(site, from, ahead), to, filters), past = pastSql(params, site, { from, to }, { filters, ahead });
  return (await ask<WebTotals>(site.id, `with two as (select ${OWN} from frondsight.sessions s where ${where} union all select ${PAST} from ${past.from}) select ${BOTH} from two`, params.values))[0];
}

export interface SeriesPoint extends WebTotals { at: string }

/** One for each of `slotsOf`, also where nobody came, so a quiet day reads as zero and not as a gap. */
async function series(site: Site, from: Date, to: Date, bucket: Range["bucket"], filters: Filters, ahead: string | null): Promise<SeriesPoint[]> {
  const params = new Params(), where = sessionWhere(params, site.id, visitsSince(site, from, ahead), to, filters), past = pastSql(params, site, { from, to }, { filters, per: bucket, ahead });
  const slots = slotsOf({ from, to, bucket }, site.timezone), starts = params.add(startsOf(slots));
  const rows = await ask<WebTotals & { slot: number }>(site.id, `
    with two as (select ${slotSql("s.started_at", starts)} as slot, ${OWN} from frondsight.sessions s where ${where} group by 1
      union all select ${slotSql(`(d.day + time '12:00') at time zone ${params.add(site.timezone)}`, starts)}, ${PAST} from ${past.from} group by 1)
    select slot, ${BOTH} from two group by slot`, params.values);
  const found = new Map(rows.map(({ slot, ...row }) => [slot, row]));
  return slots.map(({ at }, i) => ({ at, ...(found.get(i) ?? { visitors: 0, visits: 0, pageviews: 0, bounceRate: 0, duration: 0, imported: 0 }) }));
}

export interface WebOverview { totals: WebTotals; previous: WebTotals; series: SeriesPoint[]; previousSeries: SeriesPoint[] }

export async function webOverview(site: Site, range: Range, filters: Filters = {}): Promise<WebOverview> {
  // The figures and the chart are read from the same days, or they would not add up.
  const asked = { filters }, [far, farther] = await Promise.all([aheadTo(site, range, asked), aheadTo(site, { from: range.previousFrom, to: range.previousTo }, asked)]);
  const [current, previous, now, before] = await Promise.all([
    totals(site, range.from, range.to, filters, far), totals(site, range.previousFrom, range.previousTo, filters, farther),
    series(site, range.from, range.to, range.bucket, filters, far), series(site, range.previousFrom, range.previousTo, range.bucket, filters, farther),
  ]);
  return { totals: current, previous, series: now, previousSeries: before };
}

export interface BreakdownRow { value: string; visitors: number; share: number; extra?: number; /** As in WebTotals. */ imported?: number }
/** A whole link is the first page with its campaign tags, as one value: see whole-link.ts. */
export type BreakdownKey = Dimension | "page" | "event" | "whole_link";
export const isBreakdownKey = (value: unknown): value is BreakdownKey => value === "page" || value === "event" || value === "whole_link" || (typeof value === "string" && isDimension(value));
/** Most visits carry none of these, so a list of them leaves those out. */
export const isOptional = (key: BreakdownKey) => key === "referrer" || key === "service" || key.startsWith("utm_");

/**
 * Visitors per value, the most first. For pages the extra number is page views, for events it is the count of events. `also` are
 * values that must not be missing, however few visitors they have. The list of events holds what a server told of the account
 * during the visit, as the filter does. A shared page shows what the browser sent and no more, and so does whoever names no viewer.
 */
export async function breakdown(site: Site, range: Range, key: BreakdownKey, filters: Filters = {}, limit = 100, also: string[] = [], viewer?: Pick<Viewer, "kind" | "accounts">): Promise<BreakdownRow[]> {
  const ahead = await aheadTo(site, range, { filters, list: key as ListKey });
  const params = new Params(), where = sessionWhere(params, site.id, visitsSince(site, range.from, ahead), range.to, filters), deep = key === "page" || key === "event", told = key === "event" && viewer && viewer.kind !== "share", past = pastSql(params, site, range, { filters, list: key as ListKey, sees: !told ? "share" : viewer.accounts ? "money" : "members", ahead }), open = told && !viewer.accounts ? ` and ${noMoney("e")}` : "";
  const seen = () => { const id = params.add(site.id), from = params.add(range.from); return `select ${key === "page" ? "e.path" : "e.name"} as value, base.visitor, base.person, 1 as times from base join frondsight.events e on e.session_id = base.id
      where e.name ${key === "page" ? "=" : "<>"} '$pageview' and e.site_id = ${id} and ${eventsSince("e", from, key === "event")}${open}${told ? `
    union all select e.name, base.visitor, base.person, (row_number() over (partition by e.id order by base.started_at, base.id) = 1)::int from base join frondsight.events e on ${meanwhile("e", "base")}
      where e.site_id = ${id} and e.ts >= ${from} and e.name <> '$pageview'${open}` : ""}`; };
  const each = deep ? seen() : `select ${isOptional(key) ? "value" : `coalesce(value, '${NONE}') as value`}, visitor, person, null::int as times from base ${isOptional(key) ? "where value is not null" : ""}`;
  const rows = await ask<{ value: string; visitors: number; extra: number | null; imported: number; total: number }>(site.id, `
    with base as (select s.id, ${asNumber("s.visitor_id")} as visitor, ${asNumber("s.user_id")} as person${told ? ", s.site_id, s.account_id, s.user_id, s.started_at, s.last_at" : deep ? "" : `, ${key === "whole_link" ? wholeSql(params, "s") : columnOf(params, key, "s")} as value`} from frondsight.sessions s where ${where}),
    each as not materialized (${each}), own as (${visitorsPer("each")}),
    past as (select ${past.value} as value, sum(d.visitors) as visitors, sum(${COUNTED}) as imported, ${deep ? `nullif(sum(d.${key === "page" ? "pageviews" : "events"}), 0)` : "null::int"} as extra from ${past.from} group by 1),
    sums as (select ${isOptional(key) || deep ? "value" : `coalesce(value, '${NONE}') as value`}, sum(visitors)::bigint as visitors, sum(extra)::bigint as extra, sum(imported)::bigint as imported
      from (select value, visitors, times as extra, 0 as imported from own union all select value, visitors, extra, imported from past) two ${isOptional(key) || deep ? "where value is not null" : ""} group by 1)
    select value, visitors, extra, imported, ((select ${visitorsOf("base")} from base) + (select coalesce(sum(d.visitors), 0) from ${past.whole()}))::bigint as total
    from (select *, row_number() over (order by visitors desc, extra desc, value) as place from sums) x
    where place <= ${params.add(limit)}${also.length ? ` or value = any(${params.add(also)}::text[])` : ""} order by place`, params.values);
  // Two addresses that became one page count somebody twice, so a share can come out too large.
  return rows.map(({ total, extra, imported, ...row }) => ({ ...row, share: total ? Math.min(1, row.visitors / total) : 0, ...(extra === null ? {} : { extra }), ...(imported ? { imported } : {}) }));
}
