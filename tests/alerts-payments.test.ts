import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { awaitsOf } from "../lib/alerts/kinds.ts";
import { parseRule } from "../lib/alerts/rules.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { save } from "../lib/payments/keep.ts";
import { nothing } from "../lib/payments/types.ts";
import { readOrder } from "../lib/payments/woocommerce.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { openChats } from "./chat-services.ts";
import { charge, customer, event, FakeStripe, invoice, price, refund, subscription } from "./fake-stripe.ts";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, stripe: FakeStripe;
beforeAll(async () => { chats = await openChats(); });
beforeEach(async () => { await reset(); stripe = new FakeStripe(); vi.stubEnv("STRIPE_API_URL", await stripe.start()); vi.stubEnv("PUBLIC_URL", "https://stats.example.com"); holder.__frondsightOutside = { instead: to => chats.instead(to) }; return () => stripe.stop(); });
afterAll(async () => { vi.unstubAllEnvs(); delete holder.__frondsightOutside; await chats.close(); await stop(); });

const DAY = 86_400_000, KEY = "rk_live_working1234567890", client = (key: string) => stripeClient(key, async () => {}), iso = (days: number) => new Date(Date.now() - days * DAY).toISOString(), seconds = (days: number) => Math.floor((Date.now() - days * DAY) / 1000);
/** One alert of each kind that has to do with somebody who pays after a trial. */
async function shop(alerts: readonly (readonly [name: string, kind: string, config: object])[] = [["Every payment", "payment", { which: "all" }], ["First payments only", "payment", { which: "first" }], ["Won", "trial", { what: "won" }]]) {
  const slack = chats.slack(); await makeSite("s1", { name: "Shop", currency: "EUR", slack_webhook_enc: encrypt(slack.url) });
  for (const [name, kind, config] of alerts) { const rule = parseRule({ name, kind, config }); await insert("alert_rules", { site_id: "s1", name, kind, config: JSON.stringify(rule.config), awaits: awaitsOf(rule), created_at: new Date(Date.now() - DAY) }); }
  forgetSite("s1"); const site = (await siteById("s1", true))!;
  const buyer = customer(iso(14), { account_id: "org_1" }), plan = price(4900, { currency: "eur", nickname: "Growth" }), trial = subscription(buyer, [[plan]], iso(14), { currency: "eur", status: "trialing", trial_start: seconds(14), trial_end: seconds(0) });
  const bill = (amount: number, billing_reason: string, days = 0) => invoice(trial, [{ amount, from: iso(days), to: iso(days - 30), price: plan }], { billing_reason, currency: "eur", paid_at: iso(days) });
  const heard = async () => { slack.seen.length = 0; await tellWhatHappened(); await sendDue(async () => {}); return slack.seen.map(message => message.text.split("\n")[0]).sort(); };
  /** A month goes by, so that nothing is held back because it came right after the last one. */
  const month = async () => { await sql("update frondsight.events set ts = ts - interval '30 days'"); await sql("delete from frondsight.sent"); };
  const read = async () => { await sql("update frondsight.stripe_connections set asked_at = null"); for (let turn = 0; turn < 20; turn++) await readStripe("s1", { client }); };
  /** From now on a key reads Stripe, where the trial began two weeks ago. */
  const connect = async () => {
    stripe.add("/v1/products", { id: plan.product, object: "product", name: "Growth", created: seconds(30) }); stripe.add("/v1/customers", buyer); const sub = stripe.add("/v1/subscriptions", trial); stripe.add("/v1/invoices", bill(0, "subscription_create", 14));
    await connectStripe("s1", KEY, client); await sql("update frondsight.stripe_connections set connected_at = date_trunc('second', now()) - interval '1 hour'"); await read(); return sub;
  };
  return { site, buyer, plan, trial, bill, heard, month, read, connect };
}

describe("somebody who pays after a trial", () => {
  it("is a new customer the first time and pays again the next, by messages of Stripe alone", async () => {
    const { site, buyer, trial, bill, heard, month } = await shop();
    await recordStripe(site, event("customer.created", buyer, iso(14))); await recordStripe(site, event("customer.subscription.created", trial, iso(14))); await recordStripe(site, event("invoice.paid", bill(0, "subscription_create", 14), iso(14))); expect(await heard()).toEqual([]);
    await recordStripe(site, event("customer.subscription.updated", { ...trial, status: "active" }, new Date(), { status: "trialing" })); await recordStripe(site, event("invoice.paid", bill(4900, "subscription_cycle"), new Date())); expect(await heard()).toEqual(["New customer: EUR 49 from org_1", "New customer: EUR 49 from org_1"]);
    await month(); await recordStripe(site, event("invoice.paid", bill(4900, "subscription_cycle"), new Date())); expect(await heard()).toEqual(["Payment: EUR 49 from org_1"]);
  });
  it("is the same where a key reads Stripe, which also hears that the trial became a customer", async () => {
    const { bill, heard, month, read, connect } = await shop(), sub = await connect(); expect(await heard()).toEqual([]);
    const pays = (made = stripe.add("/v1/invoices", bill(4900, "subscription_cycle"))) => stripe.add("/v1/events", event("invoice.paid", made, new Date()));
    sub.status = "active"; stripe.add("/v1/events", event("customer.subscription.updated", sub, new Date(), { status: "trialing" })); pays(); await read();
    expect(await heard()).toEqual(["New customer after a trial: org_1", "New customer: EUR 49 from org_1", "New customer: EUR 49 from org_1"]);
    await month(); pays(); await read(); expect(await heard()).toEqual(["Payment: EUR 49 from org_1"]);
  });
  it("is none before the first payment is here, and never when the card was empty", async () => {
    const { bill, heard, read, connect } = await shop(), sub = await connect(), turns = async (status: string, was: string) => { sub.status = status; stripe.add("/v1/events", event("customer.subscription.updated", sub, new Date(), { status: was })); await read(); };
    // When the trial ends, Stripe calls it active. An hour later it asks for the money, and tries again for two weeks.
    await turns("active", "trialing"); expect(await heard()).toEqual([]);
    await turns("past_due", "active"); expect(await heard()).toEqual([]);
    await turns("active", "past_due"); stripe.add("/v1/events", event("invoice.paid", stripe.add("/v1/invoices", bill(4900, "subscription_cycle")), new Date())); await read();
    expect(await heard()).toEqual(["New customer after a trial: org_1", "New customer: EUR 49 from org_1", "New customer: EUR 49 from org_1"]);
  });
});

