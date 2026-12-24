import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import type { Site } from "../lib/core/sites.ts";
import { moneyReport, sourceReport } from "../lib/query/attribution.ts";
import { boughtIn, doneBefore, onlyDates, originsOf, peakOf, takenOf } from "../lib/query/buyers.ts";
import { together } from "../lib/insights/about.ts";
import { chanceOf, chancesOf, learnVisits, type VisitsLearned } from "../lib/insights/chances.ts";
import { journeys } from "../lib/query/journeys.ts";
import { resolveRange } from "../lib/query/range.ts";
import { answerTo } from "../lib/reports/asked.ts";
import { reports } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);
const ZONE = "Europe/Stockholm", NOW = at("2026-12-20T12:00Z"), december = resolveRange({ from: "2026-12-01", to: "2026-12-19" }, ZONE, NOW);
const row = (value: string, visitors: number, customers: number, revenue: number) => ({ value, visitors, customers, revenue, payments: customers, leads: 0, signups: 0, goals: 0, recurring: 0, cost: null });
const totalsOf = (rows: ReturnType<typeof row>[]) => ({ visitors: 0, leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, revenue: 0, payments: 0, ...Object.fromEntries((["visitors", "customers", "revenue"] as const).map(key => [key, rows.reduce((sum, one) => sum + one[key], 0)])) });

describe("where buyers come from", () => {
  it("never puts a handful of people first", () => {
    const rows = [row("Google", 5_000, 25, 900), row("Hacker News", 400, 16, 300), row("Village", 3, 2, 5_000), row("(unknown)", 0, 4, 80)], found = originsOf({ rows, totals: totalsOf(rows) }, "paid");
    expect(found.rows.map(({ value }) => value)).toEqual(["Hacker News", "Google"]); expect(found.few.map(({ value }) => value)).toEqual(["Village"]);
    expect([found.most?.value, found.best?.value]).toEqual(["Google", "Hacker News"]); expect(found.untold).toEqual({ customers: 4, revenue: 80 });
  });
  it("names no best one when the difference can be chance", () => {
    const rows = [row("Google", 1_000, 10, 100), row("Bing", 1_000, 13, 90)]; expect(originsOf({ rows, totals: totalsOf(rows) }, "paid").best).toBeNull();
  });
});

const visit = (site: Site, who: string, time: string, path = "/", extra: object = {}) => recordBrowserHit(site, { n: "$pageview", u: `https://x.se${path}`, vid: who.padEnd(24, "x"), ...extra } as any, from(), at(time));
const pays = (site: Site, account: string, time: string, revenue: number) => insert("events", { site_id: site.id, ts: at(time), name: "invoice_paid", source: "stripe", account_id: account, revenue, currency: site.currency });

