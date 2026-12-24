import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tx } from "../lib/core/db.ts";
import { readAgain as askAgain } from "../lib/payments/again.ts";
import type { Site } from "../lib/core/sites.ts";
import { forget } from "../lib/ingest/erase.ts";
import { dropSubscriptions, saveSubscription, type Subscription } from "../lib/ingest/subscriptions.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, stripeState } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe, stripeDue } from "../lib/stripe/run.ts";
import { storing } from "../lib/usage/meter.ts";
import { charge, customer, dispute, event, FakeStripe, invoice, price, refund, seconds, session, subscription } from "./fake-stripe.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { asItIs as countAnew, expectCounted } from "./recount.ts";

/* Which payment of a subscription is which, what a bank took back, and what somebody called off and took back again. All of it on a hosted install, where every row is counted. */

const NOW = new Date("2026-12-22T12:00:00Z"), KEY = "rk_live_working1234567890", DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY), iso = (days: number) => ago(days).toISOString();
const quick = (key: string) => stripeClient(key, async () => {}), asItIs = () => countAnew(workspace);
let shop: FakeStripe, site: Site, workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); off = hostedOn(); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
  workspace = await workspaceIn("active", { created_at: ago(400), trial_ends_at: ago(386) }); site = await makeSite("s1", { currency: "USD", workspace_id: workspace });
});
afterEach(async () => { await expectCounted(workspace); vi.useRealTimers(); await shop.stop(); off(); delete process.env.STRIPE_API_URL; });
afterAll(stop);

const connect = () => connectStripe("s1", KEY, quick);
/** Turn after turn until there is no more. A turn on a hosted install ends by itself. */
const read = async () => { for (let turns = 0; turns < 60; turns++) { const { more, error } = await readStripe("s1", { client: quick }); expect(error).toBeUndefined(); if (!more) return; } throw new Error("It never ends."); };
const hook = (type: string, object: any, days = 0, before?: any) => recordStripe(site, event(type, object, ago(days), before));
const lines = async () => (await sql("select dedupe_key, name, revenue, account_id, props from frondsight.events where source = 'stripe' and revenue is not null order by ts, id")).map(({ props, ...row }) => ({ key: row.dedupe_key.slice(3), amount: row.revenue, reason: props.reason ?? null, of: props.subscription ?? null, who: row.account_id, dispute: props.dispute ?? false }));
const reasons = async () => Object.fromEntries((await lines()).map(({ key, reason }) => [key, reason]));
const plan = price(4900, { currency: "usd" }), large = price(9900, { currency: "usd" });
/** Without what only the key gets to see: a message about an invoice names no payments. */
const bare = ({ payments: _, ...bill }: any) => bill;

/** Somebody with a plan at $49. The bills are made one after the other, `days` before now. */
function buyer(start: number, more: any = {}) {
  const who = shop.add("/v1/customers", customer(iso(start))), sub = shop.add("/v1/subscriptions", subscription(who, [[plan]], iso(start), { currency: "usd", ...more }));
  const bill = (days: number, billing_reason: string, amount = 4900, on = plan) => shop.add("/v1/invoices", invoice(sub, [{ amount, from: iso(days), to: iso(days - 30), price: on }], { billing_reason }));
  return { who, sub, bill };
}

