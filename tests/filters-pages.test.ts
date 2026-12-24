import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reset, stop } from "./helpers.ts";
import { filtersOf, judge, makeWorld, mixed, singles, twice, type Happened, type Judge, type User, type Visit, type Wanted, type World } from "./plain.ts";
import { rowFilters } from "../lib/narrow.ts";
import { accountCounts, accountTotals, listAccounts, silentAccounts, type Silent } from "../lib/query/accounts.ts";
import { MODELS, type Model } from "../lib/query/attribution-math.ts";
import { moneyReport, NONE, SOURCE_BY, sourceReport, UNKNOWN, type SourceBy } from "../lib/query/attribution.ts";
import { eventAccounts, eventList, eventReport, everybody, latestEvents, silentEvents, splitEvent } from "../lib/query/events.ts";
import { walk, type FunnelRow } from "../lib/query/funnel-math.ts";
import { runBefore, runFunnel, type FunnelShape } from "../lib/query/funnels.ts";
import { whyNot, type FilterKey, type Filters, type Subject } from "../lib/query/filters.ts";
import { boughtIn } from "../lib/query/buyers.ts";
import { journeys } from "../lib/query/journeys.ts";
import { leadReport } from "../lib/query/leads.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { isoDate, resolveRange, type Range } from "../lib/query/range.ts";
import { fitWithout, neverSeen, type Counted } from "../lib/query/nothing.ts";
import { recurringReport, recurringTotals } from "../lib/query/recurring.ts";
import { notSingly } from "../lib/query/singly.ts";
import { retention } from "../lib/query/retention.ts";
import { listVisits } from "../lib/query/visits.ts";
import { breakdown, isOptional, webOverview, type BreakdownKey } from "../lib/query/web.ts";
import { readLink } from "../lib/query/whole-link.ts";
import { whom } from "../lib/query/whom.ts";
import { reportByName, reports } from "../lib/reports/registry.ts";
import { memberView } from "../lib/share/view.ts";

/** The same filters on every page, each against a slow plain count of the same people. */
const ME = memberView("admin");
let world: World, plain: Judge, range: Range, all: Wanted[], some: Wanted[][], /** From here on the first of them stands in a segment, and the others on top of it. */ named: number;
beforeAll(async () => {
  // A month that is over, because some pages go by today's clock.
  await reset(); world = await makeWorld({ seed: 11, visits: 170, now: new Date(Date.now() - 3_600_000) }); plain = judge(world); range = resolveRange({ range: "30d" }, world.site.timezone, world.now); all = singles(world);
  // Alone, so that it is seen which one goes wrong, and up to three together.
  some = [[], ...Array.from({ length: 45 }, (_, n) => [all[(n * 6151) % all.length]]), ...Array.from({ length: 45 }, (_, n) => mixed(all, n + 500))]; named = some.length;
  some.push(...Array.from({ length: 30 }, (_, n) => (n % 2 ? twice(all, n + 70) : mixed(all, n + 1_300))));
});
afterAll(stop);

const within = (at: Date | null) => at !== null && at >= range.from && at < range.to, round = (value: number) => Math.round(value * 1e6) / 1e6, visitsOf = (wanted: Wanted[]) => world.visits.filter(visit => within(visit.started_at) && plain.visit(visit, wanted)), eventsOf = (wanted: Wanted[]) => world.events.filter(event => within(event.ts) && plain.event(event, wanted));
const sorted = (found: Silent | null) => found && { ...found, keys: [...found.keys].sort() as string[] };
const count = <T>(list: T[], of: (item: T) => string | null) => { const found: Record<string, number> = {}; for (const item of list) { const key = of(item); if (key !== null) found[key] = (found[key] ?? 0) + 1; } return found; };
const group = <T>(list: T[], of: (item: T) => (string | null)[]) => { const found = new Map<string, T[]>(); for (const item of list) for (const key of new Set(of(item))) if (key !== null) found.set(key, [...(found.get(key) ?? []), item]); return found; };
/** Runs a page with each of the filters, every other time with the people looked up before, and compares what it says. */
async function agree<T>(pick: (wanted: Wanted[]) => boolean, page: (filters: Filters, wanted: Wanted[]) => Promise<T>, slow: (wanted: Wanted[]) => T) {
  let told = 0;
  for (const [n, wanted] of some.entries()) {
    if (!pick(wanted)) continue;
    const given = filtersOf(wanted, n < named ? 0 : 1), filters = n % 2 ? given : await whom(world.site, ME, given);
    expect({ wanted, says: await page(filters, wanted) }).toEqual({ wanted, says: slow(wanted) }); told++;
  }
  expect(told).toBeGreaterThan(30);
}
const any = () => true;

