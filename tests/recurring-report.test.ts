import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { weeklyMessage } from "../lib/alerts/weekly.ts";
import { tx } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription, type Subscription } from "../lib/ingest/subscriptions.ts";
import { accountPath, moneyReport, sourceReport, UNKNOWN } from "../lib/query/attribution.ts";
import { resolveRange } from "../lib/query/range.ts";
import { accountSubscriptions, recurringReport, recurringTotals, subscriptionKeys } from "../lib/query/recurring.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);
const DAY = 86_400_000, NOW = Date.now(), ago = (days: number) => new Date(NOW - days * DAY);

/** One subscription, told as somebody who looks at it again and again would see it. */
async function runs(siteId: string, id: string, accountId: string | null, ...seen: [daysAgo: number, change: Partial<Subscription>][]) {
  let sub: Subscription = { id, source: "server", accountId, plan: "Starter", status: "active", currency: "SEK", monthly: 100, startedAt: ago(seen[0][0]), props: { interval: "month" }, byDates: true };
  for (const [days, change] of seen) { sub = { ...sub, ...change }; await tx(db => saveSubscription(db, siteId, sub, ago(days), ago(days))); }
}

async function story(extra: Record<string, unknown> = {}) {
  const site = await makeSite("s1", extra);
  const visit = (vid: string, accountId: string, days: number, more = {}) => recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid: vid.repeat(18), aid: accountId, uid: `u-${accountId}`, ...more }, from(), ago(days));
  await visit("a", "google", 100, { r: "https://www.google.com" });
  await visit("b", "letter", 40, { us: "newsletter", um: "email" });
  await visit("c", "gone", 100, { r: "https://www.google.com" });
  await visit("d", "fresh", 12, { us: "linkedin", um: "cpc" });
  for (const accountId of ["google", "letter", "gone", "fresh", "own"]) await recordIdentify(site, { accountId, accountProps: { seller: accountId === "letter" ? "partner" : "us" } });
  // Paid by invoice before the subscription began: that is when this account became a customer.
  await recordServerEvents(site, [{ event: "paid", accountId: "letter", revenue: 100, timestamp: ago(25).toISOString() }], new Date(NOW));
  await sql("update frondsight.accounts set excluded = true where id = 'own'");
  await runs("s1", "one", "google", [90, {}], [10, { plan: "Pro", monthly: 300 }]);
  await runs("s1", "two", "letter", [20, { props: { interval: "year", seats: 4 } }]);
  await runs("s1", "three", "gone", [80, {}], [5, { status: "ended", endedAt: ago(5) }]);
  await runs("s1", "four", "fresh", [10, { status: "trial", trialEndsAt: ago(-4), monthly: 250, plan: "Pro" }]);
  await runs("s1", "oops", "fresh", [9, {}], [8, { status: "ended", endedAt: ago(8) }]);
  await runs("s1", "stray", null, [50, { customerId: "cus_1", monthly: 70 }], [3, { endsAt: ago(-20), canceledAt: ago(3) }]);
  await runs("s1", "euro", "google", [50, { currency: "EUR", monthly: 9 }]);
  await runs("s1", "gift", "letter", [15, { monthly: 0, plan: "Gift" }]);
  await runs("s1", "ours", "own", [50, { monthly: 5000 }]);
  return { site: (await siteById("s1", true))!, range: resolveRange({ range: "30d" }, "Europe/Stockholm") };
}

