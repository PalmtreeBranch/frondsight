import { Params, sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { humanEvent } from "./conditions.ts";
import { notExcluded } from "./filters.ts";
import type { Range } from "./range.ts";

export interface JourneyQuery { unit: "session" | "account"; show: "pages" | "events" | "both"; start?: string; depth: number }
export interface JourneyResult { nodes: { id: string; label: string; column: number }[]; links: { source: string; target: string; value: number }[]; total: number; paths: { steps: string[]; count: number }[]; starts: { value: string; label: string; count: number }[] }

const OTHER = "\u0000other", END = "\u0000end";
const labelOf = (step: string) => step === OTHER ? "Other" : step === END ? "Stopped" : step.startsWith("/") ? step : humanEvent(step);

/** What people do next. Repeats of the same step are folded into one, and rare branches are grouped as "Other". */
export async function journeys(site: Site, range: Range, query: JourneyQuery): Promise<JourneyResult> {
  const params = new Params(), depth = Math.min(6, Math.max(3, query.depth));
  const unit = query.unit === "session" ? "e.session_id::text" : "e.account_id";
  const kind = query.show === "pages" ? "e.name = '$pageview'" : query.show === "events" ? "e.name <> '$pageview'" : "true";
  const base = `
    with steps as (
      select ${unit} as unit, e.ts, e.id, case when e.name = '$pageview' then e.path else e.name end as step
      from frondsight.events e where e.site_id = ${params.add(site.id)} and e.ts >= ${params.add(range.from)} and e.ts < ${params.add(range.to)} and ${unit} is not null and ${kind} and ${notExcluded("e")}
    ), folded as (select * from (select *, lag(step) over (partition by unit order by ts, id) as before from steps) x where before is distinct from step)`;
  const starts = await sql<{ value: string; count: number }>(`${base} select step as value, count(distinct unit) as count from folded group by 1 order by 2 desc, 1 limit 100`, params.values);
  const start = query.start ? params.add(query.start) : null;
  const paths = await sql<{ steps: string[]; count: number }>(`${base},
    anchored as (select f.* ${start ? `, min(ts) filter (where step = ${start}) over (partition by unit) as anchor` : ", min(ts) over (partition by unit) as anchor"} from folded f),
    numbered as (select unit, step, row_number() over (partition by unit order by ts, ${start ? `(step = ${start}) desc,` : ""} id) as n from anchored where anchor is not null and ts >= anchor)
    select steps, count(*) as count from (select unit, array_agg(step order by n) as steps from numbered where n <= ${params.add(depth)} group by 1) p group by 1 order by 2 desc`, params.values);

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
      const target = `${column + 1}:${walk[column + 1] ?? END}`;
      if (walk[column + 1] === undefined) size.set(target, (size.get(target) ?? 0) + count);
      flow.set(`${id}\u0001${target}`, (flow.get(`${id}\u0001${target}`) ?? 0) + count);
    }
  }
  const rank = (id: string) => id.endsWith(END) ? 2 : id.endsWith(OTHER) ? 1 : 0;
  const nodes = [...size].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1]).map(([id]) => { const split = id.indexOf(":"); return { id, label: labelOf(id.slice(split + 1)), column: Number(id.slice(0, split)) }; });
  const links = [...flow].map(([key, value]) => { const [source, target] = key.split("\u0001"); return { source, target, value }; }).sort((a, b) => b.value - a.value);
  return { nodes, links, total, paths: paths.slice(0, 12).map(path => ({ steps: path.steps.map(labelOf), count: path.count })), starts: starts.map(row => ({ ...row, label: labelOf(row.value) })) };
}
