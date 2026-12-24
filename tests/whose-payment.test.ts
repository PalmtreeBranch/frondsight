import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { save } from "../lib/payments/keep.ts";
import { settleSources } from "../lib/payments/owner.ts";
import type { Payment, Subscribed, Told } from "../lib/payments/types.ts";
import { valueLabel } from "../lib/labels.ts";
import { accountDetail, listAccounts } from "../lib/query/accounts.ts";
import { accountPath, moneyReport, moneyTotals, sourceReport } from "../lib/query/attribution.ts";
import { boughtIn, takenOf } from "../lib/query/buyers.ts";
import { splitEvent, splitLabel } from "../lib/query/events.ts";
import { runFunnel, stoppedAt, type FunnelShape } from "../lib/query/funnels.ts";
import { resolveRange } from "../lib/query/range.ts";
import { accountVisits } from "../lib/query/timeline.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { charge, customer, event, FakeStripe, invoice, price, session, subscription } from "./fake-stripe.ts";
import { from, insert, makeSite, reset, sql, stop } from "./helpers.ts";

/* Whose a payment is: the order in lib/payments/owner.ts, which goes for Stripe and for every other provider, by key and by webhook. */

const NOW = new Date("2026-12-22T12:00:00Z"), KEY = "rk_live_working1234567890", DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY), iso = (days: number) => ago(days).toISOString();
const quick = (key: string) => stripeClient(key, async () => {});
let shop: FakeStripe, site: Site;
beforeEach(async () => { await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start(); site = await makeSite("s1", { currency: "USD" }); });
afterEach(async () => { vi.useRealTimers(); await shop.stop(); delete process.env.STRIPE_API_URL; });
afterAll(stop);

/** A page that somebody opens. `key` is what the script calls the visit, and `ip` keeps two people apart. */
const look = async (key: string, days: number, { ip = "9.9.9.9", ...more }: { ip?: string; us?: string; um?: string; r?: string; co?: string } = {}) => {
  vi.setSystemTime(ago(days)); await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", k: key, ...more }, from(ip), ago(days)); vi.setSystemTime(NOW);
};
const AD = { us: "google", um: "cpc" };
const accounts = () => sql("select id, created_at, channel, attributed_by from frondsight.accounts order by id");
const owners = async () => (await sql("select account_id from frondsight.events where revenue is not null order by ts, id")).map(row => row.account_id);
const links = async () => Object.fromEntries((await sql("select customer_id, account_id from frondsight.stripe_customers order by 1")).map(row => [row.customer_id, row.account_id]));
const month = () => resolveRange({ range: "30d" }, site.timezone, NOW);

/** What a provider tells, with nothing in it but what is given. */
const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null };
const told = (more: Partial<Told>): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], ...more });
const paid = (id: string, days: number, more: Partial<Payment> = {}): Payment => ({ ...nobody, id, at: ago(days), amount: 49, currency: "USD", reason: null, subscription: null, products: [], checkout: null, test: false, ...more });
const plan = (id: string, days: number, more: Partial<Subscribed> = {}): Subscribed => ({ ...nobody, id, at: ago(days), status: "active", products: [{ id: "p1", name: "Pro" }], currency: "USD", monthly: 49, interval: "month", quantity: 1, startedAt: ago(days), trialEndsAt: null, canceledAt: null, endsAt: null, endedAt: null, pausedAt: null, why: null, lasting: [], before: null, test: false, ...more });

