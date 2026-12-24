import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { ask } from "./ask.ts";
import { eventTitle, type Titles } from "./conditions.ts";
import { accountSql, filterSql, notExcluded, type Filters } from "./filters.ts";
import type { Range } from "./range.ts";

export interface JourneyQuery { unit: "session" | "account"; show: "pages" | "events" | "both"; start?: string; /** The way to this page or event, instead of the way on from one. */ end?: string; depth: number; /** Events that whoever asks may not hear of. */ without?: readonly string[] }
export interface JourneyResult { nodes: { id: string; label: string; column: number }[]; links: { source: string; target: string; value: number }[]; total: number; /** Whether these are a random part of all, because the period holds more. */ sampled: boolean; paths: { steps: string[]; count: number }[]; starts: { value: string; label: string; count: number }[] }

/** More than this would take long to read and not change the picture. */
export const MOST_UNITS = { session: 20_000, account: 2_000 };

/** What is shown when the way begins or ends at `step`: a page and an event stand on one picture only when both kinds are shown. */
export const showWith = (show: JourneyQuery["show"], step?: string): JourneyQuery["show"] => (step && show !== "both" && step.startsWith("/") !== (show === "pages") ? "both" : show);

const OTHER = "\u0000other", END = "\u0000end", BEGAN = "\u0000began";
const labelOf = (step: string, called: Titles) => step === OTHER ? "Other" : step === END ? "Stopped" : step === BEGAN ? "Began" : step.startsWith("/") ? step : eventTitle(step, called);