describe("the first payment of a subscription", () => {
  it("is new after a trial and after a free month, read with a key", async () => {
    const one = buyer(100, { trial_start: seconds(ago(100)), trial_end: seconds(ago(86)) }), two = buyer(80);
    one.bill(100, "subscription_create", 0); const [first, second, up, third] = [one.bill(86, "subscription_cycle"), one.bill(56, "subscription_cycle"), one.bill(40, "subscription_update", 2000, large), one.bill(26, "subscription_cycle", 9900, large)];
    two.bill(80, "subscription_create", 0); const paid = two.bill(50, "subscription_cycle"), again = two.bill(20, "subscription_cycle");
    await connect(); await read();
    expect(await reasons()).toEqual({ [first.id]: "new", [paid.id]: "new", [second.id]: "renewal", [up.id]: "change", [third.id]: "renewal", [again.id]: "renewal" });
    // Each of them names its subscription: 86, 56, 50, 40, 26 and 20 days ago.
    expect((await lines()).map(({ of }) => of)).toEqual([one, one, two, one, one, two].map(({ sub }) => `st:${sub.id}`));
    const starts = await sql("select props from frondsight.events where name = 'subscription_started' order by ts"); expect(starts.map(row => row.props.trial ?? false)).toEqual([true, false]);
  });

  it("is new as soon as it comes in, and the one after it is not", async () => {
    const { bill, sub } = buyer(20, { status: "trialing", trial_start: seconds(ago(20)), trial_end: seconds(ago(-1)) }); bill(20, "subscription_create", 0);
    await connect(); await read(); expect(await lines()).toEqual([]);
    vi.setSystemTime(ago(-2)); Object.assign(sub, { status: "active" }); const first = bill(-1, "subscription_cycle"); shop.add("/v1/events", event("invoice.paid", first, ago(-1)), event("customer.subscription.updated", sub, ago(-1), { status: "trialing" })); await read();
    expect(await reasons()).toEqual({ [first.id]: "new" });
    vi.setSystemTime(ago(-32)); const second = bill(-31, "subscription_cycle"); shop.add("/v1/events", event("invoice.paid", second, ago(-31))); await read();
    expect(await reasons()).toEqual({ [first.id]: "new", [second.id]: "renewal" });
  });

  it("is new when a webhook alone tells of it, once the invoice over nothing was heard of", async () => {
    const { bill, who, sub } = buyer(60), other = subscription(who, [[large]], iso(300), { currency: "usd" });
    // Somebody with a plan from before anybody listened. What they pay is a renewal, also while a second plan is on trial.
    const old = (days: number) => invoice(other, [{ amount: 9900, from: iso(days), to: iso(days - 30), price: large }]);
    const free = bill(60, "subscription_create", 0), before = old(58), first = bill(46, "subscription_cycle"), after = old(28), second = bill(16, "subscription_cycle");
    expect(await hook("invoice.paid", bare(free), 60)).toBe("linked");
    expect(await sql("select account_id, free from frondsight.stripe_customers")).toEqual([{ account_id: who.id, free: [`st:${sub.id}`] }]); expect(await sql("select id, created_at from frondsight.accounts")).toEqual([{ id: who.id, created_at: null }]);
    await hook("invoice.paid", bare(free), 60); expect((await sql("select free from frondsight.stripe_customers"))[0].free).toHaveLength(1);
    await hook("invoice.paid", bare(before), 58); expect(await reasons()).toEqual({ [before.id]: "renewal" });
    await hook("invoice.paid", bare(first), 46); await hook("invoice.paid", bare(after), 28); await hook("invoice.paid", bare(second), 16);
    expect(await reasons()).toEqual({ [before.id]: "renewal", [first.id]: "new", [after.id]: "renewal", [second.id]: "renewal" });
    expect((await sql("select free from frondsight.stripe_customers"))[0].free).toBeNull();
  });

  it("is new in whatever order a webhook brings them", async () => {
    const { bill } = buyer(60), free = bill(60, "subscription_create", 0), first = bill(46, "subscription_cycle"), second = bill(16, "subscription_cycle");
    for (const late of [free, second, first]) await hook("invoice.paid", bare(late));
    expect(await reasons()).toEqual({ [first.id]: "new", [second.id]: "renewal" });
    // Another one, with the invoice over nothing as the last to come.
    const other = buyer(50), begun = other.bill(50, "subscription_create", 0), one = other.bill(36, "subscription_cycle"), two = other.bill(6, "subscription_cycle"); for (const late of [two, one, begun]) await hook("invoice.paid", bare(late));
    expect(await reasons()).toEqual({ [first.id]: "new", [second.id]: "renewal", [one.id]: "new", [two.id]: "renewal" }); for (const bill of [one, two]) await sql("delete from frondsight.events where dedupe_key = $1", [`st:${bill.id}`]); await asItIs();
    // Told again, nothing changes.
    for (const late of [second, first, free]) await hook("invoice.paid", bare(late)); expect(await reasons()).toEqual({ [first.id]: "new", [second.id]: "renewal" });
  });

  it("stays what Stripe calls it where nobody can know", async () => {
    const { bill } = buyer(300), late = bill(20, "subscription_cycle"), made = buyer(10), begun = made.bill(10, "subscription_create"), up = buyer(200), more = up.bill(9, "subscription_update", 2000);
    for (const one of [late, begun, more]) await hook("invoice.paid", bare(one));
    expect(await reasons()).toEqual({ [late.id]: "renewal", [begun.id]: "new", [more.id]: "change" });
  });

  it("is a renewal when the subscription was paid for somewhere else before", async () => {
    // Moved over in the middle of its life, and a contract that was only dated back to the first of the month.
    const moved = buyer(60, { start_date: seconds(ago(400)) }), dated = buyer(50, { start_date: seconds(ago(55)) });
    const [came, dear] = [moved.bill(60, "subscription_create"), dated.bill(50, "subscription_create")]; moved.bill(30, "subscription_cycle");
    await connect(); await read(); const all = await reasons();
    expect([all[came.id], all[dear.id]]).toEqual(["renewal", "new"]); expect(await sql("select id from frondsight.subscriptions where props ? 'moved'")).toEqual([{ id: `st:${moved.sub.id}` }]);
  });

  it("leaves an invoice that somebody wrote by hand out of it", async () => {
    const { bill } = buyer(100), hand = bill(100, "manual", 1500), first = bill(70, "subscription_cycle"), second = bill(40, "subscription_cycle");
    await connect(); await read(); expect(await reasons()).toEqual({ [hand.id]: "manual", [first.id]: "new", [second.id]: "renewal" });
  });
});

