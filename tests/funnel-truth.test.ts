import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { at, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import type { Site } from "../lib/core/sites.ts";
import type { Condition, Step } from "../lib/query/conditions.ts";
import { gapsOf, lastDone, revenueOf, runFunnel, type Entity, type FunnelShape } from "../lib/query/funnels.ts";
import { walk } from "../lib/query/funnel-math.ts";
import { resolveRange } from "../lib/query/range.ts";

/**
 * Funnels against a slow and plain count of the same events, one person after the other and every way through. Whatever makes
 * the question to the database fast, such as leaving out what somebody did many times in a row, must not change a number.
 */
interface Row { id: number; ts: number; name: string; path: string | null; hostname: string | null; account_id: string | null; user_id: string | null; visitor_id: string | null; revenue: number | null; currency: string | null; props: Record<string, unknown> }
const HOUR = 3_600_000, now = at("2026-12-20T12:00:00Z"), range = resolveRange({ from: "2026-12-05", to: "2026-12-14" }, "Europe/Stockholm", now), FROM = range.from.getTime(), TO = range.to.getTime();
let site: Site, rows: Row[], left: Set<string>, seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, one = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];

beforeAll(async () => {
  await reset(); site = await makeSite("s1", { currency: "EUR" });
  for (let i = 0; i < 90; i++) await insert("accounts", { site_id: "s1", id: `a${i}`, excluded: i % 15 === 0 });
  const taken = new Set<number>(), moment = () => { let ts; do ts = FROM - 4 * 86_400_000 + Math.floor(random() * 20 * 86_400) * 1_000; while (taken.has(ts)); taken.add(ts); return ts; };
  const made = Array.from({ length: 6_000 }, () => {
    const n = Math.floor(random() ** 2 * 90), web = random() < .6, known = random() < (web ? .4 : 1), kind = web ? one(["$pageview", "$pageview", "$pageview", "signup", "export"]) : one(["export", "invite", "invoice_paid", "refund", "paid", "left"]), view = kind === "$pageview", money = ["invoice_paid", "refund"].includes(kind);
    return { site_id: "s1", ts: new Date(moment()), name: kind, source: web ? "browser" : "server", path: web ? one(["/", "/pricing", "/pricing/teams", "/Blog/pricing-tips", "/docs", "/docs/a"]) : null, hostname: web ? one(["www.example.com", "app.example.com"]) : null,
      visitor_id: web ? `v${n}` : null, account_id: known && random() < .97 ? `a${n}` : null, user_id: known ? `u${n}-${Math.floor(random() * 2)}` : null, revenue: money ? (kind === "refund" ? -1 : 1) * Math.round(random() * 9_000) / 100 : null, currency: money ? (random() < .9 ? "EUR" : "USD") : null, props: view ? {} : { plan: one(["pro", "free", "Pro plus"]), seats: one([1, 5, 12, "many"]) } };
  });
  await sql("insert into frondsight.events (site_id, ts, name, source, path, hostname, visitor_id, account_id, user_id, revenue, currency, props) select site_id, ts, name, source, path, hostname, visitor_id, account_id, user_id, revenue, currency, coalesce(props, '{}') from json_populate_recordset(null::frondsight.events, $1)", [JSON.stringify(made)]);
  rows = (await sql<any>("select id, ts, name, path, hostname, account_id, user_id, visitor_id, revenue::float8 as revenue, currency, props from frondsight.events order by ts")).map(row => ({ ...row, ts: row.ts.getTime() }));
  left = new Set((await sql<{ id: string }>("select id from frondsight.accounts where excluded")).map(row => row.id));
}, 60_000);
afterAll(stop);