describe("when they pay and how long they take", () => {
  it("goes by the clock of the site, on the night it changes and where it is half an hour off", async () => {
    const site = await makeSite(), october = resolveRange({ from: "2026-10-01", to: "2026-10-31" }, ZONE, NOW);
    for (const id of ["a", "b"]) await insert("accounts", { site_id: site.id, id, created_at: at("2026-09-01T10:00Z") });
    // Sunday the 25th: 00:30 by universal time is half past two in summer, and 03:30 is half past four in winter.
    await pays(site, "a", "2026-10-25T00:30Z", 10); await pays(site, "a", "2026-10-25T03:30Z", 20); await pays(site, "b", "2026-10-25T23:30Z", 5);
    const { first, all, buyers } = await boughtIn(site, october); expect(buyers).toHaveLength(2);
    expect([all[6][0], all[6][1], all[0][0]]).toEqual([{ payments: 1, revenue: 10 }, { payments: 1, revenue: 20 }, { payments: 1, revenue: 5 }]);
    expect([first[6][0].payments, first[6][1].payments, first[0][0].payments]).toEqual([1, 0, 1]);
    const india = { ...site, timezone: "Asia/Kolkata" }; expect((await boughtIn(india, october)).all[6].map(cell => cell.payments)).toEqual([0, 1, 1, 0, 0, 0]);
    expect(await onlyDates(site, october)).toBe(false);
    await sql("update frondsight.events set ts = date_trunc('day', ts at time zone 'UTC') at time zone 'UTC'"); expect(await onlyDates(site, october)).toBe(true);
  });
  it("names a peak only when there are enough payments and one that stands above", () => {
    const week = (cells: Record<string, number>) => Array.from({ length: 7 }, (_, day) => Array.from({ length: 6 }, (_, block) => ({ payments: cells[`${day}.${block}`] ?? 0, revenue: 0 })));
    expect(peakOf(week({ "1.2": 14, "2.2": 6 }))).toEqual({ day: 1, block: 2 }); expect(peakOf(week({ "1.2": 10, "2.2": 10 }))).toBeNull(); expect(peakOf(week({ "1.2": 19 }))).toBeNull();
  });
  it("counts days one by one, says of how many the first visit is known, and agrees with Sources and Revenue", async () => {
    const site = await makeSite();
    await visit(site, "ann", "2026-12-01T10:00Z", "/blog", { us: "newsletter", um: "email" }); await visit(site, "ann", "2026-12-04T10:00Z", "/pricing", { aid: "a", uid: "ann" }); await pays(site, "a", "2026-12-04T11:00Z", 100);
    await visit(site, "bo", "2026-12-05T10:00Z", "/", { aid: "b", uid: "bo" }); await pays(site, "b", "2026-12-05T10:30Z", 50); await pays(site, "b", "2026-12-06T10:30Z", 50);
    await insert("accounts", { site_id: site.id, id: "c", created_at: at("2025-01-01T10:00Z") }); await pays(site, "c", "2026-12-07T10:00Z", 30);
    const { buyers } = await boughtIn(site, december), taken = takenOf(buyers), money = await moneyReport(site, december), sources = await sourceReport(site, december);
    expect([taken.known, taken.customers, taken.atOnce]).toEqual([2, 3, 1]); expect([taken.days, taken.visits]).toEqual([money.timing.days, money.timing.visits]); expect(buyers).toHaveLength(sources.totals.customers);
    expect(taken.byDays.filter(({ customers }) => customers)).toEqual([{ label: "The same day", customers: 1 }, { label: "3 days", customers: 1 }]);
    const email = await boughtIn(site, december, { channel: "Email" }); expect(email.buyers.map(({ who }) => who)).toEqual(["a:a"]); expect(email.all.flat().reduce((sum, cell) => sum + cell.revenue, 0)).toBe(100);
  });
});

describe("money that is not a plain payment", () => {
  it("adds up to Sources and Revenue with refunds, nothing, another currency, two payments at once and nobody", async () => {
    const site = await makeSite(), ask = (name: string, args: object = {}): Promise<any> => reports.find(one => one.name === name)!.run(site, { from: "2026-12-01", to: "2026-12-19", ...args }), more = (account: string | null, time: string, revenue: number, extra: object = {}) => insert("events", { site_id: site.id, ts: at(time), name: "invoice_paid", source: "stripe", account_id: account, revenue, currency: site.currency, ...extra });
    for (const id of ["back", "free", "far", "twice", "old", "half"]) { await insert("accounts", { site_id: site.id, id, created_at: at("2026-12-01T08:00Z") }); await visit(site, id, "2026-12-01T08:00Z", "/", { aid: id, uid: `u-${id}` }); }
    await more("back", "2026-12-07T10:00Z", 100); await more("back", "2026-12-08T10:00Z", -100, { name: "refund" });
    await more("free", "2026-12-07T10:00Z", 0); await more("far", "2026-12-07T10:00Z", 70, { currency: "JPY" });
    await more("twice", "2026-12-07T10:00Z", 40); await more("twice", "2026-12-07T10:00Z", 40);
    // Paid before the period, and in it only got something back.
    await more("old", "2026-11-03T10:00Z", 90); await more("old", "2026-12-09T10:00Z", -30, { name: "refund" });
    await more("half", "2026-12-10T10:00Z", 50); await more("half", "2026-12-11T10:00Z", -20, { name: "refund" }); await more(null, "2026-12-12T10:00Z", 11);
    const buyers = await ask("get_buyers"), { totals } = await sourceReport(site, december), { buyers: each, all } = await boughtIn(site, december), cells = all.flat();
    expect([buyers.customers, buyers.payments, buyers.revenue]).toEqual([totals.customers, totals.payments, totals.revenue]); expect(each.map(({ who }) => who).sort()).toEqual(["a:back", "a:half", "a:twice"]); expect(each.map(({ revenue }) => revenue).sort((a, b) => a - b)).toEqual([0, 30, 80]);
    // The weeks count what was paid. What went back is no payment, and hangs on no hour.
    expect(cells.reduce((sum, cell) => sum + cell.payments, 0)).toBe(5); expect(cells.reduce((sum, cell) => sum + cell.revenue, 0)).toBe(241); expect(cells.every(({ revenue }) => revenue >= 0)).toBe(true); expect(buyers.time).toMatchObject({ customers: 3, firstVisitKnown: 3 });
    expect((await ask("list_accounts", { pays: "customers" })).accounts.map((row: any) => row.id).sort()).toEqual(["back", "far", "half", "old", "twice"]);
    expect((await ask("list_accounts", { new: "paid" })).accounts.map((row: any) => row.id).sort()).toEqual(["back", "half", "twice"]);
  });
});