describe("whoever pays is a customer, from the first read on", () => {
  /** Five customers at $49 who came over from another tool: nothing at their checkouts says who they are here. */
  const STARTS = [290, 200, 100, 20, 10], MARKS = { datafast_visitor_id: "5f1a5c1e-7a30-4f1b-8a63-000000000001", datafast_session_id: "5f1a5c1e-7a30-4f1b-8a63-000000000002" };
  const every = (start: number) => Array.from({ length: Math.floor(start / 30) + 1 }, (_, index) => start - index * 30);
  async function counted() {
    const totals = await moneyTotals(site, month()), sources = await sourceReport(site, month());
    expect(totals).toMatchObject({ customers: 2, fresh: 98, repeat: 147, revenue: 245, refunds: 0, unlinked: 0 });
    expect(await accounts()).toHaveLength(5); expect((await accounts()).every(row => row.created_at === null)).toBe(true); expect(sources.totals).toMatchObject({ signups: 0, customers: 2, revenue: 245 });
    expect((await owners()).includes(null)).toBe(false);
  }
  function stripeOf() {
    const month = price(4900, { currency: "usd" });
    return STARTS.flatMap(start => {
      const buyer = customer(iso(start)), sub = subscription(buyer, [[month]], iso(start), { currency: "usd" }), bills = every(start).map((day, index) => invoice(sub, [{ amount: 4900, from: iso(day), to: iso(day - 30), price: month }], { billing_reason: index ? "subscription_cycle" : "subscription_create" }));
      shop.add("/v1/customers", buyer); shop.add("/v1/subscriptions", sub); shop.add("/v1/invoices", ...bills); shop.add("/v1/checkout/sessions", session(iso(start), { amount_total: 4900, currency: "usd", customer: buyer.id, subscription: sub.id, invoice: bills[0].id, mode: "subscription", metadata: MARKS }));
      return bills;
    });
  }
  it("at Stripe, read with a key", async () => { stripeOf(); await connectStripe("s1", KEY, quick); expect(await readStripe("s1", { client: quick })).toEqual({ more: false }); await counted(); });
  it("at Stripe, told by a webhook alone and in any order", async () => {
    const bills = stripeOf(), mixed = bills.map((bill, index) => ({ bill, at: (index * 7) % bills.length })).sort((a, b) => a.at - b.at);
    for (const { bill } of mixed) await recordStripe(site, event("invoice.paid", bill, new Date(bill.created * 1000))); await counted();
  });
  it("at every other provider, however the list is cut", async () => {
    const all = STARTS.flatMap((start, who) => every(start).map((day, index) => paid(`pay_${who}_${index}`, day, { customer: `cust_${who}`, subscription: `sub_${who}`, reason: index ? "renewal" : "new", datafast: MARKS.datafast_visitor_id }))).sort((a, b) => b.at.getTime() - a.at.getTime());
    await save(site, "polar", told({ subscriptions: STARTS.map((start, who) => plan(`sub_${who}`, start, { customer: `cust_${who}` })) }), { sure: true, past: true });
    for (let index = 0; index < all.length; index += 4) await save(site, "polar", told({ payments: all.slice(index, index + 4) }), { sure: true, past: true }); await settleSources("s1"); await counted();
  });
});