/** What people do next, or with `end` what they did before the first time that it happened. Repeats of the same step are folded into one, and rare branches are grouped as "Other". The filters ask for the visit, and for an account the visit that brought it. */
export async function journeys(site: Site, range: Range, query: JourneyQuery, filters: Filters = {}): Promise<JourneyResult> {
  const depth = Math.min(6, Math.max(3, query.depth)), session = query.unit === "session", { end } = query, start = end ?? query.start, back = end !== undefined, show = showWith(query.show, start), stop = back ? BEGAN : END;
  const only = show === "pages" ? "e.name = '$pageview'" : show === "events" ? "e.name <> '$pageview'" : "true";
  // What somebody hid stands in no chart and no menu, unless it is where they begin or end.
  const hidden = [...[...await hiddenEvents(site.id)].filter(name => name !== start), ...query.without ?? []];
  const base = (params: Params, start?: string, kind = only) => {
    const id = params.add(site.id), from = params.add(range.from), to = params.add(range.to), inside = `e.site_id = ${id} and e.ts >= ${from} and e.ts < ${to} and ${kind}`;
    // The id of a visit is random already. The ids of accounts may be numbers in a row, so those are mixed first.
    const order = session ? "unit" : "md5(unit)", limit = `order by ${order} limit ${MOST_UNITS[query.unit]}`, column = session ? "e.session_id" : "e.account_id";
    const alias = session ? "s" : "a", passes = (session ? filterSql : accountSql)(params, site.id, filters, alias).map(test => ` and ${test}`).join("");
    const those = start ? `select x.unit from (select ${column} as unit from frondsight.events e where ${inside} and ${column} is not null and ${notExcluded("e")} and ${start.startsWith("/") ? "e.name = '$pageview' and e.path" : "e.name"} = ${params.add(start)} group by 1) x${passes && ` join frondsight.${session ? "sessions" : "accounts"} ${alias} on ${alias}.site_id = ${id} and ${alias}.id = x.unit${passes}`}`
      : session ? `select s.id as unit from frondsight.sessions s where s.site_id = ${id} and s.started_at >= ${from} and s.started_at < ${to} and ${notExcluded("s")}${passes}`
        : `select a.id as unit from frondsight.accounts a where a.site_id = ${id} and not a.excluded${passes} and exists (select 1 from frondsight.events e where ${inside} and e.account_id = a.id)`;
    // With filters, `offset 0` keeps the limit out of the question inside. Else Postgres reads them in the order of their ids and hopes to have enough soon, which takes it through everything when few fit.
    const units = `select unit from (${those}${passes && " offset 0"}) x ${limit}`;
    // Unit by unit: left to itself, Postgres reads every event of the period for the few that belong to them.
    return `
    with units as materialized (${units}), steps as (
      select units.unit, e.ts, e.id, case when e.name = '$pageview' then e.path else e.name end as step from units cross join lateral (select e.* from frondsight.events e where ${column} = units.unit and ${inside} offset 0) e${hidden.length ? ` where e.name <> all(${params.add(hidden)}::text[])` : ""}
    ), folded as (select * from (select *, lag(step) over (partition by unit order by ts, id) as before from steps) x where before is distinct from step)`;
  };
  const read = async <T>(write: (params: Params) => string) => { const params = new Params(), text = write(params); return ask<T>(site.id, text, params.values); };
  const [starts, paths] = await Promise.all([
    // Pages and events stand in one list, whatever is shown: choosing one of the other kind shows both.
    read<{ value: string; count: number }>(params => `${base(params, undefined, "true")} select step as value, count(distinct unit) as count from folded group by 1 order by 2 desc, 1 limit 100`),
    read<{ steps: string[]; count: number; units: number }>(params => {
      const from = base(params, start), at = start ? params.add(start) : null;
      return `${from},
      anchored as (select f.* ${at ? `, min(ts) filter (where step = ${at}) over (partition by unit) as anchor` : ", min(ts) over (partition by unit) as anchor"} from folded f),
      numbered as (select unit, step, row_number() over (partition by unit order by ts${back ? " desc" : ""}, ${at ? `(step = ${at}) desc,` : ""} id${back ? " desc" : ""}) as n from anchored where anchor is not null and ts ${back ? "<=" : ">="} anchor)
      select steps, count(*) as count, (select count(*) from units) as units from (select unit, array_agg(step order by n) as steps from numbered where n <= ${params.add(depth)} group by 1) p group by 1 order by 2 desc`;
    }),
  ]);

  const total = paths.reduce((sum, path) => sum + path.count, 0);
  const keep = Array.from({ length: depth }, (_, column) => {
    const counts = new Map<string, number>();
    for (const path of paths) if (path.steps[column]) counts.set(path.steps[column], (counts.get(path.steps[column]) ?? 0) + path.count);
    return new Map([...counts].sort((a, b) => b[1] - a[1]).slice(0, column === 0 ? 5 : 6));
  });
  const flow = new Map<string, number>(), size = new Map<string, number>();
  for (const { steps, count } of paths) {
    const walk = Array.from({ length: depth }, (_, column) => steps[column] === undefined ? undefined : keep[column].has(steps[column]) ? steps[column] : OTHER);
    for (let column = 0; column < depth; column++) {
      const step = walk[column];
      if (step === undefined) break;
      const id = `${column}:${step}`;
      size.set(id, (size.get(id) ?? 0) + count);
      if (column + 1 >= depth) break;
      const target = `${column + 1}:${walk[column + 1] ?? stop}`;
      if (walk[column + 1] === undefined) size.set(target, (size.get(target) ?? 0) + count);
      flow.set(`${id}\u0001${target}`, (flow.get(`${id}\u0001${target}`) ?? 0) + count);
    }
  }
  const called = await titles(site.id), rank = (id: string) => id.endsWith(stop) ? 2 : id.endsWith(OTHER) ? 1 : 0;
  const nodes = [...size].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1]).map(([id]) => { const split = id.indexOf(":"); return { id, label: labelOf(id.slice(split + 1), called), column: Number(id.slice(0, split)) }; });
  const links = [...flow].map(([key, value]) => { const [source, target] = key.split("\u0001"); return { source, target, value }; }).sort((a, b) => b.value - a.value);
  if (back) {
    // Counted from the end, and drawn from left to right as time goes.
    const last = Math.max(0, ...nodes.map(node => node.column)); for (const node of nodes) node.column = last - node.column;
    for (const link of links) [link.source, link.target] = [link.target, link.source];
    for (const path of paths) path.steps.reverse();
  }
  return { nodes, links, total, sampled: (paths[0]?.units ?? 0) >= MOST_UNITS[query.unit], paths: paths.slice(0, 12).map(path => ({ steps: path.steps.map(step => labelOf(step, called)), count: path.count })), starts: starts.map(row => ({ ...row, label: labelOf(row.value, called) })) };
}
