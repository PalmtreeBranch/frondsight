import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { touchAccount } from "../lib/ingest/identity.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription, settlePlanned } from "../lib/ingest/subscriptions.ts";
import { save, settlePage, type Keeping } from "../lib/payments/keep.ts";
import type { Bill, Dispute, Other, Payment, Refund, Subscribed, Told } from "../lib/payments/types.ts";
import { storing } from "../lib/usage/meter.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/* What is written down of the payments of Polar, Paddle and the others: which one is new, what goes back, and what a subscription was worth. Every test runs as on a service, where each row has to be counted. */

const NOW = new Date("2026-12-22T12:00:00Z"), DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
let site: Site, workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); off = hostedOn();
  workspace = await workspaceIn("active", { created_at: ago(800), trial_ends_at: ago(780) }); site = await makeSite("s1", { currency: "USD", workspace_id: workspace });
});
/** Whatever a test did, the meter says what is there. */
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); off(); } });
afterAll(stop);

const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null };
const told = (more: Partial<Told>): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], ...more });
const paid = (id: string, days: number, more: Partial<Payment> = {}): Payment => ({ ...nobody, customer: "c1", id, at: ago(days), amount: 49, currency: "USD", reason: null, subscription: null, products: [], checkout: null, test: false, ...more });
const plan = (id: string, days: number, more: Partial<Subscribed> = {}): Subscribed => ({ ...nobody, customer: "c1", id, at: ago(days), status: "active", products: [{ id: "p1", name: "Pro" }], currency: "USD", monthly: 49, interval: "month", quantity: 1, startedAt: ago(days), trialEndsAt: null, canceledAt: null, endsAt: null, endedAt: null, pausedAt: null, why: null, lasting: [], before: null, test: false, ...more });
const back = (id: string, payment: string, days: number, amount: number, more: Partial<Refund> = {}): Refund => ({ id, at: ago(days), amount, currency: "USD", payment, customer: "c1", state: "done", test: false, ...more });
const bank = (id: string, payment: string, days: number, amount: number, state: Dispute["state"] = "lost"): Dispute => ({ id, at: ago(days), amount, currency: "USD", payment, customer: "c1", state, test: false });
const bill = (subscription: string, days: number, monthly: number | null, name: string | null = "Pro"): Bill => ({ subscription, at: ago(days), monthly, plan: name, currency: "USD" });

/** A page that was read with the key, and a message that came by itself. */
const read = (more: Partial<Told>, options: Keeping = {}, provider: Other = "polar") => save(site, provider, told(more), { sure: true, ...options });
const hear = (more: Partial<Told>, options: Keeping = {}, provider: Other = "polar") => save(site, provider, told(more), { whole: false, ...options });
const rows = async () => (await sql<{ key: string; name: string; source: string; revenue: number; account_id: string | null; props: any }>("select dedupe_key as key, name, source, revenue, account_id, props from frondsight.events where revenue is not null order by ts, dedupe_key")).map(({ key, props, ...row }) => ({ ...row, props, id: key.replace(/^(po|s:wc|creem|pa|dodo|sh):/, "") }));
/** Each payment with what it was: "o1 49 new". */
const words = async () => (await rows()).map(row => [row.id, row.revenue, ...(row.props.reason ? [row.props.reason] : []), ...(row.props.dispute ? ["bank"] : [])].join(" "));
const worth = async () => (await sql("select monthly, plan, how, at from frondsight.subscription_changes order by at")).map(row => `${Math.round((NOW.getTime() - row.at.getTime()) / DAY)} ${row.monthly} ${row.plan} ${row.how}`);