describe("the pages about visits", () => {
  it("overview: visitors, visits and page views, in all and over time", () => agree(any, async filters => {
    const { totals, series } = await webOverview(world.site, range, filters), sum = (key: "visits" | "pageviews") => series.reduce((all, point) => all + point[key], 0);
    return { visitors: totals.visitors, visits: totals.visits, pageviews: totals.pageviews, overTime: [sum("visits"), sum("pageviews")] };
  }, wanted => { const visits = visitsOf(wanted), pageviews = visits.reduce((sum, visit) => sum + visit.pageviews, 0); return { visitors: plain.visitors(visits), visits: visits.length, pageviews, overTime: [visits.length, pageviews] }; }), 120_000);

  const LISTS: BreakdownKey[] = ["channel", "service", "referrer", "utm_campaign", "entry", "exit", "host", "country", "region", "city", "device", "page", "event"];
  it.each(LISTS)("overview: the list by %s", key => agree(any, async filters => Object.fromEntries((await breakdown(world.site, range, key, filters, 1_000, [], ME)).map(row => [row.value, [row.visitors, row.extra ?? null, round(row.share)]])), wanted => {
    const visits = visitsOf(wanted), total = plain.visitors(visits), deep = key === "page" || key === "event", happened = (visit: Visit) => plain.inside(visit).filter(event => (key === "page" ? event.name === "$pageview" && event.path !== null : event.name !== "$pageview")), named = (event: Happened) => (key === "page" ? event.path! : event.name);
    const rows = group(visits, visit => (deep ? happened(visit).map(named) : [plain.said(visit, key, true) ?? (isOptional(key) ? null : NONE)])), times = count([...new Set(visits.flatMap(happened))], named);
    return Object.fromEntries([...rows].map(([value, list]) => [value, [plain.visitors(list), deep ? times[value] : null, round(plain.visitors(list) / total)]]));
  }), 120_000);
  it("sources: the visitors, in all and for each channel", () => agree(any, async filters => { const { rows, totals } = await sourceReport(world.site, range, { filters }); return { all: totals.visitors, rows: Object.fromEntries(rows.filter(row => row.visitors).map(row => [row.value, row.visitors])) }; },
    wanted => { const visits = visitsOf(wanted); return { all: plain.visitors(visits), rows: Object.fromEntries([...group(visits, visit => [visit.channel])].map(([value, list]) => [value, plain.visitors(list)])) }; }), 120_000);
  it("visits: one by one", () => agree(wanted => wanted.every(({ key }) => key !== "region" && key !== "city"), async filters => (await listVisits(world.site, ME, range, filters, { limit: 1_000 })).visits!.map(({ id }) => id).sort(), wanted => visitsOf(wanted).map(({ id }) => id).sort()), 120_000);
  it("journeys: every visit in which something happened, and from a page on", async () => {
    const seen = (visit: Visit) => world.events.filter(event => event.session_id === visit.id && within(event.ts));
    await agree(any, async filters => (await journeys(world.site, range, { unit: "session", show: "both", depth: 4 }, filters)).total, wanted => visitsOf(wanted).filter(visit => seen(visit).length).length);
    await agree(any, async filters => (await journeys(world.site, range, { unit: "session", show: "pages", depth: 3, start: "/pricing" }, filters)).total,
      wanted => world.visits.filter(visit => plain.visit(visit, wanted) && seen(visit).some(event => event.path === "/pricing" && event.name === "$pageview" && !plain.excluded(event.account_id))).length);
  }, 120_000);
});

