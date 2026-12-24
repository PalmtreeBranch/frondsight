import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { pastSums } from "../history/read.ts";
import { ask } from "./ask.ts";
import { sessionWhere, type Filters } from "./filters.ts";
import type { Range } from "./range.ts";

/** Visitors by whether they had been here before. The three add up to the visitors of the same question. */
export interface Comers { /** Their first visit. */ new: number; returning: number; /** Whoever neither signed in nor agreed to be recognised is somebody else every day, so nobody can say. The sums of another tool do not say it either. */ unknown: number }
export const nobody = (): Comers => ({ new: 0, returning: 0, unknown: 0 });

/**
 * For a period and for every point of its chart, under its local time as YYYY-MM-DDTHH:MM. Points without a visitor are missing.
 * Somebody returns who had been here before the period began, or before the point did, so whoever first came on Monday and again
 * on Tuesday is new in that week and on that Monday, and returns on that Tuesday. Of whoever signed in, the visits before that
 * count as well when they had agreed. Points are told apart by the clock, as in the chart, also on the day when it goes back.
 */
export async function visitorsBy(site: Site, range: Range, filters: Filters = {}): Promise<{ totals: Comers; points: Map<string, Comers> }> {
  const params = new Params(), where = sessionWhere(params, site.id, range.from, range.to, filters), id = params.add(site.id), from = params.add(range.from), tz = params.add(site.timezone), slotOf = (time: string) => `date_trunc('${range.bucket}', ${time} at time zone ${tz})`;
  const [rows, past] = await Promise.all([
    ask<Comers & { at: string | null }>(site.id, `
      with base as materialized (select ${slotOf("s.started_at")} as slot, s.visitor_id as visitor, s.user_id as person, case when s.visitor_id like 'p%' then s.visitor_id end as agreed from frondsight.sessions s where ${where}),
      persons as (select s.user_id as id, min(s.started_at) as first from frondsight.sessions s where s.site_id = ${id} and s.user_id in (select person from base where person is not null) group by 1),
      agreed as (select s.visitor_id as id, min(s.started_at) as first from frondsight.sessions s where s.site_id = ${id} and s.visitor_id in (select agreed from base where agreed is not null) group by 1),
      known as (select b.slot, b.visitor, b.person, least(p.first, a.first) as first from base b left join persons p on p.id = b.person left join agreed a on a.id = b.agreed),
      both_ways as (select * from known union all select null, visitor, person, first from known),
      -- The same people as visitorsSql counts: everybody who signed in once, and every id that nobody signed in with.
      each as (select slot, min(first) as first from both_ways where person is not null group by slot, person union all select slot, min(first) from both_ways group by slot, visitor having bool_and(person is null)),
      told as (select slot, first is null as unknown, first < ${from} or coalesce(${slotOf("first")} < slot, false) as before from each)
      select to_char(slot, 'YYYY-MM-DD"T"HH24:MI') as at, count(*) filter (where not unknown and not before) as new, count(*) filter (where before) as returning, count(*) filter (where unknown) as unknown from told group by slot`, params.values),
    pastSums(site, range, { filters, per: range.bucket, chart: true }),
  ]);
  const totals = nobody(), points = new Map<string, Comers>();
  for (const { at, ...comers } of rows) if (at === null) Object.assign(totals, comers); else points.set(at, comers);
  for (const { at, visitors } of past) { totals.unknown += visitors; (points.get(at!) ?? points.set(at!, nobody()).get(at!)!).unknown += visitors; }
  return { totals, points };
}