describe("the visits before a payment", () => {
  it("counts them all, and says that somebody paid on the first one only when that is so", async () => {
    const site = await makeSite(), signs = (id: string) => ({ aid: id, uid: `user-${id}` });
    // Signs up, comes back directly on three days to use it, and pays.
    for (const day of ["02", "05", "07", "09"]) await visit(site, `ann${day}`, `2026-12-${day}T10:00Z`, "/app", signs("a"));
    await pays(site, "a", "2026-12-09T10:00Z", 10);
    // Came once and was charged when the trial was over, and came once and paid there and then.
    await visit(site, "bo", "2026-12-02T10:00Z", "/", signs("b")); await pays(site, "b", "2026-12-16T10:00Z", 10);
    await visit(site, "cy", "2026-12-03T10:00Z", "/", signs("c")); await pays(site, "c", "2026-12-03T10:00:40Z", 10); await visit(site, "cy2", "2026-12-04T10:00Z", "/", signs("c"));
    // Another site has accounts and users of the same name.
    const other = await makeSite("other"); await visit(other, "bo", "2026-12-01T10:00Z", "/", signs("b"));
    const { buyers } = await boughtIn(site, december), taken = takenOf(buyers); expect(Object.fromEntries(buyers.map(({ who, visits }) => [who, visits]))).toEqual({ "a:a": 4, "a:b": 1, "a:c": 1 });
    expect(taken).toMatchObject({ known: 3, atOnce: 1, visits: 1, days: 7 }); expect(taken.byVisits.filter(({ customers }) => customers)).toEqual([{ label: "1 visit", customers: 2 }, { label: "4 visits", customers: 1 }]);
    // As many as the page of the account says.
    expect((await reports.find(({ name }) => name === "get_account")!.run(site, { account_id: "a" }) as any).toPayment).toEqual({ days: 7, visits: 4 });
  });
});