describe("the pages about events", () => {
  it("the list: how often, how many accounts and how many visitors", () => agree(any, async filters => Object.fromEntries((await eventList(world.site, range, filters)).rows.map(row => [row.name, [row.count, row.accounts, row.visitors, row.trend.reduce((a, b) => a + b, 0)]])), wanted => Object.fromEntries([...group(eventsOf(wanted).filter(event => event.name !== "$pageview"), event => [event.name])]
    .map(([name, list]) => [name, [list.length, new Set(list.flatMap(event => event.account_id ?? [])).size, plain.visitors(list.filter(event => event.visitor_id) as unknown as Visit[]), list.length]]))), 120_000);
  it.each(["demo_booked", "invoice_paid"])("one event, %s: its totals, its days, its values, who did it and the latest", name => agree(any, async filters => {
    const { totals, points } = (await eventReport(world.site, range, name, filters))!, split = await splitEvent(world.site, range, name, "origin", "account", 100, filters);
    return { totals, days: points.reduce((sum, point) => sum + point.count, 0), split: Object.fromEntries(split.rows.map(row => [row.value, row.count])), who: (await eventAccounts(world.site, range, name, 1_000, filters)).map(row => [row.id, row.count]).sort(), latest: (await latestEvents(world.site, range, name, 1_000, filters)).map(row => Number(row.id)).sort((a, b) => a - b) };
  }, wanted => {
    const list = eventsOf(wanted).filter(event => event.name === name), accounts = count(list, event => event.account_id);
    return { totals: { count: list.length, accounts: Object.keys(accounts).length, visitors: plain.visitors(list.filter(event => event.visitor_id) as unknown as Visit[]), revenue: list.reduce((sum, event) => sum + (event.revenue ?? 0), 0) }, days: list.length, split: count(list, event => event.source), who: Object.entries(accounts).sort(), latest: list.map(({ id }) => id).sort((a, b) => a - b) };
  }), 120_000);

  it("and of how many of them nobody knows what was asked", async () => {
    const mute = (event: Happened) => (key: string) => !event.session_id && plain.lacks(event.account_id, key);
    await agree(any, async filters => sorted(await silentEvents(world.site, range, filters)), wanted => plain.silent(world.events.filter(event => event.name !== "$pageview" && within(event.ts) && !plain.excluded(event.account_id)).map(mute), wanted));
    await agree(any, async filters => sorted(await silentEvents(world.site, range, filters, "invoice_paid")), wanted => plain.silent(world.events.filter(event => event.name === "invoice_paid" && within(event.ts) && !plain.excluded(event.account_id)).map(mute), wanted));
  }, 120_000);

  const FUNNELS: [string, FunnelShape][] = [
    ["visitors, in order", { entity: "visitor", ordering: "sequential", window_hours: 72, steps: [{ page: "/blog*" }, { event: "signup" }] }],
    ["accounts, in order", { entity: "account", ordering: "sequential", window_hours: 240, steps: [{ event: "demo_booked" }, { event: "invoice_paid" }] }],
    ["accounts, in any order", { entity: "account", ordering: "any", window_hours: 240, steps: [{ page: "/pricing" }, { event: "invoice_paid" }, { event: "call" }] }],
    ["everybody, one step", { entity: "mixed", ordering: "sequential", window_hours: 24, steps: [{ event: "call" }] }],
  ];
  it.each(FUNNELS)("a funnel of %s: by the visit of the first step that counts", (_, funnel) => agree(any, async filters => { const { progress, silent } = await runFunnel(world.site, funnel, range, undefined, world.now, filters); return { people: progress.map(({ entity, reached }) => [entity, reached]), silent: sorted(silent) }; }, wanted => {
    const fits = (event: Happened, step: FunnelShape["steps"][number]) => (step.page ? event.name === "$pageview" && event.path !== null && (step.page.endsWith("*") ? event.path.startsWith(step.page.slice(0, -1)) : event.path === step.page) : event.name === step.event);
    const who = (event: Happened) => (funnel.entity === "visitor" ? event.visitor_id : funnel.entity === "account" ? event.account_id : event.account_id ? `a:${event.account_id}` : event.visitor_id ? `v:${event.visitor_id}` : null);
    const list = world.events.flatMap(event => { const entity = who(event), mask = funnel.steps.reduce((sum, step, i) => sum + (fits(event, step) ? 1 << i : 0), 0); return entity !== null && mask && !plain.excluded(event.account_id) ? [{ event, entity, mask, at: event.ts.getTime() }] : []; })
      .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0) || a.at - b.at || (a.mask & -a.mask) - (b.mask & -b.mask) || a.event.id - b.event.id);
    // The counted start is looked up again by its time, which no two starts of one somebody share here.
    const all = walk(list as FunnelRow[], funnel.steps.length, funnel.window_hours * 3_600_000, { from: +range.from, to: +range.to }, funnel.ordering).map(entry => ({ ...entry, start: list.find(row => row.entity === entry.entity && row.at === entry.entered && row.mask & 1)!.event }));
    return { people: all.filter(({ start }) => plain.event(start, wanted)).map(({ entity, reached }) => [entity, reached]), silent: plain.silent(all.map(({ start }) => key => !start.session_id && plain.lacks(start.account_id, key)), wanted) };
  }), 120_000);
});