describe("the first payment of a subscription", () => {
  const trial = (days: number, more: Partial<Subscribed> = {}) => plan("sub", days, { at: ago(0), trialEndsAt: ago(days - 14), ...more });
  it("is new after a trial and after a free month, whatever the provider calls it", async () => {
    await read({ subscriptions: [trial(100)], payments: [paid("o1", 86, { subscription: "sub", reason: "renewal" }), paid("o2", 56, { subscription: "sub", reason: "renewal" }), paid("o3", 40, { subscription: "sub", reason: "change", amount: 20 }), paid("o4", 26, { subscription: "sub", reason: "renewal", amount: 99 })] });
    expect(await words()).toEqual(["o1 49 new", "o2 49 renewal", "o3 20 change", "o4 99 renewal"]); expect((await rows()).map(row => row.name)).toEqual(Array(4).fill("invoice_paid"));
    expect((await rows())[1].props).toEqual({ customer: "polar:c1", payment: "po:o2", subscription: "po:sub", reason: "renewal" });
    // Before the change it was another plan, and nobody says which.
    expect((await rows()).map(row => row.props.plan)).toEqual([undefined, undefined, "Pro", "Pro"]);
    expect((await sql("select props from frondsight.events where name = 'subscription_started'"))[0].props).toMatchObject({ trial: true, monthly: 49 });
  });
  it("wins a customer after a trial, whichever of the two messages comes first, and nobody is won without it", async () => {
    const won = async () => (await sql("select account_id, ts, props from frondsight.events where name = 'subscription_started' order by ts, props ->> 'customer'")).map(row => [row.props.customer, row.ts, row.props.trial]), over = (id: string, customer: string, more: Partial<Subscribed> = {}) => ({ ...trial(14.02, { customer, ...more }), id }), end = ago(.02);
    await hear({ subscriptions: [over("a", "c1"), over("b", "c2"), over("c", "c3", { status: "late" })] }); expect(await won()).toEqual([]);
    await hear({ payments: [paid("o1", .01, { subscription: "a", reason: "renewal" })] }); expect(await won()).toEqual([["polar:c1", end, true]]);
    // Whatever else the same customer pays for says nothing about it.
    await hear({ payments: [paid("t1", .01, { customer: "c2" }), paid("t2", .01, { customer: "c2", subscription: "other", reason: "renewal" })] }); await hear({ subscriptions: [over("b", "c2", { quantity: 2 })] }); expect(await won()).toHaveLength(1);
    await hear({ subscriptions: [over("d", "c4", { status: "trial" })] }); await hear({ payments: [paid("o4", .01, { customer: "c4", subscription: "d", reason: "renewal" })] }); expect(await won()).toHaveLength(1);
    await hear({ subscriptions: [over("d", "c4")] }); expect(await won()).toEqual([["polar:c1", end, true], ["polar:c4", end, true]]);
    // By the days that a provider names, the trial can end some hours after it asked for the money.
    await hear({ payments: [paid("o5", .1, { customer: "c5", subscription: "e", reason: "renewal" })] }); await hear({ subscriptions: [over("e", "c5")] }); expect((await won()).at(-1)).toEqual(["polar:c5", end, true]);
    // The card has money again, and which payment that was, nobody told.
    vi.setSystemTime(new Date(NOW.getTime() + 3 * DAY)); await hear({ subscriptions: [over("c", "c3", { at: new Date(NOW.getTime() + 3 * DAY) })] });
    expect((await won()).at(-1)).toEqual(["polar:c3", new Date(NOW.getTime() + 3 * DAY), true]);
    // A day later the word of the provider is enough. A tidy night writes that down.
    await storing(site, db => settlePlanned(db, "s1", new Date())); expect((await won()).map(([customer]) => customer)).toEqual(["polar:c1", "polar:c4", "polar:c5", "polar:c2", "polar:c3"]);
  });
  it("is not what a trial of one day costs when it begins", async () => {
    const day = { subscriptions: [plan("sub", 1.02, { at: ago(0), trialEndsAt: ago(.02) })] }, started = () => sql("select ts from frondsight.events where name = 'subscription_started'");
    await read({ ...day, payments: [paid("fee", 1.02, { subscription: "sub", reason: "new", amount: 1 })] }); await read(day); expect(await started()).toEqual([]);
    await read({ payments: [paid("o1", .01, { subscription: "sub", reason: "renewal" })] }); expect(await started()).toEqual([{ ts: ago(.02) }]);
  });
  it("can be for a part of a month, and is told once however often its bill is read", async () => {
    const left = plan("sub", 40, { at: ago(20), status: "ended", trialEndsAt: ago(26), canceledAt: ago(20), endedAt: ago(20) }), page = { subscriptions: [left], payments: [paid("o1", 26, { subscription: "sub", reason: "change", amount: 12 })], bills: [bill("sub", 40, 0), bill("sub", 26, null)] };
    const told = () => sql("select id, name, ts from frondsight.events where name like 'subscription%' and name <> 'subscription_canceled' order by ts");
    await read(page); const first = await told(); expect(first).toMatchObject([{ name: "subscription_started", ts: ago(26) }, { name: "subscription_ended", ts: ago(20) }]);
    await read(page); expect(await told()).toEqual(first);
  });
  it("is found out at the end, when the newest page comes first", async () => {
    await read({ subscriptions: [trial(100)] }, { past: true });
    for (const [id, days] of [["o3", 26], ["o2", 56], ["o1", 86]] as const) await read({ payments: [paid(id, days, { subscription: "sub", reason: "renewal" })] }, { past: true });
    expect(await words()).toEqual(["o1 49 new", "o2 49 renewal", "o3 49 renewal"]);
  });
  it("is new by a message when it falls in the first period, and nobody guesses about a later one", async () => {
    await hear({ subscriptions: [trial(20)], payments: [paid("o1", 6, { subscription: "sub", reason: "renewal" })] });
    await hear({ subscriptions: [plan("old", 300, { customer: "c2" })], payments: [paid("x9", 5, { customer: "c2", subscription: "old", reason: "renewal" })] });
    expect(await words()).toEqual(["o1 49 new", "x9 49 renewal"]);
    // The key is connected after that, and brings what was before.
    await read({ payments: [paid("x1", 300, { customer: "c2", subscription: "old", reason: "new" }), paid("x9", 5, { customer: "c2", subscription: "old", reason: "renewal" })] }); expect(await words()).toEqual(["x1 49 new", "o1 49 new", "x9 49 renewal"]);
  });
  it("is a renewal by a message when the first period is over, because nobody told of the one before", async () => {
    await hear({ subscriptions: [plan("sub", 40)], payments: [paid("o2", 8, { subscription: "sub", reason: "renewal" })] }); expect(await words()).toEqual(["o2 49 renewal"]);
    await hear({ payments: [paid("o1", 40, { subscription: "sub", reason: "renewal" })] }); expect(await words()).toEqual(["o1 49 new", "o2 49 renewal"]);
  });
  it("is a renewal when the subscription moved here from another provider", async () => {
    await read({ subscriptions: [plan("sub", 60, { startedAt: ago(400), before: { id: "old_1", at: ago(60) } })], payments: [paid("o1", 60, { subscription: "sub", reason: "new" }), paid("o2", 30, { subscription: "sub", reason: "renewal" })] });
    expect(await words()).toEqual(["o1 49 renewal", "o2 49 renewal"]);
    // Here it begins on the day it moved. What it was worth before that, whoever had it then can tell.
    expect(await sql("select started_at from frondsight.subscriptions")).toEqual([{ started_at: ago(60) }]);
  });
  it("is worked out from the periods where the provider says nothing", async () => {
    const period = (from: number, to: number) => ({ from: ago(from), to: ago(to) });
    await read({ subscriptions: [plan("sub", 90)], payments: [paid("t1", 90, { subscription: "sub", period: period(90, 60) }), paid("t2", 60, { subscription: "sub", period: period(60, 30) }), paid("t3", 45, { subscription: "sub", amount: 25, period: period(45, 30) }), paid("t4", 30, { subscription: "sub", amount: 99, period: period(30, 0) })] }, {}, "creem");
    expect(await words()).toEqual(["t1 49 new", "t2 49 renewal", "t3 25 change", "t4 99 renewal"]);
  });
  it("says what something bought once was, and calls it a checkout", async () => {
    await read({ payments: [paid("o1", 5, { products: [{ id: "p9", name: "Templates" }] })] }); expect((await rows())[0]).toMatchObject({ name: "checkout_paid", source: "polar", account_id: "polar:c1", props: { product: "Templates", customer: "polar:c1", payment: "po:o1" } });
  });
});

