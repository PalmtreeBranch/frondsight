import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reset, sql, stop } from "./helpers.ts";
import { judge, makeWorld, type Judge, type Wanted, type World } from "./plain.ts";
import { Params } from "../lib/core/db.ts";
import { accountsWhere, DIMENSIONS, eventsWhere, FILTER_KEYS, filterName, filtersOfTests, sessionWhere, testsFor, testsOf, type FilterKey, type Filters } from "../lib/query/filters.ts";
import { whom } from "../lib/query/whom.ts";

/** Every field with every way to compare, against a slow plain look at each row. */
let world: World, plain: Judge;
beforeAll(async () => { await reset(); world = await makeWorld(); plain = judge(world); });
afterAll(stop);

const FROM = new Date("2026-11-22T00:00:00Z"), TO = new Date("2026-12-21T00:00:00Z"), within = (at: Date) => at >= FROM && at < TO, ALL = { accounts: true, money: true };
const filtersOf = (wanted: Wanted[]): Filters => filtersOfTests(wanted.map(({ key, test, values }) => ({ name: filterName(key as FilterKey, test), values })));
const ids = async (text: string, params: Params) => (await sql<{ id: string }>(text, params.values)).map(row => String(row.id)).sort();
async function asked(filters: Filters) {
  const visits = new Params(), events = new Params(), accounts = new Params();
  return {
    visits: await ids(`select s.id from frondsight.sessions s where ${sessionWhere(visits, "s1", FROM, TO, filters)}`, visits),
    events: await ids(`select e.id from frondsight.events e where ${eventsWhere(events, "s1", FROM, TO, filters)}`, events),
    accounts: await ids(`select a.id from frondsight.accounts a where ${accountsWhere(accounts, "s1", filters)}`, accounts),
  };
}
const expected = (wanted: Wanted[]) => ({
  visits: world.visits.filter(visit => within(visit.started_at) && plain.visit(visit, wanted)).map(({ id }) => id).sort(),
  events: world.events.filter(event => within(event.ts) && plain.event(event, wanted)).map(({ id }) => String(id)).sort(),
  accounts: world.accounts.filter(account => plain.account(account, wanted)).map(({ id }) => id).sort(),
});

/** What is worth asking a field: values that are there, one that is not, signs that mean something elsewhere, nothing at all, and two at once. */
function values(key: string): string[][] {
  if (key === "reached") return [["demo_booked"], ["paid"], ["renewed"], ["refunded"], ["trial_started"], ["signed_up"], ["lead"], ["report_made", "call"], ["invoice_paid"], ["nobody_did_this"], ["paid", "signup"]];
  if (key === "visits") return [["1"], ["3"], ["2", "4"], ["1000"]];
  if (key.startsWith("account:")) return [["Pro"], ["50%_o'ff\\"], ["(none)"], ["Pro", "(none)"], ["x"], ["5", "true"], ["o"], ["%"]];
  const odd = [["%"], ["_"], ["'"], ["\\"], ["nothing like it"]];
  if (key === "page" || key === "entry" || key === "exit") return [["/"], ["/blog"], ["/blog/*"], ["/blog*"], ["/*"], ["/50%"], ["/a_b"], ["/it's", "/back\\slash"], ["BLOG"], ...(key === "page" ? [] : [["(none)"]]), ...odd];
  if (key === "event") return [["signup"], ["call", "report_made"], ["invoice_paid"], ["paid"], ["a"], ["PAID"], ...odd];
  if (key === "region") return [["SE:Stockholm"], ["stockholm"], ["US:Illinois", "(none)"], ["(none)"], ["ill"], ["SE:stockholm"], ...odd];
  if (key === "city") return [["US:Illinois:Springfield"], ["Springfield"], ["MC::Monaco"], ["(none)"], ["SPRING", "ON"], ["SE:Stockholm:Solna", "berlin"], ...odd];
  const column = DIMENSIONS[key as keyof typeof DIMENSIONS].column, there = column ? [...new Set(world.visits.flatMap(visit => (visit as unknown as Record<string, string | null>)[column] ?? []))] : ["Google", "X", "newsletter", "somewhere.example"];
  return [...there.map(value => [value]), ["(none)"], [there[0], "(none)"], there.slice(0, 2), ...(key === "utm_campaign" ? [["123456789"], ["123456789", "autumn"]] : []), ...odd];
}
const PROPS = ["account:plan", "account:seats", "account:vip", "account:__proto__", "account:plan.not", "account:missing"], KEYS = [...FILTER_KEYS, ...PROPS] as FilterKey[];
const singles = () => KEYS.flatMap(key => testsFor(key).flatMap(test => values(key).map(list => ({ key, test, values: test === "least" || test === "most" ? list.slice(0, 1) : list }) as Wanted)));

describe("the same filter gives the same people everywhere", () => {
  it.each(KEYS)("%s, with every way to compare", async key => {
    let some = 0;
    for (const wanted of singles().filter(item => item.key === key)) {
      const filters = filtersOf([wanted]), want = expected([wanted]);
      expect(testsOf(filters)).toHaveLength(1);
      expect({ wanted, ...(await asked(filters)) }).toEqual({ wanted, ...want });
      if (want.visits.length && want.visits.length < world.visits.filter(visit => within(visit.started_at)).length) some++;
    }
    // A test that lets everybody through, or nobody, proves nothing.
    expect(some).toBeGreaterThan(0);
  }, 120_000);
  it("whether whom it means was looked up before or not", async () => {
    const people = singles().filter(({ key }) => key === "reached" || key === "visits" || key.startsWith("account:"));
    for (const wanted of people) expect({ wanted, ...(await asked(await whom(world.site, ALL, filtersOf([wanted])))) }).toEqual({ wanted, ...expected([wanted]) });
  }, 120_000);
  it("with several filters at once, which all have to be passed", async () => {
    const all = singles(), pick = (n: number, i: number) => all[(n * 7919 + i * 104_729) % all.length];
    for (let n = 0; n < 150; n++) {
      const wanted = [...new Map([0, 1, 2].map(i => pick(n, i)).map(item => [`${item.key} ${item.test}`, item])).values()];
      expect({ wanted, ...(await asked(n % 2 ? filtersOf(wanted) : await whom(world.site, ALL, filtersOf(wanted)))) }).toEqual({ wanted, ...expected(wanted) });
    }
  }, 120_000);
  it("and what is not X is everything else, but for people who cannot be counted or have no account", async () => {
    const everything = await asked({});
    for (const { key, values: list } of singles().filter(({ test, key }) => test === "is" && key !== "visits" && !key.startsWith("account:"))) {
      const [yes, no] = [await asked(filtersOf([{ key, test: "is", values: list }])), await asked(filtersOf([{ key, test: "not", values: list }]))];
      for (const what of ["visits", "events", "accounts"] as const) expect([key, list, what, [...yes[what], ...no[what]].sort()]).toEqual([key, list, what, everything[what]]);
    }
  }, 120_000);
});