describe("what goes back", () => {
  it("says what its payment said, whichever of the two is here first", async () => {
    const { bill, who } = buyer(60), first = bill(60, "subscription_create", 0) && bill(46, "subscription_cycle"), pays = charge(4900, iso(46), { currency: "usd", customer: who.id, payment_intent: first.payments.data[0].payment.payment_intent }), back = refund(pays, 1000, iso(40), { currency: "usd" });
    shop.add("/v1/charges", pays); shop.add("/v1/refunds", back); await connect(); await read();
    expect((await lines()).map(({ key, amount, reason, of }) => [key, amount, reason, !!of])).toEqual([[first.id, 49, "new", true], [back.id, -10, "new", true]]);
    // By a webhook alone, with the refund before the payment. An older version of Stripe writes the payment on the invoice.
    const other = await makeSite("s2", { currency: "USD", workspace_id: workspace }), told = { ...bare(first), payment_intent: pays.payment_intent, billing_reason: "subscription_create" };
    await recordStripe(other, event("charge.refunded", { ...pays, amount_refunded: 1000 }, ago(40), { amount_refunded: 0 })); await recordStripe(other, event("invoice.paid", told, ago(39)));
    expect((await sql("select revenue, account_id, props - 'payment' as props from frondsight.events where site_id = 's2' order by revenue")).map(({ revenue, props }) => [revenue, props.reason, !!props.subscription])).toEqual([[-10, "new", true], [49, "new", true]]);
  });

  it("is a dispute that was lost, on the day it was opened, and never more than what is left", async () => {
    const { bill, who } = buyer(90), [first, second, third] = [bill(90, "subscription_create"), bill(60, "subscription_cycle"), bill(30, "subscription_cycle")], pays = charge(4900, iso(60), { currency: "usd", customer: who.id, payment_intent: second.payments.data[0].payment.payment_intent });
    shop.add("/v1/charges", pays); shop.add("/v1/refunds", refund(pays, 2000, iso(58), { currency: "usd" }));
    const lost = shop.add("/v1/disputes", dispute(first, 4900, iso(70))), part = shop.add("/v1/disputes", dispute(pays, 4900, iso(50))); shop.add("/v1/disputes", dispute(third, 4900, iso(20), { status: "won" }), dispute(charge(100, iso(20), { currency: "usd" }), 100, iso(19)));
    const open = shop.add("/v1/disputes", dispute(third, 4900, iso(10), { status: "under_review" })); await connect(); await read();
    const gone = async () => (await lines()).filter(({ dispute }) => dispute).map(({ key, amount, reason, who }) => [key, amount, reason, who]);
    expect(await gone()).toEqual([[lost.id, -49, "new", who.id], [part.id, -29, "renewal", who.id]]); expect((await sql("select ts from frondsight.events where dedupe_key = $1", [`st:${lost.id}`]))[0].ts).toEqual(ago(70));
    expect((await sql("select sum(revenue) as left from frondsight.events where source = 'stripe'"))[0].left).toBe(49); expect(JSON.stringify(await sql("select * from frondsight.events"))).not.toMatch(/anna|203\.0/i);
    // The open one is lost as well, and the first one is won after all.
    vi.setSystemTime(ago(-1)); open.status = "lost"; lost.status = "won"; shop.add("/v1/events", event("charge.dispute.closed", open, ago(-0.5)), event("charge.dispute.funds_reinstated", lost, ago(-0.6))); await read();
    expect(await gone()).toEqual([[part.id, -29, "renewal", who.id], [open.id, -49, "renewal", who.id]]);
    await readAgain(); expect(await gone()).toEqual([[part.id, -29, "renewal", who.id], [open.id, -49, "renewal", who.id]]);
  });

  it("is all of a payment that was for two invoices", async () => {
    const { bill, who } = buyer(60), first = bill(60, "subscription_create"), { payment_intent } = first.payments.data[0].payment, second = bill(60, "subscription_create"); second.payments.data[0].payment.payment_intent = payment_intent;
    const pays = charge(9800, iso(60), { currency: "usd", customer: who.id, payment_intent }), lost = shop.add("/v1/disputes", dispute(pays, 9800, iso(40))); shop.add("/v1/charges", pays); await connect(); await read();
    expect((await lines()).map(({ key, amount }) => [key, amount])).toEqual([[first.id, 49], [second.id, 49], [lost.id, -98]]);
  });

  it("is what the bank took when that is in another currency, because the two cannot be compared", async () => {
    const pays = charge(4900, iso(60), { currency: "usd" }), lost = shop.add("/v1/disputes", dispute(pays, 5500, iso(40), { currency: "sek" })); shop.add("/v1/charges", pays); await connect(); await read();
    expect((await lines()).map(({ key, amount }) => [key, amount])).toEqual([[pays.payment_intent, 49], [lost.id, -55]]);
  });

  it("belongs to whoever paid, also when that comes out only after it", async () => {
    const pays = { ...charge(4900, iso(5), { currency: "usd" }), customer: null, payment_intent: "pi_guest", amount_refunded: 4900 };
    await hook("charge.refunded", pays, 3, { amount_refunded: 0 }); expect((await lines()).map(({ amount, who }) => [amount, who])).toEqual([[-49, null]]);
    await hook("checkout.session.completed", session(iso(5), { amount_total: 4900, currency: "usd", client_reference_id: "acme", payment_intent: "pi_guest" }), 2); expect((await lines()).map(({ amount, who }) => [amount, who]).sort()).toEqual([[-49, "acme"], [49, "acme"]]);
  });

  it("comes by a webhook alone as well, and only for a payment that is here", async () => {
    const { bill, who } = buyer(60), first = { ...bare(bill(60, "subscription_create")), payment_intent: "pi_known" }, about = { object: "charge", id: "ch_1", currency: "usd", payment_intent: "pi_known" };
    await hook("invoice.paid", first, 60); const lost = dispute(about, 4900, iso(40)); expect(await hook("charge.dispute.closed", { ...lost, status: "under_review" }, 40)).toBe("ignored"); expect(await hook("charge.dispute.closed", lost, 5)).toBe("recorded");
    expect(await hook("charge.dispute.closed", dispute({ ...about, id: "ch_2", payment_intent: "pi_unknown" }, 4900, iso(40)), 5)).toBe("ignored");
    expect((await lines()).map(({ amount, reason, who }) => [amount, reason, who])).toEqual([[49, "new", who.id], [-49, "new", who.id]]);
    // Money that went back by a bank is no part of the total that Stripe names for refunds.
    expect(await hook("charge.dispute.funds_reinstated", { ...lost, status: "won" }, 4)).toBe("recorded"); expect((await lines()).map(({ amount }) => amount)).toEqual([49]);
    await hook("charge.dispute.closed", dispute(about, 1900, iso(30)), 3); await hook("charge.refunded", { ...charge(4900, iso(60), { currency: "usd" }), id: "ch_1", customer: who.id, payment_intent: "pi_known", amount_refunded: 1000 }, 2, { amount_refunded: 0 });
    expect((await lines()).map(({ amount }) => amount)).toEqual([49, -19, -10]);
  });

  it("works with a key that may not read disputes, and finds out when it may", async () => {
    const { bill } = buyer(60), first = bill(60, "subscription_create"), lost = shop.add("/v1/disputes", dispute(first, 4900, iso(40)));
    shop.denied.add("dispute_read"); await connect(); await read(); expect(await stripeState("s1")).toMatchObject({ without: ["dispute_read"], error: null, stage: null, payments: 1, refunds: 0 });
    // Tried once a day, and with nothing but one question.
    vi.setSystemTime(ago(-0.5)); shop.asked = []; await read(); expect(shop.asked.filter(path => path.startsWith("/v1/disputes"))).toHaveLength(1); await read(); expect(shop.asked.filter(path => path.startsWith("/v1/disputes"))).toHaveLength(1);
    shop.denied.clear(); vi.setSystemTime(ago(-2)); shop.asked = []; await read(); expect((await lines()).map(({ key }) => key)).toEqual([first.id, lost.id]); expect((await stripeState("s1"))!.without).toEqual([]);
    expect(shop.asked.some(path => path.startsWith("/v1/invoices"))).toBe(false);
  });

  it("goes on when the right is taken from the key, and reads them all once it is given back", async () => {
    const { bill } = buyer(60), first = bill(60, "subscription_create"), lost = shop.add("/v1/disputes", dispute(first, 4900, iso(5), { status: "under_review" })); await connect(); await read(); expect(await stripeState("s1")).toMatchObject({ without: [], refunds: 0 });
    vi.setSystemTime(ago(-1)); shop.denied.add("dispute_read"); lost.status = "lost"; shop.add("/v1/events", event("charge.dispute.closed", lost, ago(-0.9))); await read(); expect(await stripeState("s1")).toMatchObject({ without: ["dispute_read"], error: null, refunds: 0 });
    vi.setSystemTime(ago(-3)); shop.denied.clear(); await read(); expect(await stripeState("s1")).toMatchObject({ without: [], error: null, refunds: 1 }); expect((await lines()).map(({ amount }) => amount)).toEqual([49, -49]);
  });

  it("goes on with a key from before anybody asked for disputes", async () => {
    const { bill } = buyer(60); bill(60, "subscription_create"); await connect(); await sql("update frondsight.stripe_connections set without = '{}'"); shop.denied.add("dispute_read"); await read();
    expect(await stripeState("s1")).toMatchObject({ without: ["dispute_read"], error: null, stage: null, payments: 1 });
  });
});