describe("what goes back", () => {
  it("takes over what its payment says, whichever comes first", async () => {
    await hear({ refunds: [back("r1", "o1", 9, 10)] }); expect(await words()).toEqual(["r1 -10"]);
    await hear({ subscriptions: [plan("sub", 10)], payments: [paid("o1", 10, { subscription: "sub", reason: "new", account: "acme" })] });
    expect(await words()).toEqual(["o1 49 new", "r1 -10 new"]); expect((await rows()).map(row => [row.account_id, row.props.subscription, row.props.plan])).toEqual([["acme", "po:sub", "Pro"], ["acme", "po:sub", "Pro"]]);
  });
  it("adds up over several refunds, and one that was called off leaves again", async () => {
    await read({ payments: [paid("o1", 10)], refunds: [back("r1", "o1", 9, 10), back("r2", "o1", 8, 5), back("r3", "o1", 8, 7, { state: "open" })] }); expect(await words()).toEqual(["o1 49", "r1 -10", "r2 -5"]);
    await hear({ refunds: [back("r2", "o1", 8, 5, { state: "off" }), back("r3", "o1", 7, 7)] }); expect(await words()).toEqual(["o1 49", "r1 -10", "r3 -7"]);
    // A payment names all of its refunds, so one that it no longer names was deleted.
    await read({ payments: [paid("o1", 10, { back: ["r1"] })] }, { asked: ago(-30) }); expect(await words()).toEqual(["o1 49", "r1 -10"]);
  });
  it("counts the difference where only the sum is known", async () => {
    await hear({ payments: [paid("o1", 10)] }); await hear({ refunds: [back("e1", "o1", 9, 10, { sum: true })] }); await hear({ refunds: [back("e2", "o1", 8, 25, { sum: true })] }); await hear({ refunds: [back("e1", "o1", 9, 10, { sum: true })] });
    expect(await words()).toEqual(["o1 49", "e1 -10", "e2 -15"]);
  });
  it("leaves out what went back from a payment that is not counted here", async () => {
    expect(await read({ refunds: [back("r1", "gone", 9, 10)], disputes: [bank("d1", "gone", 9, 10)] })).toMatchObject({ refunds: 0, lone: ["gone", "gone"] }); expect(await rows()).toEqual([]);
  });
  it("does not stay when a message told of it before its payment was looked at, and that one does not count", async () => {
    // The payments of a new connection are being read page by page, and a message comes in between. The list with what went back is read last.
    const only = { products: ["p1"], not: ["p2"], nameless: true }, pen = paid("pen", 20, { products: [{ id: "p2", name: "Pen" }] }), all = { refunds: [back("r1", "pen", 1, 10), back("r2", "o1", 1, 5)], disputes: [bank("d1", "pen", 1, 39)] };
    await read({ payments: [pen] }, { past: true, only }); await hear(all, { past: true, only }); expect(await words()).toEqual(["d1:dispute -39 bank", "r1 -10", "r2 -5"]);
    await read({ payments: [paid("o1", 10, { products: [{ id: "p1", name: "Pro" }] })] }, { past: true, only }); await read(all, { past: true, only }); expect(await words()).toEqual(["o1 49", "r2 -5"]);
  });
  it("waits for its payment when a page that was read brings other payments along with it", async () => {
    await hear({ refunds: [back("r1", "o1", 2, 10)], disputes: [bank("d1", "o1", 1, 39)] }, { past: true }); await read({ payments: [paid("o2", 9)], refunds: [back("r1", "o1", 2, 10)], disputes: [bank("d1", "o1", 1, 39)] }, { past: true }); expect(await words()).toEqual(["o2 49", "r1 -10", "d1:dispute -39 bank"]);
    await read({ payments: [paid("o1", 10)] }, { past: true }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -10", "d1:dispute -39 bank"]);
  });
  it("is what a bank took, once that is lost, and never more than what is left", async () => {
    await read({ payments: [paid("o1", 30), paid("o2", 29)], refunds: [back("r1", "o1", 28, 20)], disputes: [bank("d1", "o1", 20, 49, "open")] }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -20"]);
    await hear({ disputes: [bank("d1", "o1", 20, 49)] }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -20", "d1:dispute -29 bank"]);
    // One more refund that was on its way, and the bank took less than was thought.
    await hear({ refunds: [back("r2", "o1", 19, 9)] }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -20", "d1:dispute -20 bank", "r2 -9"]);
    await hear({ disputes: [bank("d1", "o1", 20, 49, "won")] }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -20", "r2 -9"]);
    // A second one is lost after the first was won, and somebody tells of the first once more.
    await hear({ disputes: [bank("d2", "o1", 5, 20)] }); await hear({ disputes: [bank("d1", "o1", 20, 49, "won")] }); expect(await words()).toEqual(["o1 49", "o2 49", "r1 -20", "r2 -9", "d2:dispute -20 bank"]);
  });
  it("goes when its payment does not name it any more, and stays when it came in while that was asked", async () => {
    await hear({ payments: [paid("o1", 9)], refunds: [back("r1", "o1", 1, 10)] }); const named = { payments: [paid("o1", 9, { back: [] })] };
    await read(named, { asked: new Date(0) }); expect(await words()).toEqual(["o1 49", "r1 -10"]);
    await read(named, { asked: new Date("2100-01-01") }); expect(await words()).toEqual(["o1 49"]);
  });
  it("is nothing any more when all of it had gone back before the bank asked", async () => {
    await hear({ payments: [paid("o1", 30)], disputes: [bank("d1", "o1", 20, 49)] }); expect(await words()).toEqual(["o1 49", "d1:dispute -49 bank"]);
    await hear({ refunds: [back("r1", "o1", 25, 49)] }); expect(await words()).toEqual(["o1 49", "r1 -49"]);
  });
});

describe("what a subscription was worth", () => {
  it("is put together from its bills, and every row of it is counted", async () => {
    await read({ subscriptions: [plan("sub", 100, { at: ago(0), monthly: 99, products: [{ id: "p2", name: "Team" }] })] }, { past: true });
    await read({ bills: [bill("sub", 10, 99, "Team"), bill("sub", 40, 99, "Team")] }, { past: true }); await expectCounted(workspace);
    await read({ bills: [bill("sub", 70, 49), bill("sub", 100, 49), bill("nobody", 100, 49)] }, { past: true }); await expectCounted(workspace);
    expect(await settlePage(site, "polar", "")).toBeNull(); expect(await worth()).toEqual(["100 49 Pro bill", "40 99 Team bill"]);
    expect((await sql("select name, props from frondsight.events order by ts")).map(row => [row.name, row.props.plan, row.props.monthly])).toEqual([["subscription_started", "Pro", 49], ["subscription_upgraded", "Team", 99]]);
    // Told again, it stays as it is.
    await read({ bills: [bill("sub", 100, 49), bill("sub", 40, 99, "Team")] }); expect(await worth()).toEqual(["100 49 Pro bill", "40 99 Team bill"]);
  });
  it("is what the last bill says where the price alone does not tell it", async () => {
    await read({ subscriptions: [plan("sub", 40, { at: ago(0), monthly: 60, rough: true })] }); expect((await sql("select monthly, props from frondsight.subscriptions"))[0]).toEqual({ monthly: 60, props: { interval: "month", product: "p1", rough: true } }); await expectCounted(workspace);
    await read({ bills: [bill("sub", 10, 48)] }); expect((await sql("select monthly, props from frondsight.subscriptions"))[0]).toEqual({ monthly: 48, props: { interval: "month", product: "p1" } });
  });
  it("stays as it is when an older message about it comes late", async () => {
    await hear({ subscriptions: [plan("sub", 40)] }); await hear({ subscriptions: [plan("sub", 40, { at: ago(2), status: "ended", endedAt: ago(2) })] }); await hear({ subscriptions: [plan("sub", 40, { at: ago(9), monthly: 99 })] });
    expect(await sql("select status, monthly, ended_at from frondsight.subscriptions")).toEqual([{ status: "ended", monthly: 49, ended_at: ago(2) }]);
  });
  it("begins anew in another currency, because nobody can say whether that is more or less", async () => {
    await read({ subscriptions: [plan("sub", 50)] }); await read({ subscriptions: [plan("sub", 10, { startedAt: ago(50), currency: "SEK", monthly: 490 })] });
    expect(await sql("select monthly, currency from frondsight.subscriptions")).toEqual([{ monthly: 490, currency: "SEK" }]); expect(await worth()).toEqual(["50 490 Pro start"]); expect((await sql("select name from frondsight.events")).map(row => row.name)).toEqual(["subscription_started"]);
  });
  it("ends when it moves to a product that does not count here", async () => {
    await read({ subscriptions: [plan("sub", 50)] }); await read({ subscriptions: [plan("sub", 10, { startedAt: ago(50), products: [{ id: "other", name: "Other" }] })] }, { only: { products: ["p1"], nameless: true } });
    expect(await sql("select 1 from frondsight.subscriptions")).toEqual([]); expect(await sql("select 1 from frondsight.events")).toEqual([]);
  });
});

describe("where only some products count", () => {
  const BOOK = { id: "p2", name: "Book" }, only = { products: ["p1"], nameless: false };
  it("takes all of a payment when one of its products does", async () => {
    expect(await read({ payments: [paid("o1", 5, { products: [BOOK, { id: "p1", name: "Pro" }] }), paid("o2", 4, { products: [BOOK] })] }, { only })).toMatchObject({ payments: 1, others: 1 }); expect(await words()).toEqual(["o1 49"]);
  });
  it("lets a payment that names none follow its subscription, also a later one", async () => {
    await read({ subscriptions: [plan("mine", 40), plan("not", 40, { customer: "c2", products: [BOOK] })], payments: [paid("o1", 40, { subscription: "mine" }), paid("o2", 40, { customer: "c2", subscription: "not" }), paid("o3", 30, { customer: "c3" })] }, { only });
    await hear({ payments: [paid("o4", 10, { subscription: "mine" }), paid("o5", 10, { customer: "c3" })] }, { only }); expect((await rows()).map(row => row.id)).toEqual(["o1", "o4"]);
  });
});

describe("the same payment from two sides", () => {
  it("is one, also when a message and a page bring it at the same moment", async () => {
    const all = { subscriptions: [plan("sub", 5)], payments: [paid("o1", 5, { subscription: "sub", reason: "new" })], refunds: [back("r1", "o1", 4, 9)] };
    await Promise.all([read(all), hear(all), hear(all), read(all, { past: true }), hear({ refunds: all.refunds })]); expect(await words()).toEqual(["o1 49 new", "r1 -9 new"]); expect(await sql("select id from frondsight.accounts")).toEqual([{ id: "polar:c1" }]);
  });
  it("is what the key says of it, whether a message told of it before or tells something else after that", async () => {
    const [now, then] = ["Templates", "Old name"].map(name => ({ products: [{ id: "p9", name }] })), facts = async () => (await sql("select ts, revenue, props ->> 'product' as product from frondsight.events order by ts")).map(row => [row.ts, row.revenue, row.product]);
    await read({ payments: [paid("o1", 5, now)] }); await hear({ payments: [paid("o1", 6, { ...then, amount: 40 })] }); await hear({ payments: [paid("o2", 3, { ...then, amount: 40 })] }); expect(await facts()).toEqual([[ago(5), 49, "Templates"], [ago(3), 40, "Old name"]]);
    await read({ payments: [paid("o2", 2, now)] }); expect(await facts()).toEqual([[ago(5), 49, "Templates"], [ago(2), 49, "Templates"]]);
  });
  it("of the plugin of a shop and of its keys is one, and belongs to the shop from then on", async () => {
    await recordServerEvents(site, [{ event: "order", id: "wc:7", accountId: "wc_c1", revenue: 49, currency: "USD", timestamp: ago(6).toISOString() }]); expect((await rows()).map(row => [row.source, row.revenue])).toEqual([["server", 49]]);
    await read({ payments: [paid("7", 6)], refunds: [back("7:r1", "7", 5, 9)] }, {}, "woocommerce"); expect((await rows()).map(row => [row.source, row.name, row.revenue, row.account_id])).toEqual([["woocommerce", "checkout_paid", 49, "wc_c1"], ["woocommerce", "refund", -9, "wc_c1"]]);
  });
  it("counts once more where it had been left out", async () => {
    // The plugin told of an order after somebody chose that only the payments of Stripe count. Then the shop is read with keys of its own.
    await sql("update frondsight.sites set own_payments = 'leave'"); await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', 'x', 'x', now())");
    await recordServerEvents(site, [{ event: "order", id: "wc:7", accountId: "wc_c1", revenue: 49, currency: "USD", timestamp: ago(6).toISOString() }]); expect(await rows()).toEqual([]); expect(await sql("select was from frondsight.events")).toEqual([{ was: 49 }]);
    await read({ payments: [paid("7", 6)] }, {}, "woocommerce"); expect((await rows()).map(row => [row.source, row.name, row.revenue])).toEqual([["woocommerce", "checkout_paid", 49]]);
    await read({ refunds: [back("7:r1", "7", 5, 9)] }, {}, "woocommerce"); expect((await rows()).map(row => row.revenue)).toEqual([49, -9]);
  });
  it.each<[Other, string, string, string]>([["polar", "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e", "po:0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e", "polar:c1"], ["paddle", "sub_01", "st:sub_01", "paddle:c1"]])("belongs to the account that a table of your own named for its subscription, and that one takes up its room once (%s)", async (provider, number, name, customer) => {
    const database = (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Own', 'SOURCE_OWN_URL', '{}') returning id"))[0].id as string, subs = () => sql("select source, account_id as account, monthly from frondsight.subscriptions"), ties = () => sql("select customer_id as customer, account_id as account, made_by::text as by from frondsight.stripe_customers");
    await storing(site, async db => {
      await touchAccount(db, "s1", { id: "o_a", trusted: true, database }); await saveSubscription(db, "s1", { id: name, source: "sync", accountId: "o_a", plan: "A plan that has a rather long name", status: "active", currency: "USD", monthly: 7, startedAt: ago(90), props: { seats: 12 } }, ago(90), NOW);
      await db.query("update frondsight.subscriptions set line = $1, told = 'x'", [`y:${database}:subs:`]);
    });
    await expectCounted(workspace); await hear({ payments: [paid("o1", 60, { subscription: number })] }, {}, provider);
    expect((await rows()).map(row => row.account_id)).toEqual(["o_a"]); expect(await ties()).toEqual([{ customer, account: "o_a", by: database }]); expect(await subs()).toEqual([{ source: "sync", account: "o_a", monthly: 7 }]); await expectCounted(workspace);
    for (let i = 0; i < 2; i++) { await hear({ subscriptions: [plan(number, 60)] }, {}, provider); expect(await subs()).toEqual([{ source: provider, account: "o_a", monthly: 49 }]); await expectCounted(workspace); }
    // Somebody named the account at the checkout. That counts more than the table.
    await hear({ payments: [paid("o2", 30, { subscription: number, account: "theirs" })] }, {}, provider); expect((await rows()).map(row => [row.id, row.account_id])).toEqual([["o1", "o_a"], ["o2", "theirs"]]); expect(await ties()).toEqual([{ customer, account: "theirs", by: null }]);
  });
  it("through the shop's own Stripe counts there, and is taken out here", async () => {
    await read({ payments: [paid("7", 6, { through: "stripe" })], refunds: [back("7:r1", "7", 5, 9)] }, {}, "woocommerce"); expect((await rows()).map(row => row.revenue)).toEqual([49, -9]);
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', 'x', 'x', now())");
    expect(await read({ payments: [paid("7", 6, { through: "stripe" })], refunds: [back("7:r1", "7", 5, 9)] }, {}, "woocommerce")).toMatchObject({ through: 1, payments: 0 }); expect(await rows()).toEqual([]);
  });
});

/** The same things in any order and cut anywhere, with some of them by messages: always the same rows. */
describe("in any order", () => {
  const facts: Partial<Told>[] = [
    { subscriptions: [plan("sub", 100, { at: ago(90), trialEndsAt: ago(86) })] }, { subscriptions: [plan("two", 70, { customer: "c2" })] },
    ...[86, 56, 26].map((days, index) => ({ payments: [paid(`o${index}`, days, { subscription: "sub", reason: "renewal" as const })] })), { payments: [paid("up", 40, { subscription: "sub", reason: "change", amount: 20 })] },
    ...[70, 40, 10].map((days, index) => ({ payments: [paid(`x${index}`, days, { customer: "c2", subscription: "two", reason: index ? "renewal" as const : "new" as const, amount: 10.5, currency: "EUR" })] })),
    { refunds: [back("r1", "o1", 50, 9)] }, { refunds: [back("r2", "x1", 35, 10.5, { currency: "EUR", customer: "c2" })] }, { disputes: [bank("d1", "o0", 80, 49)] }, { payments: [paid("once", 33, { customer: "c3", amount: 200 })] },
  ];
  it.each([1, 2, 3, 4, 5, 6])("gives the same sums (%i)", async seed => {
    let state = seed * 7919; const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647, mixed = [...facts, ...facts.filter(() => random() < .5)].map(fact => ({ fact, at: random() })).sort((a, b) => a.at - b.at);
    for (const { fact } of mixed) await (random() < .5 ? read(fact, { past: true }) : hear(fact)); for (const fact of facts) await read(fact, { past: true });
    expect(await words()).toEqual(["o0 49 new", "d1:dispute -49 new bank", "x0 10.5 new", "o1 49 renewal", "r1 -9 renewal", "up 20 change", "x1 10.5 renewal", "r2 -10.5 renewal", "once 200", "o2 49 renewal", "x2 10.5 renewal"]);
  });
});
