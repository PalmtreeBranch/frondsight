import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "./ask.ts";
import { conditionSql, type Condition } from "./conditions.ts";
import { accountSql, isActivity, userSql, type Filters } from "./filters.ts";

export type Period = "day" | "week" | "month";
export interface RetentionQuery {
  entity: "account" | "user"; period: Period; cohorts: number;
  /** "created" starts from the account's creation date, "first" from its first event, and a condition from the first time it happened. */
  start: "created" | "first" | Condition;
  /** "any" counts everything somebody did. */
  back: "any" | Condition;
  /** "on" needs activity in that very period; "after" needs activity in that period or any later one. */
  mode: "on" | "after";
}

const COHORTS: Record<Period, number> = { day: 14, week: 12, month: 12 };
/** What the page about retention is asked for in its address. Its file reads the same. `start` and `back` are the names of events, "created" or "$any". */
export function cohortsAsked(query: Record<string, string | string[] | undefined>): { asked: RetentionQuery; start: string; back: string } {
  const said = (name: string) => { const value = query[name]; return typeof value === "string" && value ? value : null; };
  const entity = said("entity") === "user" ? "user" : "account", period = (["day", "month"] as const).find(one => one === said("period")) ?? "week", back = said("back") ?? "$any";
  // A user has no date on which it was created.
  const wanted = said("start") ?? "created", start = entity === "user" && wanted === "created" ? "$any" : wanted;
  return { asked: { entity, period, cohorts: COHORTS[period], start: start === "created" ? "created" : start === "$any" ? "first" : { event: start }, back: back === "$any" ? "any" : { event: back }, mode: said("mode") === "after" ? "after" : "on" }, start, back };
}

export interface Cohort { start: string; size: number; counts: (number | null)[]; partial: number | null }
export interface RetentionResult { cohorts: Cohort[]; average: (number | null)[]; bases: number[]; total: number }

/** The filters ask for the visit that brought an account, and for a user without one the first visit. */
export async function retention(site: Site, query: RetentionQuery, filters: Filters = {}): Promise<RetentionResult> {
  const { period, entity } = query, params = new Params();
  const id = entity === "account" ? "account_id" : "user_id";
  const siteParam = params.add(site.id), tz = params.add(site.timezone), count = params.add(query.cohorts);
  const created = query.start === "created" && entity === "account";
  const startTest = typeof query.start === "string" ? isActivity("e") : conditionSql(query.start, params);
  const backTest = query.back === "any" ? isActivity("e") : conditionSql(query.back, params);
  const table = entity === "account" ? "accounts" : "users";
  const excluded = entity === "account" ? "not a.excluded" : "not exists (select 1 from frondsight.accounts x where x.site_id = a.site_id and x.id = a.account_id and x.excluded)";
  const passes = (entity === "account" ? accountSql : userSql)(params, site.id, filters, "a").map(test => ` and ${test}`).join("");

  const rows = await ask<{ start: string; size: number; k: number | null; n: number; latest: string }>(site.id, `
    with now_slot as (select date_trunc('${period}', now() at time zone ${tz}) as slot),
    born as (
      select a.id, date_trunc('${period}', ${created ? "a.created_at" : "f.first"} at time zone ${tz}) as slot, ${created ? "a.created_at" : "f.first"} as at
      from frondsight.${table} a
      ${created ? "" : `join (select e.${id} as id, min(e.ts) as first from frondsight.events e where e.site_id = ${siteParam} and e.${id} is not null and ${startTest} group by 1) f on f.id = a.id`}
      where a.site_id = ${siteParam} and ${excluded} and ${created ? "a.created_at" : "f.first"} is not null${passes}
    ),
    cohort as (select born.* from born, now_slot where born.slot > now_slot.slot - (${count}::int * interval '1 ${period}') and born.slot <= now_slot.slot),
    seen as (
      select distinct c.id, c.slot as start, date_trunc('${period}', e.ts at time zone ${tz}) as slot
      from cohort c join frondsight.events e on e.site_id = ${siteParam} and e.${id} = c.id and e.ts >= c.at and e.ts <= now() where ${backTest}
    ),
    steps as (select id, start, ${period === "month" ? "((extract(year from slot) - extract(year from start)) * 12 + extract(month from slot) - extract(month from start))::int" : `round(extract(epoch from slot - start) / ${period === "week" ? 604800 : 86400})::int`} as k from seen)
    select to_char(z.slot, 'YYYY-MM-DD') as start, z.size, s.k, coalesce(s.n, 0) as n, to_char((select slot from now_slot), 'YYYY-MM-DD') as latest
    from (select slot, count(*) as size from cohort group by 1) z
    left join (${query.mode === "on"
      ? "select start, k, count(*) as n from steps group by 1, 2"
      : `select m.start, g.k, count(*) as n from (select id, start, max(k) as k from steps group by 1, 2) m cross join lateral generate_series(0, m.k) as g(k) group by 1, 2`}) s on s.start = z.slot
    order by z.slot, s.k`, params.values);

  const map = new Map<string, Cohort>();
  const columns = query.cohorts;
  for (const row of rows) {
    let cohort = map.get(row.start);
    if (!cohort) {
      const age = periodsBetween(row.start, row.latest, period);
      cohort = { start: row.start, size: row.size, counts: Array.from({ length: columns }, (_, k) => (k <= age ? 0 : null)), partial: age < columns ? age : null };
      map.set(row.start, cohort);
    }
    if (row.k !== null && row.k >= 0 && row.k < columns && cohort.counts[row.k] !== null) cohort.counts[row.k] = row.n;
  }
  const cohorts = [...map.values()];
  // The running period is left out of the average: it is not over, so it always looks worse than it is.
  const bases = Array.from({ length: columns }, (_, k) => cohorts.reduce((sum, c) => sum + (c.counts[k] !== null && c.partial !== k ? c.size : 0), 0));
  const average = bases.map((base, k) => base ? cohorts.reduce((sum, c) => sum + (c.counts[k] !== null && c.partial !== k ? c.counts[k]! : 0), 0) / base : null);
  return { cohorts, average, bases, total: cohorts.reduce((sum, c) => sum + c.size, 0) };
}

export function periodsBetween(a: string, b: string, period: Period): number {
  const from = new Date(`${a}T00:00:00Z`), to = new Date(`${b}T00:00:00Z`);
  if (period === "month") return (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  return Math.round((to.getTime() - from.getTime()) / (period === "week" ? 604_800_000 : 86_400_000));
}
