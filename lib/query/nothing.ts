import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { PROVIDERS } from "../payments/names.ts";
import { ask, askOne } from "./ask.ts";
import { accountSql, besideEvent, eventSql, filterSql, notExcluded, only, testsOf, type FilterName, type Filters } from "./filters.ts";
import { visitorsSql } from "./people.ts";
import type { Range } from "./range.ts";

/** What a page is made of, and so what is counted when nothing on it fits. Accounts are those of all time. */
export type Counted = "visitors" | "accounts" | "events";
export interface Fit { /** How many fit all filters. */ all: number; /** The filter without which the most fit, and how many. Null when it does not help to leave out one. A segment is taken away as a whole. */ without: { name: FilterName | "segment"; count: number } | null; /** Whether there is anything without filters. */ some: boolean }

/** Asked only when a page has nothing to show: which filter is in the way. Everything is read once, with what each filter says about it. `named` is the one event that a page is about. */
export async function fitWithout(site: Site, range: Pick<Range, "from" | "to">, filters: Filters, what: Counted, named?: string): Promise<Fit> {
  const all = testsOf(filters), names = all.map(item => item.name), own = names.filter((_, i) => !all[i].segment), parts: { name: FilterName | "segment"; of: number[] }[] = [...own.map((name, i) => ({ name, of: [i] })), ...(own.length < names.length ? [{ name: "segment" as const, of: names.map((_, i) => i).slice(own.length) }] : [])], params = new Params(), id = params.add(site.id), many = what === "visitors" ? visitorsSql("v") : "count(*)";
  if (!names.length) return { all: 0, without: null, some: false };
  // Accounts are asked for without a time, and Postgres refuses a parameter that stands nowhere.
  const start = what === "accounts" ? "" : params.add(range.from), end = what === "accounts" ? "" : params.add(range.to), time = (column: string) => `${column} >= ${start} and ${column} < ${end}`;
  const [tests, row, from, where] = what === "visitors" ? [filterSql(params, site.id, filters, "s", start), "s", "frondsight.sessions s", `s.site_id = ${id} and ${time("s.started_at")} and ${notExcluded("s")}`]
    : what === "events" ? [names.flatMap(name => eventSql(params, site.id, only(filters, name))), "e", `frondsight.events e${besideEvent(filters)}`, `e.site_id = ${id} and ${named === undefined ? "e.name <> '$pageview'" : `e.name = ${params.add(named)}`} and ${time("e.ts")} and ${notExcluded("e")}`]
      : [accountSql(params, site.id, filters, "a"), "a", "frondsight.accounts a", `a.site_id = ${id} and not a.excluded`];
  // A test with a question of its own, such as for everybody who ever paid, stands behind `where`, and who passes it is joined. In the list of columns, Postgres would ask that question once for every row.
  const asks = tests.map(test => /^(not )?exists /.test(test)), passed = tests.map((test, i) => (asks[i] ? `p${i}.id is not null as t${i}` : `coalesce(${test}, false) as t${i}`)), part = ({ of }: { of: number[] }) => `(${of.map(i => `t${i}`).join(" and ")})`, rest = (left: number) => parts.flatMap((item, i) => (i === left ? [] : [part(item)])).join(" and ") || "true";
  const apart = tests.map((test, i) => (asks[i] ? ` left join (select ${row}.id from ${from} where ${where} and ${test}) p${i} on p${i}.id = ${row}.id` : "")).join("");
  // Whoever fails two of them is not let in by leaving out one.
  const found = (await askOne<{ all: number; each: number[]; some: boolean }>(site.id, `with v as materialized (select * from (select ${[...(what === "visitors" ? ["s.visitor_id", "s.user_id"] : []), ...passed].join(", ")} from ${from}${apart} where ${where}) x where ${parts.map(item => `${part(item)}::int`).join(" + ")} >= ${parts.length - 1})
    select (select ${many} from v where ${rest(-1)})::int as all, array[${parts.map((_, i) => `(select ${many} from v where ${rest(i)})`).join(", ")}]::int[] as each, exists (select from ${from} where ${where}) as some`, params.values))!;
  const most = Math.max(...found.each);
  return { all: found.all, without: most > found.all ? { name: parts[found.each.lastIndexOf(most)].name, count: most } : null, some: found.some };
}

/** Where events come from that no browser ever sent, so that they belong to no visit. Null when one of them did come from a browser, or never came. */
export async function neverSeen(siteId: string, events: string[]): Promise<string | null> {
  const rows = await ask<{ name: string; seen: boolean; sources: string[] }>(siteId, `select n.name, bool_or(e.session_id is not null) as seen, array_agg(distinct e.source) as sources
    from unnest($2::text[]) as n(name) cross join lateral (select e.session_id, e.source from frondsight.events e where e.site_id = $1 and e.name = n.name order by e.ts desc limit 500) e group by 1`, [siteId, events]);
  if (rows.length < events.length || rows.some(row => row.seen)) return null;
  const sources = new Set(rows.flatMap(row => row.sources)), all = (names: string[]) => [...sources].every(source => names.includes(source));
  return all(Object.keys(PROVIDERS)) ? "your payment provider" : all(["sync"]) ? "your database" : all(["server"]) ? "your server" : "your server or your payment provider";
}
