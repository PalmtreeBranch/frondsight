import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { siteById } from "../lib/core/sites.ts";
import type { Outside } from "../lib/core/outside.ts";
import { settlePlanned } from "../lib/ingest/subscriptions.ts";
import { providerBy } from "../lib/payments/all.ts";
import { settlePage, turn } from "../lib/payments/keep.ts";
import type { Other } from "../lib/payments/types.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { storing } from "../lib/usage/meter.ts";
import { example, FAKES } from "./fake-providers.ts";
import { customer, event, FakeStripe, invoice, price, subscription } from "./fake-stripe.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/*
 * What becomes of a trial, as each provider tells it in its own words. Only one that somebody paid for has won a customer: a funnel,
 * an alert and the figures of Revenue go by that. A provider calls a subscription active before the first payment was tried, calls it late
 * for weeks after the card was empty, or tells an end some minutes after that of the trial. Each story is told twice: to somebody who
 * is connected all the time, and to somebody who connects later and finds all of it in the past.
 */

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, /** It began, and the trial is over. */ S = Date.parse("2026-10-14T08:00:00Z"), T = S + 14 * DAY, NOW = Date.parse("2026-12-20T12:00:00Z");
/** When it was called off, and whether it ran on until the end of its period, when it was over, since when a bill is open, and each payment: the day it was due and the day it came. */
interface Story { canceled?: number; leaves?: boolean; ended?: number; late?: number; paid?: [due: number, came: number][] }
const iso = (at: number) => new Date(at).toISOString(), gmt = (at: number) => iso(at).slice(0, 19), unix = (at: number) => Math.floor(at / 1000), month = (at: number, n = 1) => { const day = new Date(at); day.setUTCMonth(day.getUTCMonth() + n); return day.getTime(); };
const uuid = (kind: number, number: number) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(number).padStart(12, "0")}`;

let shop: any, workspace: string, off: () => void;
async function begin() {
  await reset(); workspace = await workspaceIn("active", { created_at: new Date(NOW - 800 * DAY), trial_ends_at: new Date(NOW - 780 * DAY) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" });
}
beforeEach(async () => { off = hostedOn(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shop.instead?.(url) ?? "http://127.0.0.1:9", wait: async () => {} }; await begin(); });
afterEach(async () => { vi.useRealTimers(); off(); await shop?.stop(); delete process.env.STRIPE_API_URL; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

/** How it stands at this moment. */
function at(story: Story, now: number) {
  const { canceled = Infinity, leaves = false, ended = Infinity, late = Infinity, paid = [] } = story, came = paid.filter(([, at]) => at <= now), last = came.at(-1), over = ended <= now, trial = now < T, owes = !over && late <= now && !came.length;
  return { gone: canceled <= now, leaves: canceled <= now && leaves && !over, over, trial, owes, came, from: last ? last[0] : now >= T && !(canceled < T) ? T : S, until: last ? month(last[0]) : now >= T && !(canceled < T) ? month(T) : T, changed: Math.max(S, ...[canceled, ended, late, T, ...paid.map(([, at]) => at)].filter(at => at <= now)), canceled, ended };
}
type Shop = Exclude<Other, "shopify">;
/** Each shop as it stands then, in the words of its provider. */
const SHOPS: Record<Shop, (story: Story, now: number) => void> = {
  polar(story, now) {
    const is = at(story, now), product = { id: uuid(3, 1), name: "Pro", organization_id: shop.organization, metadata: {} }, buyer = { id: uuid(2, 1), metadata: {}, external_id: null };
    shop.subscriptions = [{ id: uuid(5, 1), created_at: iso(S), modified_at: iso(is.changed), status: is.over ? "canceled" : is.trial ? "trialing" : is.owes ? "past_due" : "active", amount: 2900, currency: "eur", recurring_interval: "month", recurring_interval_count: 1, current_period_start: iso(is.from), current_period_end: iso(is.until), trial_start: iso(S), trial_end: iso(T), cancel_at_period_end: is.leaves, canceled_at: is.gone ? iso(is.canceled) : is.over ? iso(is.ended) : null, started_at: iso(S), ends_at: is.leaves ? iso(is.until) : null, ended_at: is.over ? iso(is.ended) : null, customer_id: buyer.id, product_id: product.id, checkout_id: uuid(4, 1), metadata: {}, customer: buyer, product, discount: null, discount_id: null, prices: [{ amount_type: "fixed", price_amount: 2900, tax_behavior: "exclusive" }], meters: [], pending_update: null, seats: null, paused_at: null }];
    const order = (n: number, due: number, came: number, amount: number, reason: string, until: number) => ({ id: uuid(1, n), created_at: iso(due), modified_at: iso(came), status: "paid", paid: true, subtotal_amount: amount, discount_amount: 0, net_amount: amount, tax_amount: 0, total_amount: amount, applied_balance_amount: 0, refunded_amount: 0, refunded_tax_amount: 0, currency: "eur", billing_reason: reason, customer_id: buyer.id, product_id: product.id, subscription_id: uuid(5, 1), checkout_id: uuid(4, 1), metadata: {}, customer: buyer, product, discount: null, discount_id: null, subscription: { metadata: {}, trial_start: iso(S) }, items: [{ label: "Pro", amount, tax_amount: 0, proration: false, start_timestamp: iso(due), end_timestamp: iso(until) }] });
    shop.orders = [order(1, S, S, 0, "subscription_create", T), ...is.came.map(([due, came], index) => order(2 + index, due, came, 2900, "subscription_cycle", month(due))), ...(is.owes ? [{ ...order(99, T, T, 2900, "subscription_cycle", month(T)), status: "pending", paid: false }] : [])];
  },
  paddle(story, now) {
    const is = at(story, now), sub = example("paddle")["subscription.trialing"].data, price = { ...sub.items[0].price, unit_price: { amount: "2900", currency_code: "EUR" }, unit_price_overrides: [] };
    Object.assign(sub, { status: is.over ? "canceled" : is.trial ? "trialing" : is.owes ? "past_due" : "active", created_at: iso(S), started_at: iso(S), updated_at: iso(is.changed), currency_code: "EUR", first_billed_at: is.came.length ? iso(is.came[0][0]) : null, next_billed_at: is.over || is.leaves ? null : iso(is.until), canceled_at: is.over ? iso(is.ended) : null, scheduled_change: is.leaves ? { action: "cancel", effective_at: iso(is.until), resume_at: null } : null, current_billing_period: is.over ? null : { starts_at: iso(is.from), ends_at: iso(is.until) } });
    Object.assign(sub.items[0], { price, quantity: 1, created_at: iso(S), updated_at: iso(S), trial_dates: { starts_at: iso(S), ends_at: iso(T) }, next_billed_at: null, previously_billed_at: null }); shop.subscriptions = [sub];
    const bill = (n: number, due: number, came: number, amount: number, origin: string, until: number) => { shop.sold(n, came); const one = shop.transactions.pop(), totals = { subtotal: String(amount), tax: "0", discount: "0", total: String(amount) }; return { ...one, customer_id: sub.customer_id, origin, subscription_id: sub.id, billing_period: { starts_at: iso(due), ends_at: iso(until) }, items: [{ price, quantity: 1, proration: null }], details: { totals: { ...totals, grand_total: String(amount), fee: "0", credit: "0", balance: "0", currency_code: "EUR" }, line_items: [{ id: "txnitm_01", price_id: price.id, quantity: 1, totals, product: sub.items[0].product, proration: null }] }, payments: amount ? one.payments : [] }; };
    shop.transactions = []; shop.transactions = [bill(1, S, S, 0, "web", T), ...is.came.map(([due, came], index) => bill(2 + index, due, came, 2900, "subscription_recurring", month(due))), ...(is.owes ? [{ ...bill(99, T, T, 2900, "subscription_recurring", month(T)), status: "past_due", payments: [] }] : [])];
  },
  // It never says that somebody is on a trial, and tells no bill over nothing.
  dodo(story, now) {
    const is = at(story, now), [sub] = example("dodo")["subscriptions-list-made-up"].items, [money] = example("dodo")["payments-list-made-up"].items;
    shop.subscriptions = [{ ...sub, metadata: {}, created_at: iso(S), trial_period_days: 14, status: is.over ? "cancelled" : is.owes ? "on_hold" : "active", previous_billing_date: iso(is.came.at(-1)?.[0] ?? S), next_billing_date: iso(is.came.length ? is.until : T), cancel_at_next_billing_date: is.leaves, cancelled_at: is.over ? iso(is.ended) : null, recurring_pre_tax_amount: 2900 }];
    const paid = (id: string, due: number, came: number, more: object = {}) => ({ ...money, metadata: {}, payment_id: id, created_at: iso(came), total_amount: 2900, charge_type: "renewal", refund_status: null, subscription_id: sub.subscription_id, subscription_ids: [sub.subscription_id], customer: sub.customer, service_periods: [{ subscription_id: sub.subscription_id, starts_at: iso(due), ends_at: iso(month(due)), proration_factor: "1" }], ...more });
    shop.payments = [...is.came.map(([due, came], index) => paid(`pay_${index}`, due, came)), ...(is.owes ? [paid("pay_no", T, T, { status: "failed" })] : [])];
  },
  // Once it is called off, nothing says that it is on a trial. The period that runs is still the one of the trial, also while the first payment fails.
  creem(story, now) {
    const is = at(story, now), sub = example("creem")["subscriptions-list-made-up"].items[0], money = example("creem")["transactions-list-made-up"].items.at(-1), first = !is.came.length;
    const paid = (id: string, due: number, came: number, more: object = {}) => ({ ...money, id, amount: 2900, amount_paid: 2900, tax_amount: 0, order: id.replace("tran", "ord"), subscription: sub.id, customer: sub.customer.id, period_start: due, period_end: month(due), created_at: came, ...more }), came = is.came.map(([due, came], index) => paid(`tran_${index}`, due, came));
    shop.transactions = [...came, ...(is.owes ? [paid("tran_no", T, T, { status: "declined", amount_paid: 0 })] : [])];
    shop.subscriptions = [{ ...sub, product: { ...sub.product, price: 2900 }, metadata: {}, status: is.over ? "canceled" : is.leaves ? "scheduled_cancel" : is.trial ? "trialing" : is.owes ? "past_due" : "active", created_at: iso(S), updated_at: iso(is.changed), current_period_start_date: iso(first ? S : is.from), current_period_end_date: iso(first ? T : is.until), canceled_at: is.gone ? iso(is.canceled) : is.over ? iso(is.ended) : null, next_transaction_date: iso(is.until), last_transaction: came.at(-1) ?? null }];
  },
  // A trial is active over there, and one that was not paid is on hold for as long as nobody does anything.
  woocommerce(story, now) {
    const is = at(story, now), sub = example("woocommerce").subscription, lines = [{ id: 1, name: "Pro", product_id: 7, variation_id: 0, quantity: 1, total: "29.00", total_tax: "0.00", meta_data: [] }];
    shop.subscriptions = [{ ...sub, meta_data: [], line_items: lines, currency: "EUR", total: "29.00", total_tax: "0.00", status: is.over ? "cancelled" : is.leaves ? "pending-cancel" : is.owes ? "on-hold" : "active", date_created_gmt: gmt(S), date_modified_gmt: gmt(is.changed), start_date_gmt: gmt(S), trial_end_date_gmt: gmt(T), billing_period: "month", billing_interval: "1", cancelled_date_gmt: is.gone ? gmt(is.canceled) : is.over ? gmt(is.ended) : "", end_date_gmt: is.over ? gmt(is.ended) : is.leaves ? gmt(is.until) : "" }];
    const order = (id: number, came: number, total: string, meta: any[]) => { shop.sold(id, came); const one = shop.orders.pop(); return { ...one, id, customer_id: 1, total, total_tax: "0.00", line_items: lines.map(line => ({ ...line, total })), payment_method: "bacs", transaction_id: "", meta_data: meta }; };
    const renewal = [{ id: 9, key: "_subscription_renewal", value: String(sub.id) }];
    shop.orders = []; shop.orders = [order(1299, S, "0.00", []), ...is.came.map(([, came], index) => order(1400 + index, came, "29.00", renewal)), ...(is.owes ? [{ ...order(1499, T, "29.00", renewal), status: "failed", date_paid: null, date_paid_gmt: null }] : [])];
  },
};
async function follow(provider: Shop, story: Story, times: number[]) {
  const site = (await siteById("s1"))!, reader = providerBy(provider)!, woo = provider === "woocommerce", settings: Record<string, string> = woo ? { shop: shop.shop } : {}, link = { key: woo ? `${shop.key}:${shop.secret}` : shop.key, secret: null, settings, test: false };
  let place: string | null = null;
  for (const [index, time] of times.entries()) {
    const now = new Date(time); vi.setSystemTime(now); SHOPS[provider](story, time);
    for (let done = false; !done;) { const { page } = await turn(site, reader, link, place, { now }); expect(page.told.unread).toEqual([]); ({ place, done } = page); }
    if (!index) for (let after: string | null = ""; after !== null;) after = await settlePage(site, provider, after, now);
    await storing(site, db => settlePlanned(db, "s1", now));
  }
}

/** Stripe makes the bill when the trial ends, and asks for the money an hour later. Until then it calls the subscription active. */
const quick = (key: string) => stripeClient(key, async () => {});
async function followStripe(story: Story, times: number[]) {
  const hour = (at: number) => (at >= T ? at + HOUR : at), { canceled = Infinity, ended = Infinity, leaves = false, late, paid = [] } = story, slow: Story = { ...story, ...(late ? { late: hour(late) } : {}), paid: paid.map(([due, came]) => [due, hour(came)]) };
  const buyer = customer(iso(S)), plan = price(2900, { product: "prod_pro", currency: "eur" }), sub = subscription(buyer, [[plan]], iso(S), { currency: "eur", trial_start: unix(S), trial_end: unix(T) }), line = (due: number, amount: number, until: number) => ({ amount, from: iso(due), to: iso(until), price: plan });
  const first = { ...invoice(sub, [line(S, 0, T)], { billing_reason: "subscription_create" }), currency: "eur" }, bills = slow.paid!.map(([due, came]) => ({ came, bill: { ...invoice(sub, [line(due, 2900, month(due))], { paid_at: iso(came) }), currency: "eur" } }));
  const state = (now: number) => { const is = at(slow, now); return { ...sub, status: is.over ? "canceled" : is.trial ? "trialing" : is.owes ? "past_due" : "active", canceled_at: is.gone ? unix(is.canceled) : is.over ? unix(is.ended) : null, cancel_at_period_end: is.leaves, cancel_at: is.leaves ? unix(is.until) : null, ended_at: is.over ? unix(is.ended) : null, latest_invoice: is.came.length ? bills[is.came.length - 1].bill : is.trial || canceled < T ? first : { ...first, status: is.owes ? "open" : "draft", amount_paid: 0, amount_due: 2900 } }; };
  const changes = [...new Set([canceled, ended < T + HOUR && canceled < T ? Infinity : T, slow.late ?? Infinity, ...(late ? slow.paid!.slice(0, 1).map(([, came]) => came) : [])])].filter(at => at < ended).map(at => event("customer.subscription.updated", state(at), iso(at), { status: state(at - 1000).status, ...(leaves ? { cancel_at_period_end: false } : {}) }));
  const news = [...changes, ...(ended < Infinity ? [event("customer.subscription.deleted", state(ended), iso(ended))] : []), ...bills.map(({ came, bill }) => event("invoice.paid", bill, iso(came)))];
  for (const [index, time] of times.entries()) {
    vi.setSystemTime(new Date(time));
    shop.lists.set("/v1/customers", [buyer]); shop.lists.set("/v1/products", [{ id: "prod_pro", object: "product", name: "Pro", created: unix(S) }]); shop.lists.set("/v1/subscriptions", [state(time)]); shop.lists.set("/v1/invoices", [first, ...bills.filter(({ came }) => came <= time).map(({ bill }) => bill)]); shop.lists.set("/v1/events", news.filter(({ created }) => created * 1000 <= time));
    if (!index) await connectStripe("s1", "rk_live_working1234567890", quick);
    expect(await readStripe("s1", { client: quick })).toEqual({ more: false });
    await storing((await siteById("s1"))!, db => settlePlanned(db, "s1", new Date(time)));
  }
}

/** What is told of it, by the day since it began, and what it was worth from which day on. */
const told = async () => (await sql("select name, ts, props from frondsight.events where site_id = 's1' and (name like 'subscription\\_%' or name = 'trial_started') and name <> 'subscription_canceled' order by ts, dedupe_key")).map(({ name, ts, props }) => `${Math.floor((ts.getTime() - S) / DAY)} ${name}${props.trial ? " after a trial" : ""}`);
const worth = async () => (await sql("select at, monthly from frondsight.subscription_changes where site_id = 's1' and monthly > 0 order by at")).map(({ at, monthly }) => `${Math.floor((at.getTime() - S) / DAY)} ${Number(monthly)}`);
const ALWAYS = [S + HOUR, S + 5 * DAY + HOUR, T + MINUTE, T + 30 * MINUTE, T + 2 * HOUR, T + 6 * HOUR, T + 25 * HOUR, T + 2 * DAY + 90 * MINUTE, T + 15 * DAY, T + 33 * DAY];
const lost = ["0 trial_started"], won = [...lost, "14 subscription_started after a trial"], STORIES: Record<string, { story: Story; tells: string[]; costs: string[] }> = {
  "leaves during the trial, and it ends with it": { story: { canceled: S + 5 * DAY, leaves: true, ended: T + 3 * MINUTE }, tells: lost, costs: [] },
  "leaves during the trial, and it ends at once": { story: { canceled: S + 5 * DAY, ended: S + 5 * DAY }, tells: lost, costs: [] },
  "leaves half an hour after the trial, before anything was paid": { story: { canceled: T + 30 * MINUTE, ended: T + 30 * MINUTE }, tells: lost, costs: [] },
  "has an empty card for two weeks, and then it is over": { story: { late: T, canceled: T + 14 * DAY, ended: T + 14 * DAY }, tells: lost, costs: [] },
  "has an empty card until today": { story: { late: T }, tells: lost, costs: [] },
  "pays, and leaves on the same day": { story: { paid: [[T, T]], canceled: T + 5 * HOUR, ended: T + 5 * HOUR }, tells: [...won, "14 subscription_ended"], costs: ["14 29"] },
  "pays and stays": { story: { paid: [[T, T], [month(T), month(T)]] }, tells: won, costs: ["14 29"] },
};

describe.each(["stripe", "polar", "paddle", "dodo", "creem", "woocommerce"] as const)("a trial at %s", provider => {
  /** Reads it at these moments, in a shop and a site of its own. */
  async function hear(story: Story, times: number[]) {
    if (provider === "stripe") { shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start(); await followStripe(story, times); } else { shop = await new FAKES[provider](false).start(); await follow(provider, story, times); }
    await expectCounted(workspace);
    const all = { tells: await told(), costs: await worth() };
    await shop.stop(); await begin();
    return all;
  }

  it.each(Object.entries(STORIES))("of somebody who %s", async (_, { story, tells, costs }) => {
    expect(await hear(story, ALWAYS)).toEqual({ tells, costs });
    expect(await hear(story, [NOW])).toEqual({ tells, costs });
  });

  it("of somebody whose card was empty for two days counts from the payment, or from the end of the trial", async () => {
    const story: Story = { late: T, paid: [[T, T + 2 * DAY], [month(T), month(T)]] };
    for (const times of [ALWAYS, [NOW]]) expect([{ tells: won, costs: ["14 29"] }, { tells: won.map(line => line.replace("14", "16")), costs: ["16 29"] }]).toContainEqual(await hear(story, times));
    // Until then nobody can say that it won a customer.
    expect(await hear(story, ALWAYS.filter(time => time < T + 2 * DAY))).toEqual({ tells: lost, costs: [] });
    expect(await hear(story, [T + DAY])).toEqual({ tells: lost, costs: [] });
  });
});