describe("a visit that a checkout names", () => {
  const LINE = { frondsight_visit: "fs_visit_visit-0001" };
  beforeEach(() => look("visit-0001", 0.05, AD));
  const buys = (object: any, type: string) => recordStripe(site, event(type, object, iso(0.01)));
  it.each([
    ["in the metadata of the checkout", () => buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_1", metadata: LINE }), "checkout.session.completed")],
    ["as the reference of the checkout", () => buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_1", client_reference_id: LINE.frondsight_visit }), "checkout.session.completed")],
    ["in the metadata of the subscription", () => { const buyer = customer(iso(0.01)), month = price(4900), sub = subscription(buyer, [[month]], iso(0.01), { currency: "usd", metadata: LINE }); return buys(invoice(sub, [{ amount: 4900, from: iso(0.01), to: iso(-30), price: month }]), "invoice.paid"); }],
    ["under the name of an account, as before", () => buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_1", metadata: { account_id: LINE.frondsight_visit } }), "checkout.session.completed")],
  ])("%s gives the payment its source, and nobody signed up", async (_, buy) => {
    await buy(); const [one, ...more] = await accounts(); expect(more).toEqual([]); expect(one).toMatchObject({ created_at: null, channel: "Paid search" }); expect(await owners()).toEqual([one.id]);
    const { totals, rows } = await sourceReport(site, month()); expect(totals.signups).toBe(0); expect(rows.find(row => row.value === "Paid search")).toMatchObject({ customers: 1, revenue: 49 });
  });
  it("counts beside an account as well: the account is whose it is, and the visit where they came from", async () => {
    await buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_1", customer: "cus_1", metadata: { account_id: "org_7", ...LINE } }), "checkout.session.completed");
    expect(await accounts()).toMatchObject([{ id: "org_7", channel: "Paid search" }]); expect(await links()).toEqual({ cus_1: "org_7" }); expect(await sql("select account_id from frondsight.sessions")).toEqual([{ account_id: "org_7" }]);
  });
  it("counts on a form of one's own, where the shop wrote it on the payment", async () => {
    shop.add("/v1/charges", charge(4900, iso(0.01), { currency: "usd", metadata: LINE })); await connectStripe("s1", KEY, quick); await readStripe("s1", { client: quick });
    expect(await accounts()).toMatchObject([{ id: expect.stringMatching(/^buyer_[0-9a-f]{12}$/), channel: "Paid search" }]);
  });
  it("counts for a trial that costs nothing too, and the first payment weeks later has its source", async () => {
    const buyer = customer(iso(0.01)); await buys(session(iso(0.01), { customer: buyer.id, mode: "subscription", payment_status: "no_payment_required", ...{ metadata: LINE } }), "checkout.session.completed");
    expect(await links()).toEqual({ [buyer.id]: buyer.id }); expect(await accounts()).toMatchObject([{ id: buyer.id, channel: "Paid search" }]);
  });
  it("that is not here, or is somebody else's, gives nothing away and loses no money", async () => {
    await recordIdentify(site, { accountId: "other", userId: "u1", visit: "fs_visit_visit-0001" });
    await buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_1", customer: "cus_1", metadata: { account_id: "org_7", ...LINE } }), "checkout.session.completed");
    await buys(session(iso(0.01), { amount_total: 4900, currency: "usd", payment_intent: "pi_2", customer: "cus_2", metadata: { frondsight_visit: "fs_visit_nobody-0001" } }), "checkout.session.completed");
    expect(await links()).toEqual({ cus_1: "org_7", cus_2: "cus_2" }); expect((await owners()).sort()).toEqual(["cus_2", "org_7"]); expect(await sql("select account_id from frondsight.sessions")).toEqual([{ account_id: "other" }]);
  });
});

describe("an id that the shop left at its checkout", () => {
  it("counts under a name that says what it is, also when it is new here", async () => {
    const buy = (payment: string, metadata: Record<string, string>) => recordStripe(site, event("checkout.session.completed", session(iso(1), { amount_total: 4900, currency: "usd", payment_intent: payment, customer: `cus_${payment}`, metadata }), iso(1)));
    await buy("a", { account_id: "org_1" }); await buy("b", { orgId: "org_2" }); await buy("c", { organization_id: "org_3" }); expect(await links()).toEqual({ cus_a: "org_1", cus_b: "org_2", cus_c: "org_3" });
  });
  it.each(["1523", "org_7"])("%s in the address of a checkout of Polar counts when it is known here, and only then", async id => {
    const { visitFrom, whoseOf } = await import("../lib/payments/common.ts"), who = whoseOf("cust_1", [{ reference_id: id }]); expect(visitFrom({ reference_id: id }).visit).toBeNull();
    await save(site, "polar", told({ payments: [paid("one", 2, { ...who, id: "one" })] }), {}); expect(await links()).toEqual({ "polar:cust_1": "polar:cust_1" });
    await recordServerEvents(site, [{ event: "opened", accountId: id }]); await save(site, "polar", told({ payments: [paid("two", 1, { ...who, id: "two" })] }), {});
    expect(await links()).toEqual({ "polar:cust_1": id }); expect(await owners()).toEqual([id, id]); expect((await accounts()).map(row => row.id)).toEqual([id]);
  });
  it("counts under any other name as long as one account alone can be meant", async () => {
    const { whoseOf } = await import("../lib/payments/common.ts"), [one, two, none] = ["a", "b", "c"].map(letter => `${letter.repeat(8)}-0000-4000-8000-000000000001`); await recordServerEvents(site, [one, two].map(accountId => ({ event: "opened", accountId })));
    for (const [index, data] of [{ ref: one, batch: none }, { ref: one, copied_from: two }, { ref: two, again: two }].entries()) await save(site, "polar", told({ payments: [paid(`p${index}`, 3 - index, { ...whoseOf(`cust_${index}`, [data]), id: `p${index}` })] }), {});
    expect(await links()).toEqual({ "polar:cust_0": one, "polar:cust_1": "polar:cust_1", "polar:cust_2": two });
  });
});

describe("when the real account becomes known", () => {
  it("everything goes over to it: payments, subscription, visit and source", async () => {
    await look("visit-0001", 40, AD); const buyer = customer(iso(40)), month = price(4900), sub = subscription(buyer, [[month]], iso(40)), bill = (days: number, reason: string) => invoice(sub, [{ amount: 4900, from: iso(days), to: iso(days - 30), price: month }], { billing_reason: reason });
    await recordStripe(site, event("checkout.session.completed", session(iso(39.9), { amount_total: 4900, customer: buyer.id, invoice: "in_x", client_reference_id: "fs_visit_visit-0001" }), iso(39.9)));
    await recordStripe(site, event("invoice.paid", bill(10, "subscription_cycle"), iso(10))); expect(new Set(await owners())).toEqual(new Set([buyer.id]));
    await recordStripe(site, event("customer.updated", { ...buyer, metadata: { account_id: "org_a" } }, iso(9))); expect(new Set(await owners())).toEqual(new Set(["org_a"])); expect(await accounts()).toMatchObject([{ id: "org_a", channel: "Paid search" }]);
    // And when that was a slip, the customer itself puts it right.
    await recordStripe(site, event("customer.updated", { ...buyer, metadata: { account_id: "org_b" } }, iso(8))); expect(new Set(await owners())).toEqual(new Set(["org_b"])); expect(await links()).toEqual({ [buyer.id]: "org_b" });
  });
  it("one customer at two providers becomes one account, once both name it", async () => {
    await save(site, "polar", told({ payments: [paid("p1", 5, { customer: "c1" })] }), {}); await save(site, "paddle", told({ payments: [paid("t1", 4, { customer: "ctm_1" })] }), {}); expect(await accounts()).toHaveLength(2);
    await save(site, "polar", told({ payments: [paid("p2", 3, { customer: "c1", account: "org_a" })] }), {}); await save(site, "paddle", told({ payments: [paid("t2", 2, { customer: "ctm_1", account: "org_a" })] }), {});
    expect((await accounts()).map(row => row.id)).toEqual(["org_a"]); expect(await owners()).toEqual(["org_a", "org_a", "org_a", "org_a"]); expect((await moneyTotals(site, month())).customers).toBe(1);
  });
});

describe("where a buyer came from", () => {
  it("stands wherever accounts are listed, and whoever has no known visit is not called unknown", async () => {
    await look("visit-0001", 0.05, AD); await look("visit-0002", 0.04, { ip: "8.8.8.8" }); await recordIdentify(site, { accountId: "old", userId: "u1", accountCreatedAt: iso(400), visit: "fs_visit_visit-0002" });
    await save(site, "polar", told({ payments: [paid("a", 0.03, { customer: "c1", visit: "visit-0001" }), paid("b", 0.02, { customer: "c2" }), paid("c", 0.01, { customer: "c3", account: "old" })] }), {});
    const range = month(), who = ["old", "polar:c1", "polar:c2"], list = (rows: { id?: string; accountId?: string | null; channel: string | null; visited: boolean }[]) => Object.fromEntries(rows.map(row => [row.id ?? row.accountId, [row.channel, row.visited]]));
    const known = { old: [null, true], "polar:c1": ["Paid search", true], "polar:c2": [null, false] };
    expect(list((await listAccounts(site)).rows.map(row => ({ ...row, visited: row.firstVisit !== null })))).toEqual(known);
    expect(list((await moneyReport(site, range)).recent.map(row => ({ ...row, id: row.account_id! })))).toEqual(known);
    // A word for each of them on the page of the event, and in a funnel. What is asked of a visit that nobody knows is not "no campaign".
    const words = async (by: string) => (await splitEvent(site, range, "checkout_paid", by, "account")).rows.map(row => [splitLabel(by, row.value), row.count]);
    expect(await words("channel")).toEqual([["No known visit", 2], ["Paid search", 1]]);
    const funnel = { entity: "account" as const, ordering: "sequential" as const, window_hours: 24, steps: [{ event: "checkout_paid" }, { event: "came_back" }] };
    for (const [by, name] of [["channel", "Paid search"], ["utm_medium", "cpc"], ["utm_campaign", "No campaign"], ["referrer", "No referring site"], ["entry", "/"]] as const) {
      const { segments, progress } = await runFunnel(site, funnel, range, by, NOW); expect(Object.fromEntries(segments.map(row => [valueLabel(by, row.value), row.counts[0]])), by).toEqual({ [name]: 1, "No known visit": 2 });
      expect(progress.map(row => row.entity).sort()).toEqual(who); expect(list(await stoppedAt(site, funnel, progress, 0, NOW))).toEqual(known);
    }
  });
});

describe("somebody who pays by a link in a mail, and is on the site only a moment later", () => {
  const NUMBER = "0b1e2c3d-0000-4000-8000-000000000007", mailed = async (pays: number, comes: number) => { vi.setSystemTime(ago(pays)); await save(site, "polar", told({ payments: [paid("p1", pays, { customer: "c1", checkout: NUMBER })] }), {}); await look("visit-0001", comes, { ...AD, co: NUMBER }); };
  const how = async () => { const { firstPaid, born } = await accountPath(site, "polar:c1"), { buyers } = await boughtIn(site, month()); return { page: (await accountVisits(site, "polar:c1", { born, firstPaid })).toPayment, buyers: takenOf(buyers) }; };
  it("paid in that visit, on the page of the account as on Buyers", async () => {
    await mailed(0.05, 0.049); expect(await accounts()).toMatchObject([{ id: "polar:c1", channel: "Paid search", attributed_by: "visit" }]);
    expect(await how()).toMatchObject({ page: { days: 0, visits: 1 }, buyers: { known: 1, customers: 1, days: 0, visits: 1, atOnce: 1 } });
  });
  const steps = [{ page: "/*" }, { event: "checkout_paid" }], walked = async (more: Partial<FunnelShape> = {}) => { const { entered, completed } = await runFunnel(site, { entity: "mixed", ordering: "sequential", window_hours: 720, steps, ...more }, month()); return [entered, completed]; };
  it("did not stop after the visit in a funnel, whichever of the two is asked for first", async () => {
    await mailed(0.05, 0.049); expect([await walked(), await walked({ steps: [...steps].reverse() }), await walked({ entity: "account", ordering: "any" })]).toEqual([[1, 1], [1, 1], [1, 1]]);
    await insert("funnels", { site_id: "s1", name: "Bought", entity: "account", ordering: "sequential", window_hours: 720, steps: JSON.stringify(steps) }); expect((await accountDetail(site, "polar:c1"))!.funnels).toMatchObject([{ name: "Bought", reached: 2 }]);
    // Somebody else told where this account came from, so nothing says that the visit led to the payment.
    await sql("update frondsight.accounts set attributed_by = 'api'"); expect(await walked()).toEqual([1, 0]);
  });
  it("did not stop there either where the page says who they are before it counts itself", async () => {
    vi.setSystemTime(ago(0.05)); await save(site, "polar", told({ payments: [paid("p1", 0.05, { customer: "c1", checkout: NUMBER })] }), {}); const came = ago(0.049).getTime(), here = { u: "https://shop.example/", k: "visit-0001", uid: "u1", aid: "acme" };
    for (const [n, later] of [["$identify", 0], ["$pageview", 40]] as const) { vi.setSystemTime(came + later); await recordBrowserHit(site, { n, ...here, ...AD, ...(later ? { co: NUMBER } : {}) }, from("9.9.9.9"), new Date(came + later)); }
    vi.setSystemTime(NOW); expect(await owners()).toEqual(["acme"]); expect(await walked()).toEqual([1, 1]);
  });
  it("did stop there where they paid days before the visit, or never", async () => {
    await mailed(5, 0.05); await sql("update frondsight.accounts set channel = 'Paid search', attributed_by = 'visit'"); await look("visit-0002", 0.04, { ip: "8.8.8.8" }); expect(await walked()).toEqual([2, 0]);
  });
  it("did not where the visit came days later: then nobody knows how long it took", async () => {
    await mailed(5, 0.05); await sql("update frondsight.accounts set channel = 'Paid search', attributed_by = 'visit'"); expect(await how()).toMatchObject({ page: null, buyers: { known: 0, customers: 1, days: null, visits: null, atOnce: 0 } });
  });
});

describe("a customer from before", () => {
  it("is not called an ad's customer when they pay the hundredth time after a click on one", async () => {
    await save(site, "polar", told({ payments: [paid("old", 200, { customer: "c1" }), paid("older", 230, { customer: "c1" })] }), {}); await look("visit-0001", 0.05, AD);
    await save(site, "polar", told({ payments: [paid("now", 0.01, { customer: "c1", visit: "visit-0001" })] }), {}); expect(await accounts()).toMatchObject([{ id: "polar:c1", channel: null }]);
  });
  it("loses such a source when the past turns up later, because lists begin with the newest", async () => {
    await look("visit-0001", 0.05, AD); await save(site, "polar", told({ payments: [paid("now", 0.01, { customer: "c1", visit: "visit-0001" })] }), { sure: true, past: true }); expect(await accounts()).toMatchObject([{ channel: "Paid search" }]);
    await save(site, "polar", told({ payments: [paid("old", 200, { customer: "c1" })] }), { sure: true, past: true }); await settleSources("s1"); expect(await accounts()).toMatchObject([{ id: "polar:c1", channel: null, attributed_by: null }]);
  });
  it("keeps the account that a newer page named, while an older one names another", async () => {
    const page = (id: string, days: number, account: string) => save(site, "polar", told({ payments: [paid(id, days, { customer: "c1", account })] }), { sure: true, past: true });
    await page("new", 10, "org_new"); await page("old", 100, "org_old"); expect(await links()).toEqual({ "polar:c1": "org_new" }); expect(await owners()).toEqual(["org_old", "org_new"]);
  });
});