describe("recurring revenue", () => {
  it("adds up what there was, what came and what went", async () => {
    const { site, range } = await story(), report = await recurringReport(site, range), { totals } = report;
    expect(totals).toMatchObject({ opening: 270, openingPayers: 3, closing: 470, payers: 3, moves: { new: { payers: 2, monthly: 200 }, returned: { payers: 0 }, upgraded: { payers: 1, monthly: 200 }, downgraded: { payers: 0 }, lost: { payers: 2, monthly: -200 } } });
    expect(Object.values(totals.moves).reduce((sum, move) => sum + move.monthly, totals.opening)).toBe(totals.closing);
    expect(report.points).toHaveLength(30);
    expect(report.points.at(-1)).toMatchObject({ monthly: 470, payers: 3 });
    expect(await recurringTotals(site, range)).toEqual({ totals, previous: report.previous });
  });

  it("names every change, newest first, with who and which plan", async () => {
    const { site, range } = await story(), { changes, changed } = await recurringReport(site, range);
    expect(changes.map(({ kind, accountId, before, after, from, to }) => [kind, accountId, before, after, from, to])).toEqual([
      ["lost", "gone", 100, 0, "Starter", null], ["lost", "fresh", 100, 0, "Starter", null], ["new", "fresh", 0, 100, null, "Starter"], ["upgraded", "google", 100, 300, "Starter", "Pro"], ["new", "letter", 0, 100, null, "Starter"]]);
    expect([changed, changes[0].props]).toEqual([5, { seller: "us" }]);
  });

  it("leaves out mistakes when the site says after how many days they are none any more", async () => {
    const { site, range } = await story({ short_days: 7 }), report = await recurringReport(site, range);
    expect(report.totals.moves).toMatchObject({ new: { payers: 1 }, lost: { payers: 1, monthly: -100 } });
    expect(report.left).toMatchObject({ short: 1, soon: null });
    // Without a payment of its own, that account has not become a customer either.
    expect((await moneyReport(site, range)).totals.customers).toBe(1);
  });

  it("says what it does not count", async () => {
    const { site, range } = await story();
    expect((await recurringReport(site, range)).left).toEqual({ short: 0, soon: null, unlinked: { payers: 1, monthly: 70 }, free: 1, currencies: [{ currency: "EUR", subscriptions: 1, monthly: 9 }] });
    for (let i = 0; i < 3; i++) await runs("s1", `test${i}`, `t${i}`, [200, {}], [199, { status: "ended", endedAt: ago(199) }]);
    expect((await recurringReport(site, range)).left.soon).toEqual({ short: 4, ended: 5 });
  });

  it("splits by plan, by any detail and by a property of the account", async () => {
    const { site, range } = await story(), rows = async (by: any) => Object.fromEntries((await recurringReport(site, range, { by })).rows.map(({ value, figures }) => [value, [figures.closing, figures.payers, figures.moves.new.payers, figures.moves.lost.payers]]));
    expect(await rows("plan")).toEqual({ Pro: [300, 1, 0, 0], Starter: [170, 2, 2, 2] });
    expect(await rows("sub:interval")).toEqual({ month: [370, 2, 1, 2], year: [100, 1, 1, 0] });
    expect(await rows("prop:seller")).toEqual({ us: [300, 1, 1, 2], partner: [100, 1, 1, 0], [UNKNOWN]: [70, 1, 0, 0] });
    expect(await subscriptionKeys("s1")).toEqual(["interval", "seats"]);
  });

  it("credits the visits that won a customer, under every model", async () => {
    const { site, range } = await story(), by = async (model: any) => (await recurringReport(site, range, { by: "channel", model })).rows;
    const first = await by("first"), closing = Object.fromEntries(first.map(row => [row.value, row.figures.closing]));
    expect(closing).toEqual({ "Organic search": 300, Email: 100, [UNKNOWN]: 70, "Paid social": 0 });
    expect(first.find(row => row.value === "Organic search")!.figures.moves.upgraded.monthly).toBe(200);
    for (const model of ["first", "last", "linear", "decay"]) expect((await by(model)).reduce((sum, row) => sum + row.figures.closing, 0)).toBeCloseTo(470, 6);
  });

  it("looks ahead: trials that end, subscriptions that end and late payments", async () => {
    const { site, range } = await story();
    await runs("s1", "slow", "late", [70, { monthly: 40 }], [1, { status: "late" }]);
    // Its last day has passed, and nobody has said what came of it.
    await runs("s1", "forgotten", "t9", [40, { status: "trial", trialEndsAt: ago(26) }]);
    let { coming, trials } = await recurringReport(site, range);
    expect(trials).toEqual({ over: 1, paid: 0 });
    expect([coming.trial, coming.ends, coming.late]).toEqual([{ subscriptions: 1, monthly: 250 }, { subscriptions: 1, monthly: 70 }, { subscriptions: 1, monthly: 40 }]);
    expect(coming.first.map(item => [item.what, item.accountId, item.customer])).toEqual([["late", "late", null], ["trial", "fresh", null], ["ends", null, "cus_1"]]);
    // The first payment after a trial can be late as well. Nothing of it counts yet, so nothing of it can be lost.
    for (const [id, days, more] of [["empty", 5, {}], ["empty too", 4, { endsAt: ago(-3), canceledAt: ago(1) }]] as const) await runs("s1", id, id, [20, { status: "trial", trialEndsAt: ago(days), source: "stripe", customerId: id, monthly: 30 }], [days, { status: "active" }], [days - .1, { status: "late", ...more }]);
    ({ coming } = await recurringReport(site, range));
    expect([coming.trial, coming.ends, coming.late]).toEqual([{ subscriptions: 1, monthly: 250 }, { subscriptions: 2, monthly: 70 }, { subscriptions: 2, monthly: 40 }]); expect(coming.first.map(item => [item.what, item.accountId, item.monthly])).toEqual([["late", "late", 40], ["late", "empty", 30], ["ends", "empty too", 30], ["trial", "fresh", 250], ["ends", null, 70]]);
  });

  it("counts the trials that were over in the period, and those that went on to pay", async () => {
    const { site, range } = await story();
    await runs("s1", "won", "t1", [30, { status: "trial", trialEndsAt: ago(16) }], [15, { status: "active" }]);
    await runs("s1", "no", "t2", [30, { status: "trial", trialEndsAt: ago(16) }], [18, { status: "ended", endedAt: ago(18) }]);
    await runs("s1", "early", "t3", [120, { status: "trial", trialEndsAt: ago(106) }], [106, { status: "active" }]);
    expect((await recurringReport(site, range)).trials).toEqual({ over: 2, paid: 1 });
    // One that ended a moment ago can still pay, and a day later it did not. Free time for somebody who paid before is no trial.
    await runs("s1", "soon", "t4", [14.5, { status: "trial", trialEndsAt: ago(.5), source: "stripe", customerId: "cus_4" }], [.4, { status: "active" }]);
    await runs("s1", "given", "t5", [25, { source: "stripe", customerId: "cus_5" }], [15, { status: "trial", trialEndsAt: ago(3) }]);
    expect((await recurringReport(site, range)).trials).toEqual({ over: 2, paid: 1 });
    await sql("update frondsight.subscriptions set trial_ends_at = $1 where id = 'soon'", [ago(1.5)]); expect((await recurringReport(site, range)).trials).toEqual({ over: 3, paid: 1 });
  });

  it("has an answer for a site without a single subscription", async () => {
    const site = await makeSite(), report = await recurringReport(site, resolveRange({ range: "7d" }, "Europe/Stockholm"));
    expect(report).toMatchObject({ rows: [], changes: [], totals: { opening: 0, closing: 0 }, trials: { over: 0, paid: 0 } });
  });
});