describe("the pages about accounts", () => {
  it("accounts: the list and the numbers above it", () => agree(any, async filters => ({ list: (await listAccounts(world.site, { perPage: 1_000, filters })).rows.map(({ id }) => id).sort(), all: (await accountCounts(world.site, filters)).all }),
    wanted => { const list = world.accounts.filter(account => plain.account(account, wanted)).map(({ id }) => id).sort(); return { list, all: list.length }; }), 120_000);
  it("and those that are left out, by what they did themselves", () => agree(any, async filters => ({ list: (await listAccounts(world.site, { status: "excluded", perPage: 1_000, filters })).rows.map(({ id }) => id).sort(), all: (await accountCounts(world.site, filters)).excluded }),
    wanted => { const list = world.accounts.filter(account => plain.account(account, wanted, true)).map(({ id }) => id).sort(); return { list, all: list.length }; }), 120_000);
  it("the figures of the overview: who did something, signed up and paid in the period", () => agree(any, async filters => accountTotals(world.site, range.from, range.to, filters), wanted => {
    const mine = world.accounts.filter(account => plain.account(account, wanted)), did = (test: (event: Happened) => boolean) => mine.filter(({ id }) => world.events.some(event => event.account_id === id && within(event.ts) && test(event))).length;
    return { active: did(event => event.source !== "stripe" && !/^(trial_started$|subscription_)/.test(event.name)), created: mine.filter(({ created_at }) => within(created_at)).length, paying: did(event => (event.revenue ?? 0) > 0) };
  }), 120_000);
  it("and of how many accounts nobody knows what was asked", () => agree(any, async filters => sorted(await silentAccounts(world.site, filters)), wanted => plain.silent(world.accounts.filter(({ excluded }) => !excluded).map(({ id }) => key => plain.lacks(id, key)), wanted)), 120_000);
  it("journeys: every account that did something", () => agree(any, async filters => (await journeys(world.site, range, { unit: "account", show: "events", depth: 4, start: "demo_booked" }, filters)).total,
    wanted => world.accounts.filter(account => plain.account(account, wanted) && world.events.some(event => event.account_id === account.id && within(event.ts) && event.name === "demo_booked")).length), 120_000);
  it("retention: accounts since they began, and users since they were first seen", async () => {
    const cohorts = { period: "month", cohorts: 6, back: "any", mode: "on" } as const, did = (user: User) => world.events.some(event => event.user_id === user.id && event.source !== "stripe" && !/^(trial_started$|subscription_)/.test(event.name));
    await agree(any, async filters => (await retention(world.site, { ...cohorts, entity: "account", start: "created" }, filters)).total, wanted => world.accounts.filter(account => account.created_at && plain.account(account, wanted)).length);
    await agree(any, async filters => (await retention(world.site, { ...cohorts, entity: "user", start: "first" }, filters)).total, wanted => world.users.filter(user => did(user) && plain.user(user, wanted)).length);
  }, 120_000);
  it("recurring revenue: subscriptions of accounts, and those of nobody", () => agree(any, async filters => { const { totals, rows } = await recurringReport(world.site, range, { filters }); expect((await recurringTotals(world.site, range, filters)).totals).toEqual(totals); return { closing: totals.closing, payers: totals.payers, rows: rows.reduce((sum, row) => sum + row.figures.closing, 0) }; }, wanted => {
    const running = world.subscriptions.filter(sub => sub.status === "active" && sub.changes[0].at < range.to && plain.linked(sub.account_id, wanted)), closing = running.reduce((sum, sub) => sum + sub.changes[0].monthly!, 0);
    return { closing, payers: new Set(running.filter(sub => sub.changes[0].monthly).map(sub => sub.account_id ?? sub.id)).size, rows: closing };
  }), 120_000);
});