const bare = (page: string) => (page.length > 1 ? page.replace(/\/+$/, "") : page);
const fits = (row: Row, { event, page, match = "is", host, filters = [] }: Condition): boolean => {
  if (page !== undefined) {
    if (row.name !== "$pageview" || (host && row.hostname !== host)) return false;
    const path = row.path!, below = page.slice(0, -1);
    const yes = match === "has" ? path.toLowerCase().includes(page.toLowerCase()) : match === "ends" ? path.toLowerCase().endsWith(bare(page).toLowerCase()) : page.endsWith("*") ? path.startsWith(below) || (below.endsWith("/") && path === bare(below)) : path === bare(page);
    if (yes === (match === "not")) return false;
  } else if (!(row.name === event || (event === "paid" && (row.revenue ?? 0) > 0) || (event === "refunded" && (row.revenue ?? 0) < 0))) return false;
  return filters.every(({ key, op, value }) => { const has = row.props[key] === undefined ? null : String(row.props[key]); return op === "is" ? has === value : op === "is_not" ? has !== value : op === "contains" ? !!has?.toLowerCase().includes(value!.toLowerCase()) : op === "exists" ? has !== null : op === "not_exists" ? has === null : /^-?\d+(\.\d+)?$/.test(has ?? "") && (op === "gt" ? Number(has) > Number(value) : Number(has) < Number(value)); });
};
const whoIs = (row: Row, entity: Entity) => (entity === "account" ? row.account_id : entity === "user" ? row.user_id : entity === "visitor" ? row.visitor_id : row.account_id ? `a:${row.account_id}` : row.visitor_id && `v:${row.visitor_id}`);
function people(funnel: FunnelShape) {
  const all = new Map<string, Row[]>();
  for (const row of rows) { const who = whoIs(row, funnel.entity); if (who && !left.has(row.account_id ?? "") && row.ts < now.getTime()) all.set(who, [...all.get(who) ?? [], row]); }
  return all;
}
/** How far somebody comes on the best of all their ways, trying each. Whoever begins again before a step is measured by the newer beginning, so only the time of that one can run out. */
function furthest(mine: Row[], { steps, ordering, window_hours }: FunnelShape): number {
  const W = window_hours * HOUR, starts = mine.filter(row => row.ts >= FROM && row.ts < TO && fits(row, steps[0]));
  if (ordering === "any") { if (!starts.length) return 0; let n = 1; while (n < steps.length && mine.some(row => Math.abs(row.ts - starts[0].ts) <= W && fits(row, steps[n]))) n++; return n; }
  const clean = (step: number, from: number, to: number, end: boolean) => { for (let i = step + 1; i < steps.length && steps[i].absent; i++) if (mine.some(row => row.ts > from && (end ? row.ts <= to : row.ts < to) && fits(row, steps[i]))) return i; return Infinity; };
  const known = new Map<string, number>(), far = (step: number, time: number, start: number): number => {
    const key = `${step} ${time} ${start}`, there = known.get(key); if (there !== undefined) return there;
    let next = step + 1; while (steps[next]?.absent) next++;
    let best = step + 1; const until = start + W, again = starts.some(row => row.ts > start && row.ts < time), over = until <= now.getTime() && !again;
    if (next > step + 1) { const broke = clean(step, time, Math.min(until, now.getTime()), true); if (broke === Infinity) { if (over) best = next; } else best = broke; }
    if (next < steps.length) for (const row of mine) if (row.ts > time && row.ts <= until && fits(row, steps[next]) && clean(step, time, row.ts, false) === Infinity) best = Math.max(best, far(next, row.ts, start));
    known.set(key, best); return best;
  };
  return Math.max(0, ...starts.map(row => far(0, row.ts, row.ts)));
}