describe("where it is told", () => {
  it("answers an assistant with the figures of the page, in words that say what they are", async () => {
    const { site } = await story(), ask = (args: object) => reportByName("get_recurring")!.run(site, args) as Promise<any>, answer = await ask({ range: "30d", limit: 2 });
    expect(answer.totals).toMatchObject({ monthly: 470, monthlyAtStart: 270, paying: 3, payingAtStart: 3, aYear: 5640, new: { payers: 2, monthly: 200 }, lost: { payers: 2, monthly: -200 } });
    expect(answer.totals.perCustomer).toBeUndefined();
    expect([answer.changes, answer.latestChanges.length, answer.subscriptionDetails, answer.coming.trialsThatEnd]).toEqual([5, 2, ["interval", "seats"], { subscriptions: 1, monthly: 250 }]);
    expect(answer).toMatchObject({ currency: "SEK", by: "plan", notTiedToAnAccount: { payers: 1, monthly: 70 }, notCounted: { free: 1, otherCurrencies: [{ currency: "EUR" }] } });
    // Whatever is known about an account is not repeated for every change, because an assistant asks for that itself.
    expect(JSON.stringify(answer)).not.toContain('"props"');
    expect((await ask({ by: "prop:seller", range: "30d" })).rows.map((row: any) => row.value)).toEqual(["us", "partner", UNKNOWN]);
    await expect(ask({ by: "name; drop table" })).rejects.toThrow(/by must be/);
  });

  it("says in the weekly message what became of it, and nothing on a site without subscriptions", async () => {
    const { site } = await story(), now = new Date(), said = async (id: string) => (await weeklyMessage((await siteById(id, true))!, now)).lines.map(line => line.text).filter(text => /recurring/.test(text));
    expect(await said("s1")).toEqual([expect.stringMatching(/^SEK.\d+ in recurring revenue a month, /)]);
    await makeSite("s2");
    expect(await said("s2")).toEqual([]);
    expect(site.id).toBe("s1");
  });
});

describe("who became a customer", () => {
  it("counts a subscription that costs something like a first payment", async () => {
    const { site, range } = await story(), sources = await sourceReport(site, range), row = (value: string) => sources.rows.find(row => row.value === value)!;
    expect(sources.totals).toMatchObject({ customers: 2, recurring: 100, revenue: 100 });
    expect(row("Email")).toMatchObject({ customers: 1, recurring: 100, revenue: 100 });
    expect(row("Paid social")).toMatchObject({ customers: 1, recurring: 0, revenue: 0 });
    const money = await moneyReport(site, range);
    expect(money.totals).toMatchObject({ customers: 2, payers: 1, revenue: 100 });
    expect(money.rows.map(row => [row.value, row.customers])).toEqual([["Email", 1], ["Paid social", 1]]);
  });
  it("ends the way of an account at whichever came first", async () => {
    const { site } = await story();
    expect((await accountPath(site, "letter")).firstPaid?.getTime()).toBe(ago(25).getTime());
    expect((await accountPath(site, "google")).firstPaid?.getTime()).toBe(ago(90).getTime());
    expect((await accountPath(site, "fresh")).firstPaid?.getTime()).toBe(ago(9).getTime());
  });
  it("lists the subscriptions of an account, the running ones first", async () => {
    await story();
    expect((await accountSubscriptions("s1", "fresh")).map(sub => [sub.id, sub.status])).toEqual([["four", "trial"], ["oops", "ended"]]);
  });
});
