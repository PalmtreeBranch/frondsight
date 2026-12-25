import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { pastSums, whoCounted } from "../history/read.ts";
import { PROVIDERS } from "../payments/names.ts";
import { ask, askOne } from "./ask.ts";
import { accountSql, besideAccount, filterSql, notExcluded, testsOf, unseen, unseenTests, visitOf, visitsAround, withSegment, type FilterName, type Filters } from "./filters.ts";
import { noMoney } from "./meaning.ts";
import { visitorsSql } from "./people.ts";
import type { Range } from "./range.ts";

/** What a page is made of, and so what is counted when nothing on it fits. Accounts are those of all time. */
export type Counted = "visitors" | "accounts" | "events";
export interface Fit { /** How many fit all filters. */ all: number; /** The filter without which the most fit, and how many. Null when it does not help to leave out one. A segment is taken away as a whole. */ without: { name: FilterName | "segment"; count: number } | null; /** Whether there is anything without filters. */ some: boolean }

export interface Asks { /** The one event that a page is about. */ named?: string; /** False for whoever may not see payments: none is among the events then. */ money?: boolean; /** The page counts days that have only totals as well. One of single visits does not, and what it cannot show is no way out. */ sums?: boolean }
/** Asked only when a page has nothing to show: which filter is in the way. Everything is read once, with what each filter says about it. */
export async function fitWithout(site: Site, range: Pick<Range, "from" | "to">, filters: Filters, what: Counted, { named, sums = false, money = true }: Asks = {}): Promise<Fit> {
  const all = testsOf(filters), names = all.map(item => item.name), own = names.filter((_, i) => !all[i].segment), parts: { name: FilterName | "segment"; of: number[] }[] = [...own.map((name, i) => ({ name, of: [i] })), ...(own.length < names.length ? [{ name: "segment" as const, of: names.map((_, i) => i).slice(own.length) }] : [])], params = new Params(), id = params.add(site.id), many = what === "visitors" ? visitorsSql("v") : "count(*)";
  if (!names.length) return { all: 0, without: null, some: false };
  // Accounts are asked for without a time, and Postgres refuses a parameter that stands nowhere.
  const from = what === "accounts" ? "" : params.add(range.from), to = what === "accounts" ? "" : params.add(range.to), time = (column: string) => `${column} >= ${from} and ${column} < ${to}`;
  // A test with a question of its own, such as for everybody who ever paid, stands behind `where`, and who passes it is joined. In the list of columns, Postgres would ask that question once for every row.
  const passed = (tests: string[], row: string, table: string, where: string) => { const asks = tests.map(test => /^(not )?exists /.test(test)); return { each: tests.map((test, i) => (asks[i] ? `p${i}.id is not null` : `coalesce(${test}, false)`)), beside: tests.map((test, i) => (asks[i] ? ` left join (select ${row}.id from ${table} where ${where} and ${test}) p${i} on p${i}.id = ${row}.id` : "")).join("") }; };
  const flags = (each: string[]) => each.map((test, i) => `${test} as t${i}`).join(", "), part = ({ of }: { of: number[] }, each: string[]) => `(${of.map(i => each[i]).join(" and ")})`, ts = names.map((_, i) => `t${i}`), rest = (left: number) => parts.flatMap((item, i) => (i === left ? [] : [part(item, ts)])).join(" and ") || "true";
  // Whoever fails two of them is not let in by leaving out one.
  const close = (each: string[]) => `${parts.map(item => `${part(item, each)}::int`).join(" + ")} >= ${parts.length - 1}`;
  const rows = (tests: string[], row: string, table: string, where: string, keep = "") => { const { each, beside } = passed(tests, row, table, where); return `select * from (select ${keep}${flags(each)} from ${table}${beside} where ${where}) x where ${close(ts)}`; };
  const where = what === "visitors" ? `s.site_id = ${id} and ${time("s.started_at")} and ${notExcluded("s")}` : what === "accounts" ? `a.site_id = ${id} and not a.excluded` : `e.site_id = ${id} and ${named === undefined ? "e.name <> '$pageview'" : `e.name = ${params.add(named)}`}${money ? "" : ` and ${noMoney("e")}`} and ${time("e.ts")} and ${notExcluded("e")}`;
  const table = what === "visitors" ? "frondsight.sessions s" : what === "accounts" ? "frondsight.accounts a" : "frondsight.events e";
  let asked: string;
  if (what === "events") {
    // As in `eventSql`: the visits first, and an event says something by itself only when nobody knows its visit. The odd visits are joined apart from the others: put together by `or` or `union`, Postgres no longer knows that there is one of each.
    const { usual, odd } = visitsAround({ site: id, from, to }, "e"), tests = filterSql(params, site.id, filters, "s"), visits = (which: string) => rows(tests, "s", "frondsight.sessions s", `s.site_id = ${id} and ${which}`, "s.id, "), { each, beside } = passed(unseenTests(params, site.id, filters, "e"), "e", table + besideAccount("e"), `${where} and ${unseen("e")}`);
    asked = `few as materialized (${visits(`not (${usual}) and s.id in (select e.session_id from ${table} where ${where} and ${odd})`)}),
      v as materialized (select ${flags(each.map((test, i) => `case when seen.id is not null then seen.t${i} when rare.id is not null then rare.t${i} else ${test} end`))} from ${table} left join (${visits(usual)}) seen on seen.id = ${visitOf("e")} left join (select distinct on (id) * from few) rare on rare.id = e.session_id${besideAccount("e")}${beside}
        where ${where} and (seen.id is not null or rare.id is not null or ${close(each)} and ${unseen("e")}))`;
  } else asked = `v as materialized (${what === "visitors" ? rows(filterSql(params, site.id, filters, "s", from), "s", table, where, "s.visitor_id, s.user_id, ") : rows(accountSql(params, site.id, filters, "a"), "a", table, where)})`;
  const found = (await askOne<{ all: number; each: number[]; some: boolean }>(site.id, `with ${asked}
    select (select ${many} from v where ${rest(-1)})::int as all, array[${parts.map((_, i) => `(select ${many} from v where ${rest(i)})`).join(", ")}]::int[] as each, exists (select from ${table} where ${where}) as some`, params.values))!;
  const past = what === "accounts" || !(await whoCounted(site, range)).length ? null : await summed(site, range, sums ? parts.map(({ name }) => leftOf(filters, name)) : []);
  const each = found.each.map((n, i) => n + (past?.[i + 1] ?? 0)), most = Math.max(...each);
  return { all: found.all, without: most > found.all ? { name: parts[each.lastIndexOf(most)].name, count: most } : null, some: found.some || !!past?.[0] };
}