const FUNNELS: [string, Step[], Partial<FunnelShape>?][] = [
  ["pages and an event", [{ page: "/" }, { page: "/pricing/" }, { event: "signup" }]], ["any page first", [{ page: "/*" }, { event: "export" }, { event: "export" }]],
  ["a part of an address", [{ page: "PRICING", match: "has" }, { page: "/docs/*" }, { page: "teams", match: "ends" }]], ["another page than one", [{ page: "/pricing/*" }, { page: "/pricing/*", match: "not", host: "app.example.com" }, { event: "signup" }]],
  ["properties", [{ event: "export", filters: [{ key: "plan", op: "contains", value: "pro" }, { key: "seats", op: "gt", value: "4" }] }, { event: "export", filters: [{ key: "plan", op: "is_not", value: "pro" }] }]],
  ["money", [{ event: "export" }, { event: "paid" }, { event: "refunded" }]], ["in any order", [{ event: "signup" }, { page: "/docs" }, { event: "invite" }], { ordering: "any" }],
  ["something that should not come last", [{ event: "export" }, { event: "paid" }, { event: "left", absent: true }]], ["something that should not come in between", [{ page: "/*" }, { page: "/docs", absent: true }, { event: "signup" }]],
  ["two that should not come in between", [{ event: "export" }, { event: "left", absent: true }, { event: "refund", absent: true }, { event: "invite" }]], ["the same again, and something that should not", [{ event: "export" }, { event: "export" }, { event: "export", absent: true }]],
  ["twelve steps", Array.from({ length: 12 }, (_, i) => (i % 2 ? { event: "export" } : { page: "/*" }))],
];
describe.each(["account", "user", "visitor", "mixed"] as Entity[])("a funnel that counts by %s", entity => {
  it.each(FUNNELS.flatMap(([name, steps, more]) => [6, 72].map(hours => [name, hours, steps, more] as const)))("agrees about %s within %i hours", async (_, window_hours, steps, more) => {
    const funnel: FunnelShape = { entity, ordering: "sequential", window_hours, steps, ...more }, result = await runFunnel(site, funnel, range, undefined, now), all = people(funnel);
    const want = new Map([...all].map(([who, mine]) => [who, furthest(mine, funnel)] as const).filter(([, reached]) => reached)), have = new Map(result.progress.map(entry => [entry.entity, entry.reached]));
    expect([...have].filter(([who, reached]) => want.get(who) !== reached).map(([who, reached]) => `${who}: ${reached}, and not ${want.get(who)}`)).toEqual([]); expect(have.size).toBe(want.size); expect(have.size).toBeGreaterThan(5);
    expect(result.steps.map(step => step.count)).toEqual(steps.map((_, i) => [...want.values()].filter(reached => reached > i).length));
    // The money of a step, person by person: each payment once, whoever of an account it was.
    const accounts = new Map<string, string>(); for (const row of rows) if (row.user_id && row.account_id) accounts.set(row.user_id, row.account_id);
    if (entity === "account") {
      const paid = steps.map((_, i) => Math.round(result.progress.filter(entry => entry.reached > i).flatMap(entry => all.get(entry.entity)!.filter(row => row.revenue && row.currency === "EUR" && row.ts >= entry.times[lastDone(steps, i)] && row.ts <= entry.entered + window_hours * HOUR)).reduce((sum, row) => sum + row.revenue!, 0) * 100) / 100);
      expect(await revenueOf(site, funnel, range, result) ?? steps.map(() => 0)).toEqual(paid.map(sum => sum || 0));
    }
  });
});

describe("many things in the same moment", () => {
  // A payment company and an import know no more than the second, or the day. Then the order of the steps decides.
  beforeAll(async () => { await sql("update frondsight.events set ts = date_trunc('hour', ts)"); for (const row of rows) row.ts -= row.ts % HOUR; });
  it.each(FUNNELS.filter(([name]) => /^(money|something|two|the same|in any)/.test(name)))("change nothing about %s when what is done many times in a row is left out", async (_, steps, more) => {
    for (const entity of ["account", "mixed"] as Entity[]) {
      const funnel: FunnelShape = { entity, ordering: "sequential", window_hours: 72, steps, ...more }, all = [...people(funnel)].flatMap(([who, mine]) => mine.map(row => ({ entity: who, at: row.ts, mask: steps.reduce((mask, step, i) => mask | (fits(row, step) ? 1 << i : 0), 0) })).filter(({ mask }) => mask));
      all.sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : a.at - b.at || (a.mask & -a.mask) - (b.mask & -b.mask)));
      const { progress } = await runFunnel(site, funnel, range, undefined, now); expect(progress.length).toBeGreaterThan(5);
      expect(progress).toEqual(walk(all, steps.length, 72 * HOUR, { from: FROM, to: TO }, funnel.ordering, undefined, gapsOf(funnel, now)));
    }
  });
});