/** Everything is read once more, as after an update or when somebody asks for it. */
const readAgain = async () => { await sql("update frondsight.stripe_connections set again_at = $1", [new Date(Date.now() - 1_000)]); await read(); };

describe("reading everything once more", () => {
  it("corrects what was stored by older rules, and doubles nothing", async () => {
    const { bill, who, sub } = buyer(100); bill(100, "subscription_create", 0); const [first, second] = [bill(86, "subscription_cycle"), bill(56, "subscription_cycle")], ignored = bill(40, "subscription_update", 700), pays = charge(4900, iso(56), { currency: "usd", customer: who.id, payment_intent: second.payments.data[0].payment.payment_intent });
    shop.add("/v1/charges", pays); shop.add("/v1/refunds", refund(pays, 900, iso(50), { currency: "usd" })); await connect(); await read();
    // The way it was written before: without the subscription, and in Stripe's own word.
    await storing(site, async db => { await db.query("update frondsight.events set props = props - '{subscription}'::text[] || jsonb_build_object('reason', 'renewal') where source = 'stripe' and revenue > 0"); await db.query("update frondsight.events set props = props - '{subscription,reason,trial}'::text[] where source = 'stripe' and (revenue < 0 or revenue is null)"); });
    const [{ events }] = await sql("select count(*) as events from frondsight.events");
    // One payment was ignored for good, the way it can be done with any of them.
    await sql("delete from frondsight.events where dedupe_key = $1", [`st:${ignored.id}`]); await tx(db => forget(db, "s1", "payment" as never, [`st:${ignored.id}`])); await asItIs();
    await readAgain();
    expect(await reasons()).toEqual({ [first.id]: "new", [second.id]: "renewal", [shop.lists.get("/v1/refunds")![0].id]: "renewal" }); expect((await sql("select count(*) as n from frondsight.events"))[0].n).toBe(events - 1);
    expect((await lines()).every(({ of }) => of === `st:${sub.id}`)).toBe(true); expect((await sql("select again_at, stage from frondsight.stripe_connections"))[0]).toEqual({ again_at: null, stage: null });
  });

  it("begins when somebody asks for it, once an hour and not while it is read", async () => {
    const { bill } = buyer(40), [first] = [bill(40, "subscription_create"), bill(10, "subscription_cycle")]; await expect(askAgain("s1", "stripe")).rejects.toThrow("Stripe is not connected."); await expect(askAgain("s2", "stripe")).rejects.toThrow("This site no longer exists."); await expect(askAgain("s1", "Stripe")).rejects.toThrow("There is no payment provider by that name.");
    await connect(); await expect(askAgain("s1", "stripe")).rejects.toThrow("Everything from Stripe is being read right now. It can be read again once that is done."); await read();
    // The usual turn asks only for news, and takes no notice of a payment that lost its reason.
    await sql("update frondsight.events set props = props - 'reason'"); await asItIs(); await read(); expect((await reasons())[first.id]).toBeNull(); expect(await stripeDue("s1")).toBe(false);
    await askAgain("s1", "stripe"); expect(await stripeDue("s1")).toBe(true); expect(await stripeState("s1")).toMatchObject({ waiting: true }); await read(); expect(Object.values(await reasons())).toEqual(["new", "renewal"]); expect(await stripeState("s1")).toMatchObject({ stage: null, again: false, payments: 2 });
    await expect(askAgain("s1", "stripe")).rejects.toThrow(/^Everything from Stripe was read again within the last hour\. The next time is possible at \d\d:\d\d\.$/); await read(); await expect(askAgain("s1", "stripe")).rejects.toThrow("within the last hour");
    vi.setSystemTime(new Date(NOW.getTime() + 61 * 60_000)); await askAgain("s1", "stripe"); await askAgain("s1", "stripe"); await read(); expect(Object.values(await reasons())).toEqual(["new", "renewal"]);
  });

  it("lets what is new come in meanwhile", async () => {
    const { bill } = buyer(100), all = [bill(100, "subscription_create"), bill(70, "subscription_cycle")]; await connect(); await read();
    vi.setSystemTime(ago(-1)); const fresh = bill(-0.9, "subscription_cycle"); shop.add("/v1/events", event("invoice.paid", fresh, ago(-0.9)));
    // Stripe has a bad day from the list of customers on, and the payment of today is here nevertheless.
    await sql("update frondsight.stripe_connections set again_at = $1", [ago(0)]); shop.before = path => { if (path === "/v1/customers") shop.trouble.push(500); };
    expect(await readStripe("s1", { client: quick })).toMatchObject({ error: "Try again later" }); shop.before = undefined; expect((await stripeState("s1"))!.stage).toBe("customers");
    expect(Object.keys(await reasons())).toEqual([...all, fresh].map(({ id }) => id)); await read(); expect(Object.values(await reasons())).toEqual(["new", "renewal", "renewal"]);
  });
});