describe("what they did before", () => {
  /** `others` accounts that never pay beside 20 that do on their second or third day, no two after the same time. Everybody opens the app, and `invites` says who invites somebody. */
  const company = async (others: number, invites: (pays: boolean, i: number) => boolean) => {
    const site = await makeSite();
    for (let i = 0; i < 20 + others; i++) {
      const id = `c${i}`, buys = i < 20, day = `2026-12-0${1 + (i % 7)}`, then = (hours: number) => new Date(at(`${day}T08:00Z`).getTime() + hours * 3_600_000).toISOString();
      await insert("accounts", { site_id: site.id, id, created_at: at(then(0)), first_seen_at: at(then(0)) });
      await recordServerEvents(site, [{ event: "opened", accountId: id, timestamp: then(1) }, ...(invites(buys, i) ? [{ event: "invited", accountId: id, timestamp: then(2) }, { event: "invited", accountId: id, timestamp: then(3) }] : [])] as any);
      // What happens after the payment is no news about the time before.
      if (buys) { await pays(site, id, then(30 + i), 10); await insert("events", { site_id: site.id, ts: at(then(60)), name: "thanked", source: "server", account_id: id }); }
    }
    return site;
  };
  it("finds what goes together with paying, and only what came before", async () => {
    const site = await company(40, (buys, i) => buys ? i % 10 !== 0 : i % 10 === 0), { buyers } = await boughtIn(site, december), { rows, compared } = await doneBefore(site, december, buyers);
    expect(rows.map(({ label }) => label)).toEqual(["Opened", "Invited"]); expect(compared).toMatchObject({ paid: 14, others: 40, thin: false });
    expect(rows[1]).toMatchObject({ customers: 18, share: .9, times: 2, revenue: 180, beside: { paid: 13 / 14, others: .1, says: 1 } });
    // Everybody did the first one, so there is nobody without it to compare with.
    expect(rows[0].beside).toBeNull();
  });
  it("compares what was read just before the signup as well", async () => {
    const site = await company(40, () => true);
    // Whoever pays looked at the prices in the visit in which they signed up, and so did a few of the others.
    for (let i = 0; i < 60; i++) if (i < 20 ? i % 10 !== 0 : i % 10 === 0) { const day = `2026-12-0${1 + (i % 7)}`; await insert("sessions", { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, site_id: site.id, visitor_id: `v${i}`, account_id: `c${i}`, started_at: at(`${day}T07:50Z`), last_at: at(`${day}T08:00Z`), channel: "Direct" }); await insert("events", { site_id: site.id, ts: at(`${day}T07:50Z`), name: "$pageview", path: "/pricing", source: "browser", account_id: `c${i}`, visitor_id: `v${i}` }); }
    const { rows } = await doneBefore(site, december, (await boughtIn(site, december)).buyers); expect(rows.find(({ label }) => label === "Viewed /pricing")).toMatchObject({ customers: 18, beside: { others: .1, says: 1 } });
  });
  it("says that something makes no difference, and that there are too few", async () => {
    const same = await company(40, (_, i) => i % 2 === 0); expect((await doneBefore(same, december, (await boughtIn(same, december)).buyers)).rows[1].beside?.says).toBe(0);
    await reset();
    const few = await company(6, () => true), found = await doneBefore(few, december, (await boughtIn(few, december)).buyers); expect(found.compared).toMatchObject({ others: 6, thin: true }); expect(found.rows.every(({ beside }) => beside === null)).toBe(true);
    expect((await doneBefore(few, december, [], null)).compared).toBeNull();
  });
});

describe("get_buyers", () => {
  const ask = (site: Site, args: object = {}): Promise<any> => reports.find(({ name }) => name === "get_buyers")!.run(site, { from: "2026-12-01", to: "2026-12-19", ...args });
  it("answers in parts, says what is missing and refuses what it does not know", async () => {
    const site = await makeSite(); await visit(site, "ann", "2026-12-04T10:00Z", "/", { aid: "a", uid: "ann" }); await pays(site, "a", "2026-12-04T11:00Z", 100);
    const whole = await ask(site); expect(whole).toMatchObject({ visitors: 1, customers: 1, revenue: 100, enough: false, needs: { visitors: 200, payments: 5 }, time: { firstVisitKnown: 1, paidOnFirstVisit: 1 } }); expect(whole.likely.accounts).toEqual([]);
    expect(Object.keys(await ask(site, { parts: ["when"] }))).not.toContain("where"); expect((await ask(site, { by: "country", parts: ["where"] })).where.by).toBe("country");
    // Over HTTP every setting is one text.
    const http = async (query: string) => { const answer = await answerTo(reports.find(({ name }) => name === "get_buyers")!, site, new URLSearchParams(`from=2026-12-01&to=2026-12-19&${query}`), new AbortController().signal, ["read", "money"]); return [answer.status, Object.keys(await answer.json() as object).filter(key => ["where", "before", "when", "time", "back", "likely", "error"].includes(key))]; };
    expect(await http("parts=where,time")).toEqual([200, ["where", "time"]]); expect(await http(`parts=${encodeURIComponent('["when"]')}`)).toEqual([200, ["when"]]); expect((await http(""))[1]).toHaveLength(6); for (const empty of ["parts=", "by="]) expect(await http(empty), empty).toEqual([400, ["error"]]); expect(await http("parts=where,why")).toEqual([400, ["error"]]);
    await expect(ask(site, { by: "city" })).rejects.toThrow("by must be one of"); await expect(ask(site, { parts: ["why"] })).rejects.toThrow("and not why");
    // An account does not keep every page of its visits, so nobody is compared or listed by one.
    const paged = await ask(site, { filters: { page: "/" } }); expect(paged.customers).toBe(1); expect(paged.before.compared).toBeNull(); expect(paged.likely.why).toMatch(/An account keeps/);
  });
});

