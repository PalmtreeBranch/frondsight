import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { filtersOf, judge, KEYS, makeWorld, mixed, singles, twice, type Judge, type Wanted, type World } from "./plain.ts";
import { getToKnow, Params } from "../lib/core/db.ts";
import { accountsWhere, eventsIn, linkedSql, sessionWhere, testsOf, userSql, type Filters } from "../lib/query/filters.ts";
import { whom } from "../lib/query/whom.ts";

/** Every field with every way to compare, against a slow plain look at each row. */
let world: World, plain: Judge;
beforeAll(async () => { await reset(); world = await makeWorld(); plain = judge(world); });
afterAll(stop);

const FROM = new Date("2026-11-22T00:00:00Z"), TO = new Date("2026-12-21T00:00:00Z"), within = (at: Date) => at >= FROM && at < TO, ALL = { accounts: true, money: true };
const ids = async (text: string, params: Params) => (await sql<{ id: string }>(text, params.values)).map(row => String(row.id)).sort();
async function asked(filters: Filters) {
  const visits = new Params(), events = new Params(), accounts = new Params(), users = new Params(), subscriptions = new Params(), link = linkedSql(subscriptions, "s1", filters, "s");
  return {
    visits: await ids(`select s.id from frondsight.sessions s where ${sessionWhere(visits, "s1", FROM, TO, filters)}`, visits),
    events: await ids(`select e.id from ${eventsIn(events, "s1", FROM, TO, filters)}`, events),
    accounts: await ids(`select a.id from frondsight.accounts a where ${accountsWhere(accounts, "s1", filters)}`, accounts),
    users: await ids(`select u.id from frondsight.users u where ${["u.site_id = 's1'", "not exists (select 1 from frondsight.accounts x where x.site_id = u.site_id and x.id = u.account_id and x.excluded)", ...userSql(users, "s1", filters)].join(" and ")}`, users),
    // Some belong to an account that nobody named.
    subscriptions: await ids(`select s.id from frondsight.subscriptions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id${link.beside} where ${["s.site_id = 's1'", "not coalesce(a.excluded, false)", ...link.tests].join(" and ")}`, subscriptions),
  };
}
const expected = (wanted: Wanted[]) => ({
  visits: world.visits.filter(visit => within(visit.started_at) && plain.visit(visit, wanted)).map(({ id }) => id).sort(),
  events: world.events.filter(event => within(event.ts) && plain.event(event, wanted)).map(({ id }) => String(id)).sort(),
  accounts: world.accounts.filter(account => plain.account(account, wanted)).map(({ id }) => id).sort(),
  users: world.users.filter(user => plain.user(user, wanted)).map(({ id }) => id).sort(),
  subscriptions: world.subscriptions.filter(({ account_id }) => plain.linked(account_id, wanted)).map(({ id }) => id).sort(),
});

describe("the same filter gives the same people everywhere", () => {
  it.each(KEYS)("%s, with every way to compare", async key => {
    let some = 0;
    for (const wanted of singles(world).filter(item => item.key === key)) {
      const filters = filtersOf([wanted]), want = expected([wanted]);
      expect(testsOf(filters)).toHaveLength(1);
      expect({ wanted, ...(await asked(filters)) }).toEqual({ wanted, ...want });
      if (want.visits.length && want.visits.length < world.visits.filter(visit => within(visit.started_at)).length) some++;
    }
    // A test that lets everybody through, or nobody, proves nothing.
    expect(some).toBeGreaterThan(0);
  }, 120_000);
  it("whether whom it means was looked up before or not", async () => {
    const people = singles(world).filter(({ key }) => key === "reached" || key === "visits" || key.startsWith("account:"));
    for (const wanted of people) expect({ wanted, ...(await asked(await whom(world.site, ALL, filtersOf([wanted])))) }).toEqual({ wanted, ...expected([wanted]) });
  }, 120_000);
  it("with several filters at once, which all have to be passed", async () => {
    const all = singles(world);
    for (let n = 0; n < 150; n++) {
      const wanted = mixed(all, n);
      expect({ wanted, ...(await asked(n % 2 ? filtersOf(wanted) : await whom(world.site, ALL, filtersOf(wanted)))) }).toEqual({ wanted, ...expected(wanted) });
    }
  }, 120_000);
  it("with a segment and more on top of it, also by the same field: who passes both", async () => {
    const all = singles(world);
    for (let n = 0; n < 120; n++) {
      const wanted = n % 3 ? twice(all, n) : mixed(all, n + 900), named = wanted.length > 1 ? 1 + n % (wanted.length - 1) : n % 2, filters = filtersOf(wanted, named);
      expect(testsOf(filters)).toHaveLength(wanted.length);
      expect({ wanted, ...(await asked(n % 2 ? filters : await whom(world.site, ALL, filters))) }).toEqual({ wanted, ...expected(wanted) });
    }
  }, 120_000);
  it("and what is not X is everything else, but for people who cannot be counted or have no account", async () => {
    const everything = await asked({});
    for (const { key, values: list } of singles(world).filter(({ test, key }) => test === "is" && key !== "visits" && !key.startsWith("account:"))) {
      const [yes, no] = [await asked(filtersOf([{ key, test: "is", values: list }])), await asked(filtersOf([{ key, test: "not", values: list }]))];
      for (const what of ["visits", "events", "accounts", "users", "subscriptions"] as const) expect([key, list, what, [...yes[what], ...no[what]].sort()]).toEqual([key, list, what, everything[what]]);
    }
  }, 120_000);
});

it("lets everybody through who fits, also when they are too many to go along with each question", async () => {
  await makeSite("s2"); const many = 30_001;
  await sql("insert into frondsight.accounts (site_id, id, first_seen_at, created_at, props) select 's2', 'c' || i, $2, $2, '{\"plan\":\"Many\"}' from generate_series(1, $1::int) i", [many, FROM]);
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, account_id, started_at, last_at) select gen_random_uuid(), 's2', 'p' || i, 'c' || i, $2, $2 from generate_series(1, $1::int) i", [many, FROM]);
  await getToKnow("s2");
  const count = async (filters: Filters) => { const params = new Params(), where = sessionWhere(params, "s2", FROM, TO, await whom({ id: "s2" }, ALL, filters)); return Number((await sql(`select count(*) as n from frondsight.sessions s where ${where}`, params.values))[0].n); };
  expect([await count({ "account:plan": "Many" }), await count({ "account:plan.not": "Many" })]).toEqual([many, 0]);
}, 60_000);
