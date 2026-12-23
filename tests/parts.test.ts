import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tx } from "../lib/core/db.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { forget } from "../lib/ingest/erase.ts";
import { forgetRates } from "../lib/money/rates.ts";
import { leaveOut } from "../lib/payments/owner.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, missedEvents } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { charge, customer as customer2, dispute, event as event2, FakeStripe, invoice, price, refund, session, subscription } from "./fake-stripe.ts";
import { hostedOn, inDays, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { written } from "../lib/usage/meter.ts";

beforeEach(reset);
afterAll(stop);

/* One payment, told of by up to four messages that come in any order. */

const AT = Math.floor(Date.now() / 1000) - 3 * 86_400;
let counter = 0;
const event = (type: string, object: any, at = AT) => ({ id: `evt_${++counter}`, object: "event", created: at, livemode: true, type, data: { object } });
interface World { pi(name: string, amount: number, more?: any): any; inpay(name: string, bill: string, amount: number, at?: number): any; bill(name: string, amount: number, more?: any): any; cs(name: string, payment: string, amount: number): any; back(payment: string, amount: number): any }
/** The messages about one customer, whose ids nobody else has. */
const world = (n: number): World => {
  const id = (name: string) => `${name}_${n}`, customer = id("cus");
  return {
    pi: (name, amount, more = {}) => event("payment_intent.succeeded", { id: id(name), object: "payment_intent", amount, amount_received: amount, created: AT - 9, currency: "sek", customer, latest_charge: id(`ch_${name}`), metadata: {}, status: "succeeded", ...more }, more.at ?? AT),
    inpay: (name, bill, amount, at = AT) => event("invoice_payment.paid", { id: id(`inpay_${name}_${bill}`), object: "invoice_payment", amount_paid: amount, amount_requested: amount, created: AT - 9, currency: "sek", invoice: id(bill), payment: { type: "payment_intent", payment_intent: id(name) }, status: "paid", status_transitions: { canceled_at: null, paid_at: at } }, at),
    bill: (name, amount, more = {}) => event("invoice.paid", { id: id(name), object: "invoice", amount_paid: amount, billing_reason: "subscription_cycle", created: AT - 3_600, currency: "sek", customer, metadata: {}, status: "paid", status_transitions: { paid_at: AT }, parent: { type: "subscription_details", subscription_details: { subscription: id(`sub_${name}`), metadata: {} } }, ...(more.payment ? { payment_intent: id(more.payment) } : {}) }),
    cs: (name, payment, amount) => event("checkout.session.completed", { id: id(`cs_${name}`), object: "checkout.session", amount_total: amount, currency: "sek", customer, invoice: null, metadata: {}, mode: "payment", payment_intent: id(payment), payment_status: "paid" }),
    back: (payment, amount) => event("charge.refunded", { id: id(`ch_${payment}`), object: "charge", amount_refunded: amount, currency: "sek", customer, payment_intent: id(payment) }, AT + 60),
  };
};
function* orders<T>(list: T[]): Generator<T[]> { if (list.length < 2) { yield list; return; } for (const [i, one] of list.entries()) for (const rest of orders([...list.slice(0, i), ...list.slice(i + 1)])) yield [one, ...rest]; }

const SITES = 6;
let sites: Site[] = [];
beforeEach(async () => { sites = []; for (let i = 0; i < SITES; i++) { await makeSite(`p${i}`); sites.push((await siteById(`p${i}`))!); } });
/** What is here in the end, for every order of these messages: one line for each payment, with what it was for. `share` leaves only every so many of the orders. */
async function every(messages: (it: World) => any[], share = 1): Promise<Map<string, string[]>> {
  const all = [...orders([...messages(world(0)).keys()])].filter((_, i) => i % share === 0), found = new Map<string, string[]>(), start = counter + 1_000;
  await Promise.all(sites.map(async (site, s) => {
    for (let i = s; i < all.length; i += SITES) { const told = messages(world(start + i)); for (const index of all[i]) await recordStripe(site, told[index]); }
  }));
  counter += all.length + 1_000;
  const rows = await sql("select props ->> 'customer' as who, name, coalesce(was, revenue)::float8 * 100 as amount, split_part(replace(dedupe_key, 'st:', ''), '/', 1) as bill, props ->> 'payment' as payment, props ->> 'guess' as guess, replace(props ->> 'subscription', 'st:', '') as subscription from frondsight.events where source = 'stripe'");
  for (const [i, order] of all.entries()) {
    const n = start + i, bare = (id: string | null) => id?.replace(`_${n}`, "") ?? "?", mine = rows.filter(row => row.who === `cus_${n}` || String(row.payment).endsWith(`_${n}`));
    const said = mine.map(row => `${row.name === "refund" ? "back" : row.name === "payment_received" ? "alone" : bare(row.bill)} ${row.amount} ${bare(row.payment)}${row.guess ? " guess" : ""}${row.name === "refund" && row.subscription ? ` of ${bare(row.subscription)}` : ""}${row.who ? "" : " nobody"}`).sort().join(", ");
    found.set(said, [...(found.get(said) ?? []), order.map(index => messages(world(0))[index].type.replace("payment_intent.succeeded", "pi").replace("invoice_payment.paid", "inpay")).join(" > ")]);
  }
  return found;
}
/** The one state in which every order ends. */
const only = async (...given: Parameters<typeof every>) => { const found = await every(...given); expect([...found.keys()], JSON.stringify([...found].map(([state, orders]) => [state, orders.length, orders[0]]), null, 1)).toHaveLength(1); return [...found.keys()][0]; };

describe("what several messages tell of one payment", () => {
  it("counts once, whichever comes first, and a refund finds the subscription", async () => {
    expect(await only(it => [it.pi("a", 5_000), it.inpay("a", "in1", 5_000), it.bill("in1", 5_000), it.back("a", 2_000)])).toBe("back -2000 a of sub_in1, in1 5000 a");
    expect(await only(it => [it.inpay("a", "in1", 5_000), it.bill("in1", 5_000), it.back("a", 5_000)])).toBe("back -5000 a of sub_in1, in1 5000 a");
    // Older versions of Stripe's interface name the payment on the invoice, and the invoice on the payment.
    expect(await only(it => [it.pi("a", 5_000, { invoice: `in1_${it.bill("in1", 0).data.object.id.split("_")[1]}` }), it.bill("in1", 5_000, { payment: "a" }), it.back("a", 2_000)])).toBe("back -2000 a of sub_in1, in1 5000 a");
    expect(await only(it => [it.pi("a", 5_000), it.cs("x", "a", 5_000), it.back("a", 2_000)])).toBe("back -2000 a, cs_x 5000 a");
    expect(await only(it => [it.pi("a", 5_000), it.back("a", 5_000)])).toBe("alone 5000 a, back -5000 a");
  });
  it("takes off each refund once, whichever comes first, also when Stripe leaves out what it was before", async () => {
    const back = (it: World, total: number, before?: number) => ({ ...it.back("a", total), data: { object: it.back("a", total).data.object, ...(before === undefined ? {} : { previous_attributes: { amount_refunded: before } }) } }), sum = (state: string) => state.split(", ").reduce((all, line) => all + (line.startsWith("back") ? Number(line.split(" ")[1]) : 0), 0);
    expect(await only(it => [it.pi("a", 5_000), back(it, 1_000, 0), back(it, 2_500, 1_000), back(it, 5_000, 2_500)])).toBe("alone 5000 a, back -1000 a, back -1500 a, back -2500 a");
    for (const messages of [(it: World) => [back(it, 1_000), back(it, 2_500), back(it, 5_000)], (it: World) => [back(it, 1_000, 0), back(it, 2_500), back(it, 5_000, 2_500)]]) for (const state of (await every(messages)).keys()) expect(sum(state)).toBe(-5_000);
    // One that failed says nothing of itself. The next one begins at the same place, and is not taken off a second time.
    expect(sum(await only(it => [back(it, 2_000, 0), back(it, 2_000, 0), back(it, 5_000, 2_000)]))).toBe(-5_000);
  }, 60_000);
  it("counts once where nobody says which payment was for which invoice, and says that this is only likely", async () => {
    expect(await only(it => [it.pi("a", 5_000), it.bill("in1", 5_000), it.back("a", 2_000)])).toBe("back -2000 a of sub_in1, in1 5000 a guess");
    expect(await only(it => [it.bill("in1", 5_000)])).toBe("in1 5000 ?");
  });
  it("tells two invoices of one customer apart that are paid at the same moment with the same amount", async () => {
    expect(await only(it => [it.pi("a", 5_000), it.inpay("a", "in1", 5_000), it.bill("in1", 5_000), it.pi("b", 5_000), it.inpay("b", "in2", 5_000), it.bill("in2", 5_000)])).toBe("in1 5000 a, in2 5000 b");
    // Without the links it can be the other way round, but it is never one more or one less.
    for (const state of (await every(it => [it.pi("a", 5_000), it.bill("in1", 5_000), it.pi("b", 5_000), it.bill("in2", 5_000)])).keys()) expect(["in1 5000 a guess, in2 5000 b guess", "in1 5000 b guess, in2 5000 a guess"]).toContain(state);
  }, 60_000);
  it("keeps a sale beside an invoice over the same amount", async () => {
    // What went back of the sale says nothing of a subscription, also when it was taken for its payment in between.
    expect(await only(it => [it.pi("a", 5_000), it.pi("b", 5_000), it.inpay("b", "in1", 5_000), it.bill("in1", 5_000), it.back("a", 1_000)])).toBe("alone 5000 a, back -1000 a, in1 5000 b");
    expect(await only(it => [it.pi("a", 5_000), it.cs("x", "a", 5_000), it.pi("b", 5_000), it.inpay("b", "in1", 5_000), it.bill("in1", 5_000)])).toBe("cs_x 5000 a, in1 5000 b");
    expect(await only(it => [it.pi("a", 5_000), it.cs("x", "a", 5_000), it.pi("b", 5_000), it.bill("in1", 5_000)])).toBe("cs_x 5000 a, in1 5000 b guess");
    for (const state of (await every(it => [it.pi("a", 5_000), it.pi("b", 5_000), it.bill("in1", 5_000)])).keys()) expect(["alone 5000 a, in1 5000 b guess", "alone 5000 b, in1 5000 a guess"]).toContain(state);
  }, 60_000);
  it("puts an invoice together that was paid in parts, on different days", async () => {
    const parts = (it: World) => [it.pi("a", 6_000, { at: AT - 86_400 }), it.inpay("a", "in1", 6_000, AT - 86_400), it.pi("b", 4_000), it.inpay("b", "in1", 4_000), it.bill("in1", 10_000)];
    expect(await only(parts)).toBe("in1 4000 b, in1 6000 a"); expect(await sql("select distinct (extract(epoch from ts))::int - $1::int as at, coalesce(was, revenue)::float8 as amount from frondsight.events order by 1", [AT])).toEqual([{ at: -86_400, amount: 60 }, { at: 0, amount: 40 }]);
    // One of the same amount, at the same time and of the same customer, that has nothing to do with it.
    expect(await only(it => [...parts(it), it.pi("c", 10_000)], 5)).toBe("alone 10000 c, in1 4000 b, in1 6000 a");
    expect(await only(it => [it.inpay("a", "in1", 6_000), it.inpay("b", "in1", 4_000), it.bill("in1", 10_000)])).toBe("in1 4000 b, in1 6000 a");
  }, 60_000);
  it("counts one payment that was for two invoices as much as it was", async () => {
    for (const state of (await every(it => [it.pi("a", 10_000), it.inpay("a", "in1", 6_000), it.inpay("a", "in2", 4_000), it.bill("in1", 6_000), it.bill("in2", 4_000)])).keys()) expect(state.replace(/ (a|\?)(?=,|$)/g, "")).toBe("in1 6000, in2 4000");
  }, 60_000);
});

it("names the events that a webhook misses, once payments have come in without them", async () => {
  // A sign of life is written down once in ten seconds, also when the site was made anew in between. So these have names that no other test uses.
  const [one, two, three] = await Promise.all(["heard1", "heard2", "heard3"].map(async id => { await makeSite(id); return (await siteById(id))!; })), heard = (site: Site, missed: string[]) => vi.waitFor(async () => expect(await missedEvents(site.id)).toEqual(missed), 5_000);
  expect(await missedEvents(one.id)).toEqual([]); const it = world(1), other = world(2), old = world(3);
  await recordStripe(one, it.cs("x", "a", 5_000)); await heard(one, ["payment_intent.succeeded"]); await recordStripe(one, it.bill("in1", 5_000)); await heard(one, ["payment_intent.succeeded", "invoice_payment.paid"]);
  await recordStripe(one, it.pi("b", 5_000)); await heard(one, ["invoice_payment.paid"]); await recordStripe(one, it.inpay("b", "in1", 5_000)); await heard(one, []);
  // A webhook that sends all of them is never asked for more. An older version of Stripe's interface names the payment of an invoice itself.
  for (const message of [other.pi("a", 5_000), other.inpay("a", "in1", 5_000), other.bill("in1", 5_000)]) await recordStripe(two, message); await heard(two, []);
  await recordStripe(three, old.bill("in1", 5_000, { payment: "a" })); await heard(three, ["payment_intent.succeeded"]);
  // What came in just now can still be followed by the rest.
  await sql("update frondsight.events set ts = now() where site_id = $1", [three.id]); await heard(three, []);
});

/* A whole shop: what its webhook tells in any order, and what the key says about the same. */

const DAY = 86_400, iso = (at: number) => new Date(at * 1000).toISOString();
/** Every way in which money comes in and goes back, in two currencies, and all that a webhook tells of it. */
function shopFor(stripe: FakeStripe) {
  const told: any[] = [], tell = (type: string, object: any, at: number, before?: any) => told.push(event2(type, object, at * 1000, before)), monthly = price(5_000), yearly = price(90_000, { recurring: { interval: "year" } }), start = AT - 95 * DAY;
  const [ann, bo, eve, kim] = [0, 1, 2, 3].map(day => stripe.add("/v1/customers", customer2(iso(start - DAY + day), {}))), plan = (whose: any, of: any, at: number, more = {}) => stripe.add("/v1/subscriptions", subscription(whose, [[of]], iso(at), more));
  /** A payment, with the charge that Stripe lists. */
  const paid = (amount: number, at: number, whose: any, more: any = {}) => {
    const made = stripe.add("/v1/charges", charge(amount, iso(at), { customer: whose?.id ?? null, ...more }));
    tell("payment_intent.succeeded", { id: made.payment_intent, object: "payment_intent", amount, amount_received: amount, created: at - 9, currency: made.currency, customer: made.customer, latest_charge: made.id, metadata: made.metadata, status: "succeeded" }, at);
    return made;
  };
  const billed = (of: any, amount: number, at: number, why: string, parts: [number, number][] = [[amount, at]], currency = "sek") => {
    const whose = { id: of.customer }, payments = amount ? parts.map(([part, when]) => ({ part, when, by: paid(part, when, whose, { currency }).payment_intent as string })) : [], end = at + 30 * DAY;
    const made = stripe.add("/v1/invoices", invoice({ ...of, currency }, [{ amount, from: iso(at), to: iso(end), price: of.items.data[0].price }], { billing_reason: why, paid_at: iso(at) })), { payments: _hidden, ...seen } = made;
    made.payments.data = payments.map(({ part, when, by }) => ({ id: `inpay_${by}`, object: "invoice_payment", amount_paid: part, amount_requested: part, created: when, currency, invoice: made.id, is_default: true, status: "paid", payment: { type: "payment_intent", payment_intent: by }, status_transitions: { canceled_at: null, paid_at: when } }));
    for (const part of made.payments.data) tell("invoice_payment.paid", part, part.status_transitions.paid_at);
    tell("invoice.paid", seen, at); return made;
  };
  const gave = (made: any, amount: number, at: number) => { const before = made.amount_refunded; made.amount_refunded += amount; stripe.add("/v1/refunds", refund(made, amount, iso(at))); tell("charge.refunded", made, at, { amount_refunded: before }); };
  const chargeOf = (bill: any, part = 0) => stripe.lists.get("/v1/charges")!.find(made => made.payment_intent === bill.payments.data[part].payment.payment_intent);
  // Two months of one subscription. Part of the second one goes back, in two steps.
  const one = plan(ann, monthly, start); billed(one, 5_000, start, "subscription_create"); const second = billed(one, 5_000, start + 31 * DAY, "subscription_cycle"); gave(chargeOf(second), 1_500, start + 32 * DAY); gave(chargeOf(second), 500, start + 33 * DAY);
  // A trial, and then a year that is paid in two parts, of which a bank takes one back.
  const two = plan(bo, yearly, start + DAY, { trial_start: start + DAY, trial_end: start + 15 * DAY }); billed(two, 0, start + DAY, "subscription_create");
  const year = billed(two, 90_000, start + 17 * DAY, "subscription_cycle", [[60_000, start + 15 * DAY], [30_000, start + 17 * DAY]]), lost = dispute(chargeOf(year, 1), 30_000, iso(start + 40 * DAY)); stripe.add("/v1/disputes", lost); tell("charge.dispute.closed", lost, start + 60 * DAY);
  // Two subscriptions of one customer that are paid at the same moment, a form of one's own beside them with the same amount, and one that goes back.
  for (const of of [plan(eve, monthly, start + 2 * DAY), plan(eve, monthly, start + 2 * DAY)]) billed(of, 5_000, start + 2 * DAY, "subscription_create");
  const form = paid(5_000, start + 2 * DAY, eve); gave(form, 5_000, start + 5 * DAY); const won = dispute(paid(7_700, start + 6 * DAY, eve), 7_700, iso(start + 7 * DAY), { status: "won" }); stripe.add("/v1/disputes", won); tell("charge.dispute.closed", won, start + 50 * DAY);
  // Euros, a checkout with a customer, one of a guest, and a guest with a form.
  billed(plan(kim, monthly, start + 3 * DAY), 4_900, start + 3 * DAY, "subscription_create", undefined, "eur");
  for (const whose of [kim, null]) { const made = paid(12_000, start + 8 * DAY, whose), sold = stripe.add("/v1/checkout/sessions", session(iso(start + 8 * DAY - 60), { amount_total: 12_000, customer: whose?.id ?? null, payment_intent: made.payment_intent, client_reference_id: whose ? "a1" : null })); tell("checkout.session.completed", sold, start + 8 * DAY); if (!whose) gave(made, 2_000, start + 9 * DAY); }
  paid(3_300, start + 10 * DAY, null, { metadata: { order: "7" } });
  return told;
}
/** The same mixture every time, or a failure could never be looked at. */
function mixed<T>(list: T[], seed: number): T[] { const out = [...list]; let state = seed * 7_919 + 1; for (let i = out.length - 1; i > 0; i--) { state = (state * 48_271) % 2_147_483_647; const j = state % (i + 1); [out[i], out[j]] = [out[j], out[i]]; } return out; }

describe("a shop with a webhook, and later a key", () => {
  const KEY = "rk_live_working1234567890", quick = (key: string) => stripeClient(key, async () => {}); let stripe: FakeStripe;
  beforeEach(async () => { stripe = new FakeStripe(); process.env.STRIPE_API_URL = await stripe.start(); }); afterEach(async () => { await stripe.stop(); delete process.env.STRIPE_API_URL; });
  const rows = (site: string) => sql("select dedupe_key as key, name, ts, account_id as who, revenue, currency, was, was_currency, props from frondsight.events where site_id = $1 and revenue is not null order by dedupe_key", [site]);
  /** What came in and went back, by payment, and what it was for. The key of a refund is another one, because a webhook never says it. */
  const sums = async (site: string) => (await sql("select coalesce(props ->> 'payment', dedupe_key) as payment, currency, props ->> 'customer' as customer, props ->> 'subscription' as subscription, sum(revenue) filter (where name <> 'refund') as paid, sum(revenue) filter (where name = 'refund') as back, string_agg(distinct props ->> 'reason', ',') as reason, min(name) filter (where name <> 'refund') as name from frondsight.events where site_id = $1 and revenue is not null group by 1, 2, 3, 4 order by 1, 2, 3, 4", [site]));

  it("counts the same as the key, in any order, and leaves nothing behind once the key has read it all", async () => {
    const told = shopFor(stripe); expect(told.length).toBe(34);
    await connectStripe("p0", KEY, quick); await readStripe("p0", { client: quick }); const right = await rows("p0"), sum = await sums("p0"); expect(right.length).toBe(17); expect(sum.reduce((all, row) => all + (row.currency === "SEK" ? Number(row.paid ?? 0) + Number(row.back ?? 0) : 0), 0)).toBe(50 + 50 - 20 + 900 - 300 + 100 + 50 - 50 + 77 + 240 - 20 + 33);
    await Promise.all(sites.slice(1).map(async (site, s) => {
      for (const seed of [s, s + 10, s + 20]) {
        await sql("delete from frondsight.stripe_connections where site_id = $1", [site.id]); for (const table of ["events", "stripe_customers", "accounts", "subscriptions"]) await sql(`delete from frondsight.${table} where site_id = $1`, [site.id]);
        // A dispute is told of weeks after its payment. One about a payment that nobody knows of was left out with it.
        const late = (message: any) => message.type.startsWith("charge.dispute."); for (const message of [...mixed(told.filter(message => !late(message)), seed), ...told.filter(late)]) await recordStripe(site, message);
        // Which payment was the first one of a subscription only the past can say for sure.
        const bare = (list: any[]) => list.map(({ reason, ...row }) => row); expect(bare(await sums(site.id)), `seed ${seed}`).toEqual(bare(sum));
        await connectStripe(site.id, KEY, quick); await readStripe(site.id, { client: quick }); expect(await rows(site.id), `seed ${seed}`).toEqual(right);
        // Whatever comes again afterwards changes nothing.
        for (const message of mixed(told, seed + 5).slice(0, 12)) await recordStripe(site, message); expect(await rows(site.id), `seed ${seed}`).toEqual(right);
      }
    }));
  }, 240_000);

  it("never counts more than there was, whichever messages are ticked, and all of it comes right with the key", async () => {
    const told = shopFor(stripe), types = ["payment_intent.succeeded", "invoice_payment.paid", "invoice.paid", "checkout.session.completed", "charge.refunded", "charge.dispute.closed"];
    await connectStripe("p0", KEY, quick); await readStripe("p0", { client: quick }); const right = await rows("p0"), whole = new Map((await sums("p0")).map(row => [row.payment, row])), ways = Array.from({ length: 2 ** types.length }, (_, i) => types.filter((_, bit) => i & (1 << bit))).filter(way => way.length);
    await Promise.all(sites.slice(1).map(async (site, s) => {
      for (let i = s; i < ways.length; i += sites.length - 1) {
        const ticked = new Set(ways[i]), name = `${[...ticked].join()} ${i}`; await sql("delete from frondsight.stripe_connections where site_id = $1", [site.id]); for (const table of ["events", "stripe_customers", "accounts", "subscriptions"]) await sql(`delete from frondsight.${table} where site_id = $1`, [site.id]);
        for (const message of mixed(told.filter(({ type }) => ticked.has(type)), i)) await recordStripe(site, message);
        const paid = (await sql("select coalesce(sum(coalesce(was, revenue)), 0) as sum from frondsight.events where site_id = $1 and name <> 'refund' and currency = 'SEK'", [site.id]))[0].sum, invoices = 50 + 50 + 900 + 100, sales = 240, forms = 50 + 77 + 33;
        expect(Number(paid), name).toBe(ticked.has("payment_intent.succeeded") ? invoices + sales + forms : (ticked.has("invoice.paid") || ticked.has("invoice_payment.paid") ? invoices : 0) + (ticked.has("checkout.session.completed") ? sales : 0));
        for (const row of await sums(site.id)) if (whole.has(row.payment)) expect(Number(row.back ?? 0), `${name} ${row.payment}`).toBeGreaterThanOrEqual(Number(whole.get(row.payment)!.back ?? 0));
        if (i % 7 === s % 7) { await connectStripe(site.id, KEY, quick); await readStripe(site.id, { client: quick }); expect(await rows(site.id), name).toEqual(right); }
      }
    }));
  }, 240_000);
});

describe("the same on the service, where every row counts", () => {
  let off: () => void, workspace: string, site: Site;
  const asked = () => { (globalThis as any).__frondsightMeter.seen.clear(); (globalThis as any).__frondsightStandings?.clear(); };
  beforeEach(async () => { off = hostedOn(); workspace = await workspaceIn("active", { created_at: inDays(-200) }); await makeSite("h1", { workspace_id: workspace }); site = (await siteById("h1"))!; asked(); });
  afterEach(async () => { try { await expectCounted(workspace); } finally { off(); } });
  const lines = () => sql("select id::text, dedupe_key as key, name, revenue, props from frondsight.events where site_id = 'h1' order by dedupe_key"), refused = async () => (await written(true), Number((await sql("select coalesce(sum(refused), 0) as n from frondsight.usage where workspace_id = $1", [workspace]))[0].n));
  const fill = async (events = 1e9) => { await written(true); await sql("insert into frondsight.usage as u (workspace_id, day, events) values ($1, $2, $3) on conflict (workspace_id, day) do update set events = u.events + excluded.events", [workspace, iso(AT).slice(0, 10), events]); asked(); };

  it("keeps the row of a payment that turns into an invoice or a checkout, so nobody is told of it twice", async () => {
    const it = world(1); await recordStripe(site, it.pi("a", 5_000)); const [{ id }] = await lines(); expect(await lines()).toMatchObject([{ name: "payment_received", key: "st:a_1" }]);
    await recordStripe(site, it.inpay("a", "in1", 5_000)); expect(await lines()).toMatchObject([{ id, name: "payment_received", props: { invoice: "in1_1" } }]); await recordStripe(site, it.bill("in1", 5_000)); expect(await lines()).toMatchObject([{ id, name: "invoice_paid", key: "st:in1_1", props: { payment: "a_1", reason: "renewal" } }]);
    const other = world(2); await recordStripe(site, other.pi("a", 7_000)); const [, { id: second }] = await sql("select id::text from frondsight.events order by id"); await recordStripe(site, other.cs("x", "a", 7_000)); expect((await lines()).find(line => line.name === "checkout_paid")).toMatchObject({ id: second, key: "st:cs_x_2" });
    // In parts, the ones that were told of stay what they were as well.
    const parts = world(3); await recordStripe(site, parts.pi("a", 6_000, { at: AT - DAY })); const first = (await lines()).find(line => line.key === "st:a_3")!.id; for (const message of [parts.inpay("a", "in1", 6_000, AT - DAY), parts.bill("in1", 10_000), parts.pi("b", 4_000), parts.inpay("b", "in1", 4_000)]) await recordStripe(site, message);
    expect((await lines()).filter(line => line.key.startsWith("st:in1_3")).map(line => [line.id === first, Number(line.revenue), line.props.payment])).toEqual([[true, 60, "a_3"], [false, 40, "b_3"]]);
  });
  it("counts once when everything is told at the same moment, and when all of it comes twice", async () => {
    await Promise.all(Array.from({ length: 12 }, async (_, n) => { const it = world(n + 1), all = [it.pi("a", 5_000), it.inpay("a", "in1", 5_000), it.bill("in1", 5_000), it.back("a", 1_000), it.pi("b", 900), it.cs("x", "b", 900)]; await Promise.all([...all, ...all].map(message => recordStripe(site, message))); }));
    expect(await sql("select name, count(*), sum(revenue)::float8 as sum from frondsight.events group by 1 order by 1")).toEqual([{ name: "checkout_paid", count: 12, sum: 108 }, { name: "invoice_paid", count: 12, sum: 600 }, { name: "refund", count: 12, sum: -120 }]);
  }, 60_000);
  it("keeps out who was erased, and a payment that somebody left out for good, whichever message comes first", async () => {
    const all = [...orders([0, 1, 2, 3])]; await tx(async db => { await forget(db, "h1", "customer", all.map((_, n) => `cus_${n + 1}`)); await leaveOut(db, "h1", all.flatMap((_, n) => [`st:in1_${n + 101}`, `st:a_${n + 101}`])); });
    for (const [n, order] of all.entries()) for (const it of [world(n + 1), world(n + 101)]) { const messages = [it.pi("a", 5_000), it.inpay("a", "in1", 5_000), it.bill("in1", 5_000), it.back("a", 2_000)]; for (const index of order) await recordStripe(site, messages[index]); }
    expect(await lines()).toEqual([]);
    // Somebody left out the invoice, and nobody has said yet by which payment it was paid.
    const it = world(300); await tx(db => leaveOut(db, "h1", ["st:in1_300"])); for (const message of [it.bill("in1", 5_000), it.inpay("a", "in1", 5_000), it.pi("a", 5_000), it.back("a", 2_000), it.pi("b", 800)]) await recordStripe(site, message); expect(await lines()).toMatchObject([{ key: "st:b_300" }]);
  }, 60_000);
  it("counts once what a full month had to leave out, and still turns what is there into what it was for", async () => {
    const before = world(1); await recordStripe(site, before.pi("a", 5_000)); await sql("insert into frondsight.signals (site_id, kind, detail) values ('h1', 'stripe_live', 'payment_intent.succeeded') on conflict do nothing"); await fill(); const [{ id }] = await lines();
    for (const [n, order] of [...orders([0, 1, 2])].entries()) { const it = world(n + 2), messages = [it.pi("a", 5_000), it.inpay("a", "in1", 5_000), it.bill("in1", 5_000)]; for (const index of order) expect(await recordStripe(site, messages[index])).toBe("refused"); expect(await refused()).toBe(n + 1); }
    for (const message of [before.inpay("a", "in1", 5_000), before.bill("in1", 5_000)]) expect(await recordStripe(site, message)).toBe("recorded"); expect(await lines()).toMatchObject([{ id, key: "st:in1_1", props: { payment: "a_1", subscription: "st:sub_in1_1" } }]); expect(await refused()).toBe(6);
    await fill(-1e9);
    // A webhook that does not tell of payments by themselves counts its invoices.
    await sql("delete from frondsight.signals"); await fill(); await recordStripe(site, world(20).bill("in1", 5_000)); expect(await refused()).toBe(7); await fill(-1e9);
  }, 60_000);
  it("counts in the currency of the site, and never takes euros for the same amount in kronor", async () => {
    forgetRates(); await sql("insert into frondsight.rates (day, currency, rate) values ($1, 'SEK', 11)", [iso(AT - 2 * DAY).slice(0, 10)]); await sql("update frondsight.sites set convert = true where id = 'h1'"); forgetSite("h1"); site = (await siteById("h1"))!;
    const it = world(1), euros = (message: any) => { message.data.object.currency = "eur"; return message; };
    for (const message of [euros(it.pi("a", 5_000)), it.bill("in1", 5_000), it.pi("b", 5_000), euros(it.bill("in2", 5_000)), it.back("b", 5_000), euros(it.back("a", 5_000))]) await recordStripe(site, message);
    expect((await sql("select props ->> 'payment' as payment, name, revenue::float8, currency, was::float8, was_currency from frondsight.events order by 1, 2"))).toEqual([
      { payment: "a_1", name: "invoice_paid", revenue: 550, currency: "SEK", was: 50, was_currency: "EUR" }, { payment: "a_1", name: "refund", revenue: -550, currency: "SEK", was: -50, was_currency: "EUR" },
      { payment: "b_1", name: "invoice_paid", revenue: 50, currency: "SEK", was: null, was_currency: null }, { payment: "b_1", name: "refund", revenue: -50, currency: "SEK", was: null, was_currency: null }]);
  });
});