describe("the way to something", () => {
  it("shows what came before the first time, with the end on the right", async () => {
    const site = await makeSite(), by = (who: string, ...paths: string[]) => paths.reduce((done, path, i) => done.then(async () => { await visit(site, who, `2026-12-04T10:0${i}Z`, path); }), Promise.resolve());
    await by("ann", "/", "/blog", "/pricing", "/about", "/pricing"); await by("bo", "/blog", "/pricing"); await by("cy", "/pricing"); await by("dee", "/", "/blog");
    const { total, paths, nodes, links } = await journeys(site, december, { unit: "session", show: "pages", end: "/pricing", depth: 3 }), named = (id: string) => nodes.find(node => node.id === id)!;
    expect(total).toBe(3); expect(paths.map(({ steps, count }) => [steps.join(" > "), count]).sort()).toEqual([["/ > /blog > /pricing", 1], ["/blog > /pricing", 1], ["/pricing", 1]]);
    expect(nodes.map(({ label, column }) => `${column} ${label}`).sort()).toEqual(["0 /", "0 Began", "1 /blog", "1 Began", "2 /pricing"]);
    for (const { source, target } of links) expect(named(target).column).toBe(named(source).column + 1);
  });
  it("offers an end with as many accounts as it then shows, also those that only paid", async () => {
    const site = await makeSite();
    // Bo has not been seen since autumn, and still pays by the month.
    for (const [id, seen] of [["ann", "2026-12-05T10:00Z"], ["bo", "2026-10-01T10:00Z"]]) { await insert("accounts", { site_id: site.id, id, created_at: at("2026-09-01T10:00Z"), first_seen_at: at("2026-09-01T10:00Z"), last_seen_at: at(seen) }); await insert("events", { site_id: site.id, ts: at("2026-12-05T10:00Z"), name: "invoice_paid", source: "stripe", account_id: id, revenue: 5, currency: site.currency }); }
    const { total, starts } = await journeys(site, december, { unit: "account", show: "both", end: "invoice_paid", depth: 3 }); expect(total).toBe(2); expect(starts).toMatchObject([{ value: "invoice_paid", label: "Invoice paid", count: 2 }]);
  });
  it("shows pages and events when the end is an event, and says why no visit holds it", async () => {
    const site = await makeSite(); await visit(site, "ann", "2026-12-04T10:00Z", "/", { aid: "a", uid: "ann" }); await visit(site, "ann", "2026-12-04T10:01Z", "/pricing", { aid: "a", uid: "ann" }); await pays(site, "a", "2026-12-04T11:00Z", 100);
    const ask = (args: object): Promise<any> => reports.find(({ name }) => name === "get_journeys")!.run(site, { from: "2026-12-01", to: "2026-12-19", end: "invoice_paid", ...args });
    expect((await ask({ unit: "account" })).paths).toEqual([{ steps: ["/", "/pricing", "Invoice paid"], count: 1 }]);
    const none = await ask({}); expect(none.total).toBe(0); expect(none.why).toBe("Invoice paid comes from your payment provider, so it belongs to no visit. Ask with unit account."); await expect(ask({ start: "/" })).rejects.toThrow("not both");
  });
});

