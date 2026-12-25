import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { aheadTo, midnight, pastSums, visitsSince } from "../history/read.ts";
import { ask } from "./ask.ts";
import { sessionWhere, type Filters } from "./filters.ts";
import { slotAt, slotsOf, slotSql, startsOf, type Range } from "./range.ts";
import type { WebOverview } from "./web.ts";

/** Visitors by whether they had been here before. The three add up to the visitors of the same question. */
export interface Comers { /** Their first visit. */ new: number; returning: number; /** Whoever neither signed in nor agreed to be recognised is somebody else every day, so nobody can say. The sums of another tool do not say it either. */ unknown: number }
export const nobody = (): Comers => ({ new: 0, returning: 0, unknown: 0 });

/**
 * For a period and for every point of its chart, in the order of `slotsOf`. Somebody returns who had been here before the period
 * began, or before the point did, so whoever first came on Monday and again on Tuesday is new in that week and on that Monday,
 * and returns on that Tuesday. With `web`, a long period that is read from totals looks only at the visits of those who can be recognised,
 * and everybody else in its figures is unknown. Of whoever signed in, the visits before that count as well when they had agreed.
 */
export async function visitorsBy(site: Site, range: Range, filters: Filters = {}, web?: Promise<Pick<WebOverview, "totals" | "series">>): Promise<{ totals: Comers; points: Comers[]; /** How many pages the first two opened. */ pages: Omit<Comers, "unknown"> }> {
  const all = web && await aheadTo(site, range, { filters }) ? await web : null;
  const params = new Params(), where = `${sessionWhere(params, site.id, visitsSince(site, range.from), range.to, filters)}${all ? " and (s.user_id is not null or s.visitor_id like 'p%')" : ""}`, id = params.add(site.id), from = params.add(range.from), slots = slotsOf(range, site.timezone), starts = params.add(startsOf(slots));
  const [rows, past] = await Promise.all([
    ask<Comers & { slot: number | null; newPages: number; returningPages: number }>(site.id, `
      with base as materialized (select ${slotSql("s.started_at", starts)} as slot, s.visitor_id as visitor, s.user_id as person, s.pageviews as pages, case when s.visitor_id like 'p%' then s.visitor_id end as agreed from frondsight.sessions s where ${where}),
      persons as (select s.user_id as id, min(s.started_at) as first from frondsight.sessions s where s.site_id = ${id} and s.user_id in (select person from base where person is not null) group by 1),
      agreed as (select s.visitor_id as id, min(s.started_at) as first from frondsight.sessions s where s.site_id = ${id} and s.visitor_id in (select agreed from base where agreed is not null) group by 1),
      known as (select b.slot, b.visitor, b.person, b.pages, least(p.first, a.first) as first from base b left join persons p on p.id = b.person left join agreed a on a.id = b.agreed),
      both_ways as (select * from known union all select null, visitor, person, pages, first from known),
      -- The same people as visitorsSql counts: everybody who signed in once, and every id that nobody signed in with.
      each as (select slot, min(first) as first, sum(pages) as pages from both_ways where person is not null group by slot, person union all select slot, min(first), sum(pages) from both_ways group by slot, visitor having bool_and(person is null)),
      told as (select slot, pages, first is null as unknown, first < ${from} or coalesce(${slotSql("first", starts)} < slot, false) as before from each)
      select slot, count(*) filter (where not unknown and not before) as new, count(*) filter (where before) as returning, count(*) filter (where unknown) as unknown,
        coalesce(sum(pages) filter (where not unknown and not before), 0)::float8 as "newPages", coalesce(sum(pages) filter (where before), 0)::float8 as "returningPages" from told group by slot`, params.values),
    all ? [] : pastSums(site, range, { filters, chart: true }),
  ]);
  const totals = nobody(), points = slots.map(nobody), pages = { new: 0, returning: 0 };
  for (const { slot, newPages, returningPages, ...comers } of rows) { Object.assign(slot === null ? totals : points[slot], comers); if (slot === null) Object.assign(pages, { new: newPages, returning: returningPages }); }
  // Those sums go by the day, so they belong to the last point that has begun by noon, and by the hour to none.
  const byDay = range.bucket !== "hour" && range.bucket !== "minute";
  for (const { at, visitors } of past) { totals.unknown += visitors; if (byDay) points[slotAt(slots, midnight(at!.slice(0, 10), site.timezone).getTime() + 12 * 3_600_000)].unknown += visitors; }
  const rest = (comers: Comers, visitors: number) => { comers.unknown = Math.max(0, visitors - comers.new - comers.returning); };
  if (all) { rest(totals, all.totals.visitors); points.forEach((point, i) => rest(point, all.series[i].visitors)); }
  return { totals, points, pages };
}