describe("money, customers, signups and leads", () => {
  const people = (wanted: Wanted[]) => wanted.every(({ key }) => key === "reached" || key === "visits" || key.startsWith("account:"));
  it("by filters about people: what exactly these people paid", async () => {
    const mine = all.filter(item => people([item])), sets = Array.from({ length: 60 }, (_, n) => (n % 2 ? mixed(mine, n, 2) : [mine[(n * 97) % mine.length]]));
    for (const wanted of sets) {
      const { totals } = await moneyReport(world.site, range, { filters: filtersOf(wanted) }), paid = world.events.filter(event => event.revenue !== null && within(event.ts) && !plain.excluded(event.account_id) && wanted.every(item => plain.person({ account: event.account_id, user: event.user_id, visitor: null }, item)));
      expect({ wanted, revenue: totals.revenue, refunds: totals.refunds, payers: totals.payers }).toEqual({ wanted, revenue: paid.reduce((sum, event) => sum + event.revenue!, 0), refunds: paid.reduce((sum, event) => sum + Math.min(0, event.revenue!), 0), payers: new Set(paid.filter(event => event.revenue! > 0).flatMap(event => event.account_id ?? event.user_id ?? [])).size });
    }
  }, 120_000);

  const KEYS = Object.keys(SOURCE_BY).filter(key => key !== "link") as SourceBy[];
  it.each(KEYS)("narrowed to a row of a list by %s, a page says what the row said", async by => {
    let compared = 0;
    for (const model of ["first", "last", "linear"] as Model[]) {
      const [sources, money] = await Promise.all([sourceReport(world.site, range, { by, model }), moneyReport(world.site, range, { by, model })]);
      // A number means its campaign under every name, so it can be more than one row.
      for (const row of sources.rows.filter(({ value }) => value !== UNKNOWN && !/^\d+$/.test(value)).slice(0, 8)) {
        const filters = Object.fromEntries(Object.entries(rowFilters(by, row.value, { saved: [], whole: sources.rows.flatMap(({ value }) => readLink(value) ?? []) })!).filter(([, value]) => value !== null)) as Filters, [{ totals }, paid] = await Promise.all([sourceReport(world.site, range, { by: "channel", model, filters }), moneyReport(world.site, range, { by: "device", model, filters })]), same = money.rows.find(({ value }) => value === row.value);
        const say = ({ visitors, leads, signups, customers, recurring, revenue }: Record<"visitors" | "leads" | "signups" | "customers" | "recurring" | "revenue", number>) => [visitors, leads, signups, customers, recurring, revenue].map(round);
        expect({ by, model, value: row.value, says: say(totals), money: [paid.totals.revenue, paid.totals.customers].map(round) }).toEqual({ by, model, value: row.value, says: say(row), money: [same?.revenue ?? 0, same?.customers ?? 0].map(round) });
        if (row.revenue || row.signups || row.leads) compared++;
      }
    }
    expect(compared).toBeGreaterThan(3);
  }, 120_000);
  it("and with what is not X, everything", async () => {
    const pairs = all.filter(({ key, test }) => (test === "is" || test === "has") && key !== "visits" && !key.startsWith("account:")).filter((_, n) => n % 7 === 0), models = Object.keys(MODELS) as Model[];
    const say = async (model: Model, filters: Filters) => {
      const [sources, money, leads, brought] = await Promise.all([sourceReport(world.site, range, { model, filters }), moneyReport(world.site, range, { model, filters }), leadReport(world.site, range, { model, filters }), outcomes(world.site, range, { model, filters })]), { visitors: _, ...rest } = sources.totals, { unlinked, revenue, fresh, repeat, refunds, customers } = money.totals;
      return { ...rest, paid: revenue, fresh, repeat, refunds, unlinked, bought: customers, series: money.series.reduce((sum, point) => sum + point.revenue, 0), asked: leads.totals.leads, turned: leads.totals.customers, overview: brought.totals.revenue, ofOverview: brought.totals.signups };
    };
    for (const [n, { key, test, values }] of pairs.entries()) {
      const model = models[n % models.length], other = test === "is" ? "not" : "hasnt", [whole, yes, no] = await Promise.all([say(model, {}), say(model, filtersOf([{ key, test, values }])), say(model, filtersOf([{ key, test: other, values }]))]);
      expect([key, test, values, model, Object.fromEntries(Object.entries(yes).map(([name, value]) => [name, round(value + no[name as keyof typeof no])]))]).toEqual([key, test, values, model, Object.fromEntries(Object.entries(whole).map(([name, value]) => [name, round(value)]))]);
    }
    expect(pairs.length).toBeGreaterThan(20);
  }, 120_000);
});