describe("how likely a visitor without an account is to pay", () => {
  const learned: VisitsLearned = { day: "2026-12-20", visits: 2_000, won: 20, customers: 18, rows: [["Email", 1, 100, 1], ["Email", 4, 100, 9], ["Direct", 1, 1_500, 4], ["Direct", 4, 260, 4], ["Podcast", 1, 40, 2]] };
  it("goes by visits like this one, and says nothing where too little is known", () => {
    expect(chanceOf(learned, { channel: "Email", pages: 5 }, 100)).toEqual({ score: null, name: "Much likelier than usual", signs: ["Of 1,000 visits with the channel Email and 4 pages or more, 90 led to a customer within 30 days. Of all visits 10."], couldBring: 9 });
    expect(chanceOf(learned, { channel: "Direct", pages: 1 }, 100)).toBeNull();
    // Forty visits are too few to go by, and one page says nothing.
    expect(chanceOf(learned, { channel: "Podcast", pages: 1 }, 100)).toBeNull();
    expect(chanceOf(learned, { channel: "Podcast", pages: 9 }, null)).toMatchObject({ signs: [expect.stringContaining("Of 1,000 visits with 4 pages or more, 36")], couldBring: null });
    expect(chanceOf({ ...learned, customers: 9 }, { channel: "Email", pages: 5 }, 100)).toBeNull(); expect(chanceOf({ ...learned, visits: 999 }, { channel: "Email", pages: 5 }, 100)).toBeNull(); expect(chanceOf(null, { channel: "Email", pages: 5 }, 100)).toBeNull();
  });
  it("learns only from visits before the account, and long enough ago", async () => {
    const site = await makeSite(), signs = { aid: "a", uid: "ann" };
    await visit(site, "ann", "2026-11-01T10:00Z", "/"); await visit(site, "ann", "2026-11-02T10:00Z", "/signup", signs); await pays(site, "a", "2026-11-05T10:00Z", 50); await visit(site, "ann", "2026-11-10T10:00Z", "/", signs);
    await visit(site, "bo", "2026-11-03T10:00Z"); await visit(site, "cy", "2026-12-10T10:00Z");
    await sql("update frondsight.accounts set created_at = '2026-11-02T10:00Z', first_seen_at = '2026-11-02T10:00Z'");
    expect(await learnVisits(site, "2026-12-20", NOW)).toMatchObject({ visits: 3, won: 2, customers: 1 });
  });
  it("adds up what people could bring once for each account", () => {
    const one = (id: string, account: string | null, couldBring: number | null = null) => ({ id, account: account === null ? null : { id: account }, chance: { couldBring } });
    // Two of one account, a visit with the id of an account, and two of whom nobody can say anything.
    expect(together([one("1", "acme", 120), one("2", "acme", 120), one("3", "bolt", 40), one("4", null, 5), one("5", null, 5), one("acme", null, 1), one("6", null), { id: "7", account: { id: "paid" } }])).toEqual({ people: 6, worth: 170 });
    expect(together([])).toEqual({ people: 0, worth: 0 });
  });
  it("is told to nobody who may not see accounts and money, and nowhere it is switched off", async () => {
    const site = await makeSite("s1", { score: true }), people = [{ id: "v", channel: "Email", pages: 5, account: null }];
    await sql("insert into frondsight.chores (id, site_id, next_at, state) values ('scores', $1, now(), $2)", [site.id, JSON.stringify({ day: learned.day, visits: learned })]);
    expect([...(await chancesOf(site, { accounts: true, money: true }, people)).keys()]).toEqual(["v"]);
    for (const viewer of [{ accounts: false, money: true }, { accounts: true, money: false }]) expect((await chancesOf(site, viewer, people)).size).toBe(0);
    expect((await chancesOf({ ...site, score: false } as Site, { accounts: true, money: true }, people)).size).toBe(0);
  });
});