/** Where events come from that no browser ever sent, so that they belong to no visit. Null when one of them did come from a browser, or never came. */
export async function neverSeen(siteId: string, events: string[]): Promise<string | null> {
  const rows = await ask<{ name: string; seen: boolean; sources: string[] }>(siteId, `select n.name, bool_or(e.session_id is not null) as seen, array_agg(distinct e.source) as sources
    from unnest($2::text[]) as n(name) cross join lateral (select e.session_id, e.source from frondsight.events e where e.site_id = $1 and e.name = n.name order by e.ts desc limit 500) e group by 1`, [siteId, events]);
  if (rows.length < events.length || rows.some(row => row.seen)) return null;
  const sources = new Set(rows.flatMap(row => row.sources)), all = (names: string[]) => [...sources].every(source => names.includes(source));
  return all(Object.keys(PROVIDERS)) ? "your payment provider" : all(["sync"]) ? "your database" : all(["server"]) ? "your server" : "your server or your payment provider";
}
/** The filters without this one, or without those of the segment. */
const leftOf = (filters: Filters, name: FilterName | "segment"): Filters => Object.fromEntries(Object.entries(filters).filter(([key]) => (name === "segment" ? !withSegment(key) : key !== name)));
/** The visitors in totals by day: all of them, and those that pass each of these. No total can say two things at once, so such a one adds nobody. */
const summed = (site: Site, range: Pick<Range, "from" | "to">, each: Filters[]) => Promise.all([{}, ...each].map(async filters => Number((await pastSums(site, range, { filters }))[0]?.visitors ?? 0)));