describe("when nothing fits", () => {
  const counts: Record<Counted, (wanted: Wanted[]) => number> = { visitors: wanted => plain.visitors(visitsOf(wanted)), accounts: wanted => world.accounts.filter(account => plain.account(account, wanted)).length, events: wanted => eventsOf(wanted).filter(event => event.name !== "$pageview").length };
  it.each(["visitors", "accounts", "events"] as const)("the filter in the way is found, by %s", async what => {
    let helped = 0;
    for (let n = 0; n < 80; n++) {
      const wanted = mixed(all, n + 9_000), filters = n % 2 ? filtersOf(wanted) : await whom(world.site, ME, filtersOf(wanted)), said = await fitWithout(world.site, range, filters, what), count = counts[what];
      const each = wanted.map(item => ({ name: item.test === "is" && item.key !== "account:plan.not" ? item.key : `${item.key}.${item.test}`, count: count(wanted.filter(other => other !== item)) })), most = Math.max(...each.map(item => item.count));
      expect({ wanted, all: said.all, some: said.some }).toEqual({ wanted, all: count(wanted), some: true });
      if (most > said.all) { helped++; expect({ wanted, count: said.without?.count }).toEqual({ wanted, count: most }); expect(each).toContainEqual(said.without); } else expect({ wanted, without: said.without }).toEqual({ wanted, without: null });
    }
    expect(helped).toBeGreaterThan(20);
    // Before anything came, and for accounts on a site that has none.
    const early = { from: new Date(+range.from - 9e10), to: new Date(+range.from - 8e10) };
    expect(await fitWithout(what === "accounts" ? { ...world.site, id: "none" } : world.site, early, { country: "SE", device: "Tablet" }, what)).toEqual({ all: 0, without: null, some: false });
  }, 120_000);
  it("and a segment as a whole, with how many there are without it", async () => {
    for (const what of ["visitors", "accounts", "events"] as const) for (let n = 0; n < 40; n++) {
      const of = mixed(all, n + 12_000, 2), wanted = [...of, ...mixed(all, n * 3 + 13_000, 2)], named = of.length, said = await fitWithout(world.site, range, filtersOf(wanted, named), what), count = counts[what], above = wanted.slice(named);
      const each = [...above.map(item => ({ name: item.test === "is" && item.key !== "account:plan.not" ? item.key : `${item.key}.${item.test}`, count: count(wanted.filter(other => other !== item)) })), { name: "segment", count: count(above) }], most = Math.max(...each.map(item => item.count));
      expect({ wanted, what, all: said.all }).toEqual({ wanted, what, all: count(wanted) }); if (most > said.all) expect(each).toContainEqual(said.without); else expect(said.without).toBeNull(); if (said.without) expect(said.without.count).toBe(most);
    }
  }, 120_000);
  it("an event that no browser ever sent is known by where it comes from", async () => {
    expect(await neverSeen("s1", ["checkout_paid"])).toBe("your payment provider"); expect(await neverSeen("s1", ["report_made"])).toBe("your server"); expect(await neverSeen("s1", ["invoice_paid"])).toBe("your server or your payment provider"); expect(await neverSeen("s1", ["report_made", "refund"])).toBe("your server or your payment provider");
    for (const events of [["signup"], ["invoice_paid", "signup"], ["demo_booked"], ["nobody_did_this"], ["invoice_paid", "nobody_did_this"]]) expect(await neverSeen("s1", events), events.join()).toBeNull();
  });
});