describe("a cancellation that was taken back", () => {
  const id = "st:sub_1", base: Subscription = { id, source: "stripe", accountId: "acc_1", customerId: "cus_1", plan: "Pro", status: "active", currency: "USD", monthly: 49, startedAt: ago(100) };
  const say = (days: number, more: Partial<Subscription> = {}) => storing(site, db => saveSubscription(db, "s1", { ...base, ...more }, ago(days), NOW));
  const told = async () => (await sql("select name, ts, dedupe_key as key from frondsight.events order by ts, id")).map(({ name, ts, key }) => [name.replace("subscription_", ""), Math.round((NOW.getTime() - ts.getTime()) / DAY), key.slice(id.length + 1)]);

  it("stays on its day, however often they change their mind", async () => {
    await say(100); await say(80, { canceledAt: ago(80), endsAt: ago(70) }); const first = await sql("select id from frondsight.events where dedupe_key = $1", [`${id}@no`]);
    await say(75); await say(75); await say(60, { canceledAt: ago(60), endsAt: ago(40) }); await say(50); await say(20, { canceledAt: ago(20), endsAt: ago(-10) });
    expect(await told()).toEqual([["started", 100, String(ago(100).getTime())], ["canceled", 80, "no"], ["kept", 75, "kept"], ["canceled", 60, "no1"], ["kept", 50, "kept1"], ["canceled", 20, "no2"]]);
    // The first one is still the same event, so nobody is told of it a second time.
    expect(await sql("select id from frondsight.events where dedupe_key = $1", [`${id}@no`])).toEqual(first);
    await storing(site, db => dropSubscriptions(db, "s1", [id])); expect(await told()).toEqual([]);
  });
  it("is no word about somebody who came back after the end", async () => {
    await say(100); await say(80, { canceledAt: ago(80), endedAt: ago(80), status: "ended" }); await say(30);
    expect((await told()).map(([name]) => name).sort()).toEqual(["canceled", "ended", "resumed", "started"]);
  });
});