describe("an alert about a word such as Paid", () => {
  it.each([
    ["paid", ["Paid: EUR 49 from org_1", "Paid: EUR 49 from org_1"]], ["renewed", ["Renewed: EUR 49 from org_1"]], ["refunded", ["Refunded: EUR 20 to org_1"]], ["trial_converted", ["Trial went on to pay: org_1"]], ["invoice_paid", ["Invoice paid: EUR 49 from org_1", "Invoice paid: EUR 49 from org_1"]], ["nothing_like_it", []],
  ])("hears of it, whatever the provider calls it: %s", async (word, said) => {
    const { bill, heard, month, read, connect } = await shop([[word, "event", { event: { event: word } }]]), sub = await connect(), all: string[] = [], tell = async (type: string, object: object, before?: object) => { stripe.add("/v1/events", event(type, object, new Date(), before)); await read(); all.push(...await heard()); };
    sub.status = "active"; await tell("customer.subscription.updated", sub, { status: "trialing" }); await tell("invoice.paid", stripe.add("/v1/invoices", bill(4900, "subscription_cycle"))); await month();
    const second = stripe.add("/v1/invoices", bill(4900, "subscription_cycle")); await tell("invoice.paid", second); const pays = stripe.add("/v1/charges", { ...charge(4900, iso(0), { currency: "eur", customer: second.customer }), payment_intent: second.payments.data[0].payment.payment_intent });
    await tell("refund.created", stripe.add("/v1/refunds", refund(pays, 2000, iso(0)))); expect(all).toEqual(said);
  });
});

describe("one payment that is told of more than once", () => {
  /** The same money, as each of them tells it: Stripe as a payment, as an invoice and as a checkout, and a shop as an order. */
  async function told() {
    const { site, buyer, trial, heard, month } = await shop(), now = new Date(Date.now() - 60_000), at = seconds(0) - 60;
    const intent = (id: string, more: object = {}) => recordStripe(site, event("payment_intent.succeeded", { id, object: "payment_intent", amount: 4900, amount_received: 4900, created: at, currency: "eur", customer: buyer.id, latest_charge: id.replace("pi", "ch"), metadata: {}, status: "succeeded", ...more }, now));
    const order = (id: number, payment: string) => { const list = nothing(), when = now.toISOString().slice(0, 19); readOrder(list, { id, status: "processing", currency: "EUR", date_created_gmt: when, date_modified_gmt: when, date_paid_gmt: when, total: "49.00", customer_id: 26, payment_method: "stripe", transaction_id: payment.replace("pi", "ch"), refunds: [], line_items: [], meta_data: [{ key: "_stripe_intent_id", value: payment }] } as any, new Map()); return save(site, "woocommerce", list, { sure: true }); };
    const checkout = (payment: string) => recordStripe(site, event("checkout.session.completed", { id: "cs_live_a1", object: "checkout.session", amount_total: 4900, client_reference_id: "org_1", created: at, currency: "eur", customer: buyer.id, invoice: null, metadata: {}, mode: "payment", payment_intent: payment, payment_status: "paid", status: "complete" }, now));
    return { who: buyer.id as string, heard, month, intent, order, checkout, invoice: (payment: string) => recordStripe(site, event("invoice.paid", invoice(trial, [{ amount: 4900, from: iso(0), to: iso(-30), price: trial.items.data[0].price }], { billing_reason: "subscription_create", currency: "eur", paid_at: now.toISOString(), payment }), now)) };
  }
  const paid = (whom: string) => [`New customer: EUR 49 from ${whom}`, `New customer: EUR 49 from ${whom}`];
  it("is one message, whichever way Stripe tells it first", async () => {
    const { who, intent, invoice, checkout, heard, month } = await told();
    await intent("pi_1"); expect(await heard()).toEqual(paid(who)); await invoice("pi_1"); expect(await heard()).toEqual([]);
    await month(); await checkout("pi_2"); expect(await heard()).toEqual(["Payment: EUR 49 from org_1"]); await intent("pi_2"); expect(await heard()).toEqual([]);
  });
  it("is one message when it turns out to be the order of a shop", async () => {
    const { who, intent, order, heard, month } = await told();
    await intent("pi_727"); expect(await heard()).toEqual(paid(who)); await order(727, "pi_727"); expect(await heard()).toEqual([]);
    await month(); await order(728, "pi_728"); expect(await heard()).toEqual(["Payment: EUR 49 from wc_26"]); await intent("pi_728"); expect(await heard()).toEqual([]);
  });
});