describe("the reports for programs", () => {
  /** The same days as on the pages. */
  const ask = (name: string, args: object = {}): Promise<any> => reportByName(name)!.run(world.site, { ...(reportByName(name)!.input.properties.range ? { from: isoDate(range.from, world.site.timezone), to: isoDate(new Date(+range.to - 1), world.site.timezone) } : {}), ...args });
  const STEPS = [{ event: "signup" }, { event: "call" }], SHAPE: FunnelShape = { entity: "visitor", ordering: "sequential", window_hours: 720, steps: STEPS }, FUNNEL = { steps: STEPS, counts: "visitor" }, two = (value: number) => Math.round(value * 100) / 100;
  const whole = () => resolveRange({ from: isoDate(range.from, world.site.timezone), to: isoDate(new Date(+range.to - 1), world.site.timezone) }, world.site.timezone);
  /** What each report is made of, what it is asked, what is looked at in its answer, and the same from the page, which was held against the plain count above. */
  const TOLD: Record<string, [Subject, object, (answer: any) => unknown, (filters: Filters, range: Range) => Promise<unknown>]> = {
    get_overview: ["money", {}, ({ web: { visitorsBy, ...web }, results }) => [Object.fromEntries(Object.entries(web).filter(([key]) => key !== "pagesPerVisitor")), visitorsBy.new + visitorsBy.returning + visitorsBy.unknown, results.revenue, results.signups, results.payments, results.conversionRate, results.revenuePerVisitor], async (filters, range) => { const [{ totals }, came] = await Promise.all([webOverview(world.site, range, filters), outcomes(world.site, range, { filters })]), { revenue, signups, payments, customers } = came.totals; return [totals, totals.visitors, two(revenue), two(signups), two(payments), customers <= totals.visitors && totals.visitors ? Math.round((customers / totals.visitors) * 10_000) / 10_000 : null, totals.visitors ? two(revenue / totals.visitors) : null]; }],
    get_breakdown: ["money", { by: "device", limit: 200 }, ({ rows }) => rows.filter((row: any) => row.visitors).map((row: any) => [row.value, row.visitors]), async (filters, range) => (await breakdown(world.site, range, "device", filters, 200)).map(row => [row.value, row.visitors])],
    get_visits: ["single", { limit: 100 }, answer => (answer.note ? "few" : answer.visits.map((visit: any) => visit.id)), async (filters, range) => { const { visits, few } = await listVisits(world.site, ME, range, filters, { limit: 100 }); return few ? "few" : visits!.map(visit => visit.id); }],
    list_events: ["events", {}, ({ events, visitors }) => [events.map((row: any) => [row.name, row.times, row.before, row.accounts, row.visitors]), visitors], async (filters, range) => { const [{ rows }, all] = await Promise.all([eventList(world.site, range, filters), everybody(world.site, range, filters)]); return [rows.map(row => [row.name, row.count, row.previous, row.accounts, row.visitors]), all.visitors]; }],
    get_event: ["events", { event: "demo_booked", by: "channel", limit: 200 }, ({ totals, rows, before }) => [totals, before, rows.reduce((sum: number, row: any) => sum + row.times, 0)], async (filters, range) => { const [report, split] = await Promise.all([eventReport(world.site, range, "demo_booked", filters), splitEvent(world.site, range, "demo_booked", "channel", "account", 200, filters)]); return [report!.totals, report!.previous, split.rows.reduce((sum, row) => sum + row.count, 0)]; }],
    run_funnel: ["funnels", FUNNEL, ({ entered, completed, steps }) => [entered, completed, steps.map((step: any) => [step.count, step.before])], async (filters, range) => { const now = new Date(), [now1, past] = await Promise.all([runFunnel(world.site, SHAPE, range, undefined, now, filters), runBefore(world.site, SHAPE, range, now, filters)]); return [now1.entered, now1.completed, now1.steps.map((step, i) => [step.count, past.steps[i].count])]; }],
    explain_funnel: ["funnels", FUNNEL, ({ entered, completed }) => [entered, completed], async (filters, range) => { const { entered, completed } = await runFunnel(world.site, SHAPE, range, undefined, new Date(), filters); return [entered, completed]; }],
    get_stuck_accounts: ["funnels", { ...FUNNEL, counts: "account", step: 1 }, ({ total }) => total, async (filters, range) => (await runFunnel(world.site, { ...SHAPE, entity: "account" }, range, undefined, new Date(), filters)).progress.filter(({ reached }) => reached === 1).length],
    list_accounts: ["accounts", {}, ({ total, counts }) => [total, counts], async filters => { const [{ total }, counts] = await Promise.all([listAccounts(world.site, { filters }), accountCounts(world.site, filters)]); return [total, counts]; }],
    get_sources: ["money", { limit: 200 }, ({ totals, rows }) => [totals.visitors, totals.revenue, rows.length], async (filters, range) => { const { totals, rows } = await sourceReport(world.site, range, { filters }); return [totals.visitors, two(totals.revenue), rows.length]; }],
    get_buyers: ["money", {}, ({ visitors, customers, revenue, where, time }) => [visitors, customers, revenue, where.rows.length + where.tooFewToTell.length, time.customers], async (filters, range) => { const { totals, rows } = await sourceReport(world.site, range, { filters }), { buyers } = await boughtIn(world.site, range, filters); return [totals.visitors, two(totals.customers), two(totals.revenue), rows.filter(row => !row.value.startsWith("(") && (row.visitors || row.customers || row.revenue)).length, buyers.length]; }],
    get_leads: ["money", {}, ({ totals, before }) => [totals.leads, before.leads], async (filters, range) => { const { totals, previous } = await leadReport(world.site, range, { filters }); return [two(totals.leads), two(previous.leads)]; }],
    get_revenue: ["money", {}, ({ totals, previous, untold = 0 }) => [totals.revenue, totals.payers, previous.revenue, untold], async (filters, range) => { const { totals, previous, untold } = await moneyReport(world.site, range, { filters }); return [two(totals.revenue), totals.payers, two(previous.revenue), two(untold)]; }],
    // The page lists the same ones, and neither names anybody where few people live.
    get_payments: ["money", { limit: 1_000 }, ({ payments }) => payments && payments.map((row: any) => [row.id, row.amount]), async (filters, range) => (notSingly(filters) ? null : (await moneyReport(world.site, range, { filters, latest: 1_000 })).recent.map(row => [String(row.id), two(row.revenue)]))],
    get_recurring: ["accounts", {}, ({ totals, before }) => [totals.monthly, totals.paying, before.monthly], async (filters, range) => { const { totals, previous } = await recurringReport(world.site, range, { filters }); return [two(totals.closing), two(totals.payers), two(previous.closing)]; }],
    get_retention: ["accounts", { period: "month", cohorts: 6 }, ({ total }) => total, async filters => (await retention(world.site, { entity: "account", period: "month", cohorts: 6, start: "created", back: "any", mode: "on" }, filters)).total],
    get_journeys: ["visits", {}, ({ total }) => total, async (filters, range) => (await journeys(world.site, range, { unit: "session", show: "pages", depth: 4 }, filters)).total],
  };
  it.each(Object.keys(TOLD))("%s says what its page says, and refuses what it cannot follow", async name => {
    const [subject, args, told, page] = TOLD[name], range = whole(); let followed = 0, refused = 0;
    for (const wanted of [[], ...some.filter((_, n) => n % 3 === 1), [{ key: "city", test: "is", values: ["SE:Stockholm:Stockholm"] } as Wanted]]) {
      const filters = filtersOf(wanted), why = wanted.map(({ key, test }) => whyNot(subject, { key: key as FilterKey, test })).find(Boolean), nowhere = wanted.some(({ key, test, values }) => key === "country" && (test === "is" || test === "not") && values.some(value => !/^([A-Z]{2}|\(none\))$/.test(value)));
      // A page finds nobody from a country that does not exist. A program hears that there is none, before anything else.
      if (nowhere) { await expect(ask(name, { ...args, filters }), JSON.stringify(wanted)).rejects.toThrow("There is no country called"); continue; }
      if (why) { await expect(ask(name, { ...args, filters }), JSON.stringify(wanted)).rejects.toThrow(why); refused++; continue; }
      expect({ wanted, says: told(await ask(name, { ...args, filters })) }).toEqual({ wanted, says: await page(filters, range) }); followed++;
    }
    expect(followed).toBeGreaterThan(15); expect(refused > 0, "refused").toBe(subject === "accounts" || subject === "single");
  }, 120_000);
  it("take filters wherever they are about visitors, and every other refuses them", async () => {
    const taking = reports.filter(report => report.input.properties.filters).map(({ name }) => name);
    expect(taking.sort()).toEqual([...Object.keys(TOLD), "get_live", "get_live_history", "get_search_terms"].sort());
    for (const report of reports) if (!taking.includes(report.name)) {
      expect(report.everybody, report.name).toMatch(/^[A-Z].+\.$/); await expect(report.run(world.site, { filters: { channel: "Email" } }), report.name).rejects.toThrow(`${report.name} knows no filters. ${report.everybody}`);
      // Nothing to narrow by is no filter.
      for (const filters of [{}, undefined, null]) expect(String(await report.run(world.site, { filters }).catch((error: Error) => error)), report.name).not.toContain("knows no filters");
    }
  }, 60_000);
});
