/**
 * Our own Stripe account, the one where plans are paid, in memory and behind a real HTTP server. It remembers what it is told
 * and answers the way Stripe's documentation says Stripe does. What people, banks and time do are methods here: `pay`, `card`,
 * `portalCancel`, `pass`. Customers' own accounts are in `fake-stripe.ts` and have nothing to do with this one.
 *
 * Where each behaviour comes from. All of it is on docs.stripe.com, read in December 2026 for version 2026-09-30.endive:
 * - errors: /api/errors, /error-codes. An unknown id is `resource_missing`, an unknown parameter `parameter_unknown`.
 * - keys for repeats: /api/idempotent_requests, /error-low-level. An answer is kept, an error of 500 too. What was refused
 *   before the work began is not kept. The same key with other parameters is refused, and so is one that is in use right now.
 * - a restricted key: /keys/restricted-api-keys. The answer to a request that lacks a right names it. Writing includes reading.
 * - checkouts: /api/checkout/sessions/create and /expire. Open for 24 hours, and only an open one can be expired. A trial ends
 *   48 hours from now at the earliest, and after two years at the latest: /billing/subscriptions/trials/free-trials.
 *   What Managed Payments refuses: /payments/managed-payments/update-checkout.
 * - statuses: /billing/subscriptions/overview. The most recent invoice that is not void decides, so paying or voiding it can
 *   make an overdue subscription active again. A canceled one stays canceled, and its open invoices can still be paid by hand.
 * - an invoice that is written off: /invoicing/integration/workflow-transitions, /changelog/endive/2026-09-30. After the last try,
 *   if the Dashboard says so. It still counts as not paid, and it can be paid and voided like an open one.
 * - cancelling: /billing/subscriptions/cancel, /billing/subscriptions/billing-mode/compare. With flexible billing the portal sets
 *   `cancel_at` and leaves `cancel_at_period_end` false.
 * - changing a price: /billing/subscriptions/prorations, /billing/subscriptions/billing-cycle, /changelog/endive/2026-09-30.
 *   To the second, from `proration_date`. The same date gives the same amount in the preview and in the change. Below zero it
 *   becomes credit of the customer. The day of billing stays, unless `billing_cycle_anchor[type]=now` moves it.
 * - a change that waits for a payment: /billing/subscriptions/pending-updates. The invoice is open, nothing has changed yet,
 *   paying applies it, voiding drops it, and after 23 hours it is dropped by itself.
 * - prices: /api/prices, /products-prices/manage-prices. The amount never changes, and a lookup key moves with `transfer_lookup_key`.
 * - customers who are gone: /api/customers/delete. Their subscriptions end. They can be read, as `deleted`, and not used.
 * - signatures and repeats of events: /webhooks. They come late, twice and in any order.
 * What the documentation leaves open says "assumed" where it stands.
 */
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const VERSION = "2026-09-30.endive", HOUR = 3_600, DAY = 86_400;
/** Stripe charges nothing below this. It is carried over to the next invoice. */
const LEAST = 50;
/** An invoice in one of these can still be paid, and voided. */
const PAYABLE = ["open", "uncollectible"];
const seconds = () => Math.floor(Date.now() / 1000);

let counter = 0;
const next = (prefix: string) => `${prefix}_${String(++counter).padStart(8, "0")}`;
const list = (value: any): any[] => Object.values(value ?? {});
/** One month or year later, on the same day or on the last one of a shorter month. */
export const later = (from: number, interval: "month" | "year", times = 1) => {
  const date = new Date(from * 1000), day = date.getUTCDate();
  date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + times * (interval === "year" ? 12 : 1));
  date.setUTCDate(Math.min(day, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()));
  return date.getTime() / 1000;
};

class Refusal extends Error {
  readonly status: number; readonly code?: string; readonly param?: string;
  /** `begun` is for what went wrong once the work had started, which Stripe keeps for a repeat. */ readonly begun: boolean;
  constructor(status: number, message: string, code?: string, param?: string, begun = false) { super(message); this.status = status; this.code = code; this.param = param; this.begun = begun; }
}
const missing = (what: string, id: string, status = 404, param = "id") => new Refusal(status, `No such ${what}: '${id}'`, "resource_missing", param);
const get = (map: Map<string, any>, what: string, id: string, param?: string) => { const found = map.get(id); if (!found) throw missing(what, id, param ? 400 : 404, param); return found; };

/** Names of parameters, with [] for a place in a list and [*] for a name of one's own. The names inside of others are looked up in the types of Stripe's SDK. */
const META = "metadata[*]", PAGE = "limit starting_after", SEVERAL = "expand[]";
const PRODUCT = `name tax_code active description ${META}`, PRICE = `active lookup_key transfer_lookup_key nickname tax_behavior ${META}`;
const SESSION = `mode customer customer_email client_reference_id success_url cancel_url expires_at locale ${META} line_items[][price] line_items[][quantity] subscription_data[metadata][*] subscription_data[trial_end] subscription_data[invoice_settings][issuer][type]
  subscription_data[default_tax_rates][] managed_payments[enabled] automatic_tax[enabled] tax_id_collection[enabled] billing_address_collection customer_update[name] customer_update[address] adaptive_pricing[enabled] payment_method_configuration invoice_creation[enabled]`;
const CHANGE = `items[][id] items[][price] payment_behavior proration_behavior proration_date billing_cycle_anchor[type] cancel_at cancel_at_period_end ${META} ${SEVERAL}`;
const PREVIEW = "customer subscription preview_mode subscription_details[items][][id] subscription_details[items][][price] subscription_details[proration_behavior] subscription_details[proration_date] subscription_details[billing_cycle_anchor][type]";
const PORTAL = `name default_return_url business_profile[headline] business_profile[privacy_policy_url] business_profile[terms_of_service_url] ${META} features[invoice_history][enabled] features[payment_method_update][enabled] features[customer_update][enabled] features[customer_update][allowed_updates][]
  features[subscription_cancel][enabled] features[subscription_cancel][mode] features[subscription_update][enabled] features[subscription_pause][enabled]`;
const ENDPOINT = `url enabled_events[] description ${META}`;
/** /payments/managed-payments/update-checkout, the table for subscriptions. */
const NOT_MANAGED = ["adaptive_pricing", "automatic_tax", "tax_id_collection", "subscription_data[default_tax_rates]", "subscription_data[invoice_settings]", "payment_method_configuration", "customer_update[name]", "customer_update[address]", "invoice_creation"];
/** The only ones that can wait for a payment. */
const CAN_WAIT = ["items", "payment_behavior", "proration_behavior", "proration_date", "billing_cycle_anchor", "metadata", "cancel_at_period_end", "expand"];
/** What a restricted key needs, by the beginning of the path. The last three names are assumed. */
const RIGHTS: [string, string][] = [["/v1/customers", "customer"], ["/v1/products", "product"], ["/v1/prices", "plan"], ["/v1/checkout/sessions", "checkout_session"], ["/v1/subscriptions", "subscription"], ["/v1/invoices", "invoice"], ["/v1/billing_portal", "customer_portal"], ["/v1/webhook_endpoints", "webhook"], ["/v1/account", "accounts_kyc_basic"]];
/** Everything that is a moment, so that it can get older. */
const MOMENTS = new Set(["created", "current_period_start", "current_period_end", "trial_start", "trial_end", "cancel_at", "canceled_at", "ended_at", "start_date", "billing_cycle_anchor", "expires_at", "start", "end", "paid_at"]);

export interface Asked { method: string; path: string; params: any; /** The key for repeats. */ key?: string }
/** An error instead of an answer, or a connection that breaks. */
export type Trouble = { status: number; code?: string } | "lost";
type Card = "ok" | "confirm" | "declined";

export class FakeBilling {
  readonly customers = new Map<string, any>(); readonly products = new Map<string, any>(); readonly prices = new Map<string, any>(); readonly sessions = new Map<string, any>();
  readonly subscriptions = new Map<string, any>(); readonly invoices = new Map<string, any>(); readonly portals = new Map<string, any>(); readonly endpoints = new Map<string, any>();
  /** What happened, the oldest first, as Stripe would send it. Nothing is sent by itself, unless `to` says where. */
  readonly events: any[] = [];
  readonly asked: Asked[] = [];
  /** Rights that the key lacks, such as "invoice_write". */
  readonly denied = new Set<string>();
  key = "sk_test_fake"; secret = "whsec_fake";
  /** Whose key it is, as /api/accounts/retrieve gives it. */
  account: any = { id: "acct_fake", object: "account", charges_enabled: true, business_profile: { name: null }, settings: { dashboard: { display_name: "Acme" } } };
  /** The share that comes on top of a price. */
  tax = .25;
  /** Whether Managed Payments is switched on in the Dashboard. */
  managed = true;
  /** Runs before a request is worked on, or after that and before its answer goes out. It can take its time, change things, or give trouble. */
  before?: (asked: Asked) => Trouble | void | Promise<Trouble | void>;
  after?: (asked: Asked) => Trouble | void | Promise<Trouble | void>;
  /** The address that gets every event at once. */
  to?: string;
  url = "";
  private readonly cards = new Map<string, Card>();
  private readonly keys = new Map<string, { print: string; answer?: { status: number; body: any } }>();
  /** The changes that wait for a payment, by their invoice. */
  private readonly waiting = new Map<string, () => void>();
  private server?: Server;

  async start(port = 0): Promise<string> {
    this.server = createServer((request, response) => { this.take(request, response).catch(error => { console.error("The fake failed:", error); response.destroy(); }); });
    await new Promise<void>(resolve => this.server!.listen(port, "127.0.0.1", resolve));
    return (this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`);
  }
  /** All that it knows, as text, for another process that goes on with it. A change of plan that still waits for its payment is forgotten. */
  get memory(): string { return JSON.stringify([counter, this.events, ...this.known().map(map => [...map])]); }
  set memory(text: string) {
    const [count, events, ...maps] = JSON.parse(text);
    counter = Math.max(counter, count); this.events.push(...events);
    for (const [i, map] of this.known().entries()) for (const [id, object] of maps[i]) map.set(id, object);
  }
  private known(): Map<string, any>[] { return [this.customers, this.products, this.prices, this.sessions, this.subscriptions, this.invoices, this.portals, this.endpoints, this.cards, this.keys]; }
  stop() { this.server?.closeAllConnections(); return new Promise(resolve => (this.server ? this.server.close(resolve) : resolve(undefined))); }

  /* What people do. */

  /** Somebody pays in a checkout, by its address or its id. During a trial only the card is taken. `late` is a way of paying that says only days later whether it worked. */
  pay(checkout: string, late = false): any {
    const session = get(this.sessions, "checkout.session", idIn(checkout));
    this.settle();
    if (session.status !== "open") throw new Error(`This checkout is ${session.status}.`);
    const now = seconds(), trial = session.wants.trial_end ? Number(session.wants.trial_end) : null, price = this.prices.get(session.wants.price), id = next("sub");
    const sub = {
      id, object: "subscription", status: trial ? "trialing" : "active", customer: session.customer, created: now, start_date: now, billing_cycle_anchor: trial ?? now, billing_mode: { type: "flexible" }, collection_method: "charge_automatically", currency: "eur", metadata: session.wants.metadata, managed_payments: session.managed_payments,
      cancel_at: null as number | null, cancel_at_period_end: false, canceled_at: null as number | null, ended_at: null as number | null, trial_start: trial && now, trial_end: trial, pause_collection: null, pending_update: null as any, latest_invoice: null as string | null, discounts: [],
      items: { object: "list", has_more: false, data: [{ id: next("si"), object: "subscription_item", subscription: id, created: now, current_period_start: now, current_period_end: trial ?? later(now, price.recurring.interval), metadata: {}, price: price.id, quantity: 1 }] },
    };
    this.subscriptions.set(id, sub);
    const invoice = this.bill(sub, [this.line(sub, trial ? 0 : price.unit_amount, now, sub.items.data[0].current_period_end, false)], "subscription_create");
    if (!late) this.settled(invoice);
    Object.assign(session, { status: "complete", url: null, payment_status: late ? "unpaid" : trial ? "no_payment_required" : "paid", subscription: id, invoice: invoice.id });
    this.emit("checkout.session.completed", session); this.emit("customer.subscription.created", sub);
    return sub;
  }
  /** What the bank of a customer says from now on. */
  card(customer: string, card: Card) { this.cards.set(customer, card); }
  /** Somebody pays an invoice with a card that works, on the page of the invoice or in the portal. */
  payInvoice(invoice: string) { const found = get(this.invoices, "invoice", idIn(invoice)); if (!PAYABLE.includes(found.status)) throw new Error(`This invoice is ${found.status}.`); this.cards.delete(found.customer); this.settled(found); }
  portalCancel(subscription: string) { const sub = this.subscriptions.get(subscription); if (sub.status === "past_due") throw new Error("The portal cannot cancel a subscription that is overdue."); Object.assign(sub, { cancel_at: ends(sub), canceled_at: seconds() }); this.emit("customer.subscription.updated", sub); }
  portalKeep(subscription: string) { const sub = this.subscriptions.get(subscription); Object.assign(sub, { cancel_at: null, cancel_at_period_end: false, canceled_at: null }); this.emit("customer.subscription.updated", sub); }
  /** Stripe tries the open invoice once more. */
  retry(subscription: string) { for (const invoice of this.openOf(subscription)) this.collect(invoice); }
  /** Stripe has tried often enough and does what is set in the Dashboard. The invoice stays open, or is written off. */
  giveUp(subscription: string, to: "canceled" | "unpaid" = "canceled", left: "open" | "uncollectible" = "open") { const sub = this.subscriptions.get(subscription); for (const invoice of this.openOf(subscription)) invoice.status = left; if (to === "canceled") this.end(sub); else { sub.status = to; this.emit("customer.subscription.updated", sub); } }
  /** Without `traces` it is as after a request to delete somebody's data: Stripe does not know them any more. */
  deleteCustomer(id: string, traces = true) {
    for (const sub of this.subscriptions.values()) if (sub.customer === id && alive(sub)) this.end(sub);
    if (traces) this.customers.set(id, { id, object: "customer", deleted: true }); else { this.customers.delete(id); for (const map of [this.subscriptions, this.invoices, this.sessions]) for (const [key, object] of map) if (object.customer === id) map.delete(key); }
  }
  /** Everything gets older by so many days, or everything of one customer, and what Stripe would have done by now happens. The clock of the test stays where it is. */
  pass(days: number, customer?: string) {
    const by = Math.round(days * DAY), age = (object: any): void => { for (const [name, value] of Object.entries(object ?? {})) if (typeof value === "number") { if (MOMENTS.has(name)) object[name] = value - by; } else if (value && typeof value === "object") age(value); };
    for (const map of [this.customers, this.sessions, this.subscriptions, this.invoices]) for (const object of map.values()) if (!customer || [object.id, object.customer].includes(customer)) age(object);
    this.settle();
  }

  /** What Stripe sends for an event, signed. `event` can be an older one, or the same one again. */
  sent(event: any, secret = this.secret, at = seconds()): { body: string; headers: Record<string, string> } {
    const body = typeof event === "string" ? event : JSON.stringify(event);
    return { body, headers: { "content-type": "application/json", "stripe-signature": `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${body}`).digest("hex")},v0=ignored` } };
  }
  last(type: string): any { return this.events.findLast(event => event.type === type); }
  /** The requests so far that change something, or that match, as "POST /v1/customers". */
  sentTo(match: RegExp = /^(POST|DELETE)/): Asked[] { return this.asked.filter(({ method, path }) => match.test(`${method} ${path}`)); }

  /* What Stripe does by itself. */

  private settle() {
    const now = seconds();
    for (const session of this.sessions.values()) if (session.status === "open" && session.expires_at <= now) Object.assign(session, { status: "expired", url: null });
    for (const sub of this.subscriptions.values()) {
      if (sub.pending_update && sub.pending_update.expires_at <= now) this.void(sub.latest_invoice);
      while (["trialing", "active", "past_due"].includes(sub.status) && Math.min(ends(sub), sub.cancel_at ?? Infinity) <= now) {
        if (sub.cancel_at && sub.cancel_at <= ends(sub)) { this.end(sub, sub.cancel_at); break; }
        const item = sub.items.data[0], price = this.prices.get(item.price), start = item.current_period_end;
        Object.assign(item, { current_period_start: start, current_period_end: later(start, price.recurring.interval) });
        if (sub.status === "trialing") sub.status = "active";
        this.collect(this.bill(sub, [this.line(sub, price.unit_amount, start, item.current_period_end, false)], "subscription_cycle"));
        this.emit("customer.subscription.updated", sub);
      }
    }
  }
  private emit(type: string, object: any) {
    const event = { id: next("evt"), object: "event", api_version: VERSION, created: seconds(), livemode: false, type, data: { object: this.show(object) } };
    this.events.push(event);
    if (this.to) { const { body, headers } = this.sent(event); void fetch(this.to, { method: "POST", body, headers }).catch(() => {}); }
  }
  private end(sub: any, at = seconds()) {
    if (sub.pending_update) this.void(sub.latest_invoice);
    Object.assign(sub, { status: "canceled", canceled_at: sub.canceled_at ?? at, ended_at: at });
    for (const invoice of this.openOf(sub.id)) invoice.auto_advance = false;
    this.emit("customer.subscription.deleted", sub);
  }

  private openOf = (subscription: string) => [...this.invoices.values()].filter(invoice => invoice.status === "open" && invoice.parent.subscription_details.subscription === subscription);
  private line(sub: any, amount: number, start: number, end: number, proration: boolean, price = sub.items.data[0].price) {
    return { id: next("il"), object: "line_item", amount, currency: "eur", period: { start, end }, quantity: 1, pricing: { type: "price_details", price_details: { price, product: this.prices.get(price).product } }, parent: { type: "subscription_item_details", subscription_item_details: { proration, subscription: sub.id, subscription_item: sub.items.data[0].id } } };
  }
  /** Credit of the customer is used first. */
  private draft(sub: any, lines: any[], reason: string) {
    const net = lines.reduce((sum, line) => sum + line.amount, 0), tax = Math.round(net * this.tax), before = this.customers.get(sub.customer).balance, after = before + net + tax, due = after >= LEAST ? after : 0, id = next("in");
    return {
      id, object: "invoice", status: "draft", customer: sub.customer, currency: "eur", billing_reason: reason, created: seconds(), auto_advance: true, attempt_count: 0, subtotal: net, total: net + tax, total_excluding_tax: net, total_taxes: tax ? [{ amount: tax, tax_behavior: "exclusive", taxable_amount: net }] : [],
      starting_balance: before, ending_balance: after - due, amount_due: due, amount_paid: 0, amount_remaining: due, hosted_invoice_url: `${this.url}/invoice/${id}`, lines: { object: "list", has_more: false, data: lines }, parent: { type: "subscription_details", quote_details: null, subscription_details: { subscription: sub.id, metadata: sub.metadata } },
    };
  }
  private bill(sub: any, lines: any[], reason: string) {
    const invoice = { ...this.draft(sub, lines, reason), status: "open" };
    this.invoices.set(invoice.id, invoice); Object.assign(this.customers.get(sub.customer), { balance: invoice.ending_balance, currency: "eur" }); sub.latest_invoice = invoice.id;
    return invoice;
  }
  private settled(invoice: any) {
    Object.assign(invoice, { status: "paid", amount_paid: invoice.amount_due, amount_remaining: 0, paid_at: seconds() });
    this.emit("invoice.paid", invoice);
    const apply = this.waiting.get(invoice.id), sub = this.subscriptions.get(invoice.parent.subscription_details.subscription);
    this.waiting.delete(invoice.id);
    if (apply) { apply(); this.emit("customer.subscription.updated", sub); } else this.judge(sub);
  }
  /** Charges the card. */
  private collect(invoice: any): boolean {
    const card = (invoice.amount_due && this.cards.get(invoice.customer)) || "ok", sub = this.subscriptions.get(invoice.parent.subscription_details.subscription);
    if (card === "ok") { this.settled(invoice); return true; }
    invoice.attempt_count++;
    this.emit(card === "confirm" ? "invoice.payment_action_required" : "invoice.payment_failed", invoice);
    if (!sub.pending_update) this.judge(sub);
    return false;
  }
  /** The most recent invoice that is not void decides whether a subscription is overdue. */
  private judge(sub: any) {
    if (!["active", "past_due", "unpaid"].includes(sub.status)) return;
    const newest = [...this.invoices.values()].filter(invoice => invoice.parent.subscription_details.subscription === sub.id && invoice.status !== "void" && !this.waiting.has(invoice.id)).at(-1), status = PAYABLE.includes(newest?.status) ? (sub.status === "unpaid" ? "unpaid" : "past_due") : "active";
    if (status !== sub.status) { sub.status = status; this.emit("customer.subscription.updated", sub); }
  }
  /** Stripe voids an invoice, or we do. */
  private void(id: string) {
    const invoice = get(this.invoices, "invoice", id), sub = this.subscriptions.get(invoice.parent.subscription_details.subscription);
    if (!PAYABLE.includes(invoice.status)) throw new Refusal(400, `You can only void an invoice that is open or uncollectible. This one is ${invoice.status}.`, undefined, undefined, true);
    invoice.status = "void"; this.customers.get(invoice.customer).balance += invoice.starting_balance - invoice.ending_balance;
    if (this.waiting.delete(id)) { sub.pending_update = null; this.emit("customer.subscription.updated", sub); } else this.judge(sub);
    return invoice;
  }

  /** What a change leads to and what it costs. The preview and the change both ask here, so the two agree. */
  private planned(sub: any, p: any) {
    const now = seconds(), item = sub.items.data[0], [wanted = {}] = list(p.items), old = this.prices.get(item.price), price = wanted.price ? get(this.prices, "price", wanted.price, "items[0][price]") : old, behavior = p.proration_behavior ?? "create_prorations", anchored = p.billing_cycle_anchor?.type === "now", date = Number(p.proration_date ?? now);
    if (wanted.price && !wanted.id) throw new Refusal(500, "Without items[0][id] Stripe adds a second price. The fake has no room for one.");
    if (wanted.id && wanted.id !== item.id) throw missing("subscription item", wanted.id, 400, "items[0][id]");
    if (!price.active) throw new Refusal(400, "The price specified is inactive. This field only accepts active prices.", "price_inactive", "items[0][price]");
    if (p.proration_date && behavior === "none") throw new Refusal(400, "You cannot pass proration_date with proration_behavior=none.", undefined, "proration_date");
    if (date < item.current_period_start || date > item.current_period_end) throw new Refusal(400, "The proration_date must lie within the current period of the subscription.", undefined, "proration_date");
    const apply = (start: number, end: number) => () => { Object.assign(item, { price: price.id, current_period_start: start, current_period_end: end }); sub.pending_update = null; if (anchored) sub.billing_cycle_anchor = start; if (sub.cancel_at_period_end) sub.cancel_at = end; };
    if (sub.status === "trialing") {
      if (anchored) throw new Refusal(400, "The provided billing_cycle_anchor is before the subscription's trial_end.", "subscription_update_trial_after_billing_cycle_anchor", "billing_cycle_anchor");
      return { lines: [], next: this.line(sub, price.unit_amount, item.current_period_end, later(item.current_period_end, price.recurring.interval), false, price.id), apply: apply(item.current_period_start, item.current_period_end) };
    }
    if (!anchored && price.recurring.interval !== old.recurring.interval) throw new Refusal(500, "The fake does not know what a year on the old day of billing costs. Send billing_cycle_anchor[type]=now.");
    const left = (item.current_period_end - date) / (item.current_period_end - item.current_period_start), start = anchored ? now : item.current_period_start, end = anchored ? later(now, price.recurring.interval) : item.current_period_end, moved = anchored || price !== old;
    const credit = this.line(sub, -Math.round(old.unit_amount * left), date, item.current_period_end, true), charge = anchored ? this.line(sub, price.unit_amount, start, end, false, price.id) : this.line(sub, Math.round(price.unit_amount * left), date, end, true, price.id);
    return { lines: !moved ? [] : behavior === "none" ? (anchored ? [charge] : []) : [credit, charge], next: this.line(sub, price.unit_amount, end, later(end, price.recurring.interval), false, price.id), apply: apply(start, end) };
  }
  private change(id: string, p: any) {
    const sub = get(this.subscriptions, "subscription", id);
    if (!alive(sub)) throw new Refusal(400, "A canceled subscription can only update its cancellation_details and metadata.");
    if ("cancel_at" in p && "cancel_at_period_end" in p) throw new Refusal(400, "You may only specify one of these parameters: cancel_at, cancel_at_period_end.", "parameters_exclusive");
    if (p.payment_behavior === "pending_if_incomplete") for (const name of Object.keys(p)) if (!CAN_WAIT.includes(name)) throw new Refusal(400, `${name} cannot be updated together with payment_behavior=pending_if_incomplete.`, undefined, name);
    if ("cancel_at" in p) {
      // Assumed: one that is cancelled by the other parameter has to be kept by it too.
      if (sub.cancel_at_period_end) throw new Refusal(400, "cancel_at_period_end is set on this subscription.", undefined, "cancel_at");
      const at = p.cancel_at === "max_period_end" ? ends(sub) : p.cancel_at === "" ? null : Number(p.cancel_at);
      Object.assign(sub, { cancel_at: at, canceled_at: at && seconds() });
    }
    // Assumed for false: a date that was set by itself stays.
    if ("cancel_at_period_end" in p && (p.cancel_at_period_end === "true" || sub.cancel_at_period_end)) { const yes = p.cancel_at_period_end === "true"; Object.assign(sub, { cancel_at_period_end: yes, cancel_at: yes ? ends(sub) : null, canceled_at: yes ? seconds() : null }); }
    Object.assign(sub.metadata, p.metadata);
    if (p.items || p.billing_cycle_anchor) {
      const { lines, apply } = this.planned(sub, p), always = p.proration_behavior === "always_invoice";
      if (sub.pending_update) this.void(sub.latest_invoice);
      if (lines.length && !always && p.proration_behavior !== "none") throw new Refusal(500, "The fake does not keep prorations for later. Send proration_behavior=always_invoice.");
      if (!lines.length) apply();
      else {
        const invoice = this.bill(sub, lines, "subscription_update"), waits = p.payment_behavior === "pending_if_incomplete";
        if (waits) { this.waiting.set(invoice.id, apply); sub.pending_update = { expires_at: Math.min(seconds() + 23 * HOUR, ends(sub)), subscription_items: list(p.items), billing_cycle_anchor: null, trial_end: null, trial_from_plan: null }; } else apply();
        this.collect(invoice);
      }
    }
    this.emit("customer.subscription.updated", sub);
    return sub;
  }
  private preview(p: any) {
    this.usable(p.customer);
    const sub = get(this.subscriptions, "subscription", p.subscription, "subscription"), details = p.subscription_details ?? {}, { lines, next } = this.planned(sub, details);
    if (p.preview_mode === "recurring") return this.draft(sub, [next], "upcoming");
    if (!alive(sub) || (sub.cancel_at && !lines.length)) throw new Refusal(404, `No upcoming invoices for customer: '${p.customer}'`, "invoice_upcoming_none");
    return { ...this.draft(sub, lines.length && (details.proration_behavior === "always_invoice" || lines.length === 1) ? lines : [...lines, next], "upcoming"), id: undefined, hosted_invoice_url: null };
  }

  /** A customer who was deleted can be read and nothing else. */
  private usable(id: string, param = "customer") { const customer = get(this.customers, "customer", id, param); if (customer.deleted) throw missing("customer", id, 400, param); return customer; }
  private checkout(p: any, sent: string[]) {
    if (p.mode !== "subscription") throw new Refusal(400, "The fake only sells subscriptions.", undefined, "mode");
    if (p.customer) this.usable(p.customer); else if (p.customer_update) throw new Refusal(400, "`customer_update` can only be used with `customer`.", undefined, "customer_update");
    const managed = p.managed_payments?.enabled === "true", [item] = list(p.line_items), price = get(this.prices, "price", item?.price, "line_items[0][price]"), product = this.products.get(price.product), trial = p.subscription_data?.trial_end;
    // The words are assumed.
    if (managed && !this.managed) throw new Refusal(400, "Managed Payments is not enabled for this account.", undefined, "managed_payments[enabled]");
    if (managed) for (const name of NOT_MANAGED) if (sent.some(given => given === name || given.startsWith(`${name}[`))) throw new Refusal(400, `\`${name}\` is not supported with Managed Payments.`, undefined, name);
    if (managed && product.tax_code !== "txcd_10103001") throw new Refusal(400, "This product has no tax code that Managed Payments supports.", undefined, "line_items");
    if (!price.active) throw new Refusal(400, "The price specified is inactive. This field only accepts active prices.", "price_inactive", "line_items[0][price]");
    if (!product.active) throw new Refusal(400, "The product is not active.", "product_inactive", "line_items");
    if (trial && Number(trial) < seconds() + 48 * HOUR) throw new Refusal(400, "The `trial_end` date has to be at least 2 days in the future.", undefined, "subscription_data[trial_end]");
    if (trial && Number(trial) > seconds() + 730 * DAY) throw new Refusal(400, "A trial can be two years long at most.", undefined, "subscription_data[trial_end]");
    if (p.automatic_tax?.enabled === "true" && p.customer && p.customer_update?.address !== "auto") throw new Refusal(400, "Automatic tax calculation in Checkout requires a valid address on the Customer. Add `customer_update[address]=auto`.", undefined, "automatic_tax");
    const id = next("cs_test");
    const session = {
      id, object: "checkout.session", status: "open", mode: p.mode, url: `${this.url}/pay/${id}`, customer: p.customer, client_reference_id: p.client_reference_id ?? null, metadata: p.metadata ?? {}, created: seconds(), expires_at: Number(p.expires_at ?? seconds() + DAY), payment_status: "unpaid", subscription: null, invoice: null, managed_payments: { enabled: managed }, success_url: p.success_url, cancel_url: p.cancel_url,
      wants: { price: price.id, trial_end: trial, metadata: p.subscription_data?.metadata ?? {} },
    };
    this.sessions.set(id, session);
    return session;
  }
  private makePrice(p: any) {
    get(this.products, "product", p.product, "product");
    const old = p.lookup_key && [...this.prices.values()].find(price => price.lookup_key === p.lookup_key);
    if (old && p.transfer_lookup_key !== "true") throw new Refusal(400, `A price (\`${old.id}\`) already uses that lookup key.`, undefined, "lookup_key");
    if (old) old.lookup_key = null;
    const id = next("price");
    this.prices.set(id, {
      id, object: "price", active: true, created: seconds(), currency: p.currency, unit_amount: Number(p.unit_amount), product: p.product, type: "recurring", recurring: { interval: p.recurring.interval, interval_count: 1, usage_type: "licensed" },
      tax_behavior: p.tax_behavior ?? "unspecified", lookup_key: p.lookup_key ?? null, nickname: p.nickname ?? null, metadata: p.metadata ?? {},
    });
    return this.prices.get(id);
  }
  private update(object: any, p: any) {
    for (const [name, value] of Object.entries(p)) if (name === "metadata") Object.assign(object.metadata, value); else if (name === "disabled") object.status = value === "true" ? "disabled" : "enabled"; else if (name === "enabled_events") object[name] = list(value); else if (name === "features" || name === "business_profile") merge(object[name], value); else if (name !== "transfer_lookup_key") object[name] = plain(value);
    return object;
  }
  private portalSession(p: any) {
    this.usable(p.customer);
    const settings = p.configuration ? get(this.portals, "configuration", p.configuration, "configuration") : undefined;
    if (!settings) throw new Refusal(400, "No configuration provided and your test mode default configuration has not been created.");
    if (!settings.active) throw new Refusal(400, "This configuration is not active.", undefined, "configuration");
    const id = next("bps");
    return { id, object: "billing_portal.session", customer: p.customer, configuration: p.configuration, return_url: p.return_url, url: `${this.url}/portal/${p.customer}?back=${encodeURIComponent(p.return_url ?? "")}` };
  }

  /** Method, path, the parameters that exist, and what happens. */
  private readonly routes: [method: string, path: RegExp, names: string, work: (p: any, id: string, sent: string[]) => any][] = [
    ["GET", /^\/v1\/account$/, "", () => this.account],
    ["POST", /^\/v1\/customers$/, `email name ${META}`, p => { const id = next("cus"); this.customers.set(id, { id, object: "customer", created: seconds(), email: p.email ?? null, name: p.name ?? null, balance: 0, currency: null, metadata: p.metadata ?? {} }); return this.customers.get(id); }],
    ["GET", /^\/v1\/customers\/(\w+)$/, "", (_, id) => get(this.customers, "customer", id)],
    ["POST", /^\/v1\/customers\/(\w+)$/, `email name ${META}`, (p, id) => this.update(this.usable(id, "id"), p)],
    ["GET", /^\/v1\/products$/, `active ${PAGE}`, p => this.page(this.products, p, ["active"])],
    ["POST", /^\/v1\/products$/, `id ${PRODUCT}`, p => { const id = p.id ?? next("prod"); if (this.products.has(id)) throw new Refusal(400, "Product already exists.", "resource_already_exists", "id"); this.products.set(id, { id, object: "product", created: seconds(), active: true, description: null, tax_code: null, metadata: {} }); return this.update(this.products.get(id), p); }],
    ["GET", /^\/v1\/products\/(\w+)$/, "", (_, id) => get(this.products, "product", id)],
    ["POST", /^\/v1\/products\/(\w+)$/, PRODUCT, (p, id) => this.update(get(this.products, "product", id), p)],
    ["GET", /^\/v1\/prices$/, `active product lookup_keys[] ${PAGE} ${SEVERAL}`, p => this.page(this.prices, p, ["active", "product"], price => !p.lookup_keys || list(p.lookup_keys).includes(price.lookup_key))],
    ["POST", /^\/v1\/prices$/, `${PRICE} currency unit_amount product recurring[interval]`, p => this.makePrice(p)],
    ["POST", /^\/v1\/prices\/(\w+)$/, PRICE, (p, id) => this.update(get(this.prices, "price", id), p)],
    ["POST", /^\/v1\/checkout\/sessions$/, SESSION, (p, _, sent) => this.checkout(p, sent)],
    ["GET", /^\/v1\/checkout\/sessions\/(\w+)$/, SEVERAL, (_, id) => get(this.sessions, "checkout.session", id)],
    ["POST", /^\/v1\/checkout\/sessions\/(\w+)\/expire$/, "", (_, id) => { const session = get(this.sessions, "checkout.session", id); if (session.status !== "open") throw new Refusal(400, `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of \`${session.status}\`.`); return Object.assign(session, { status: "expired", url: null }); }],
    // Assumed: subscriptions of a customer who was deleted can still be listed, and ones of a customer who never was are refused.
    ["GET", /^\/v1\/subscriptions$/, `customer price status ${PAGE} ${SEVERAL}`, p => { if (p.customer) get(this.customers, "customer", p.customer, "customer"); return this.page(this.subscriptions, p, ["customer"], sub => p.status === "all" || (p.status ? sub.status === p.status : sub.status !== "canceled")); }],
    ["GET", /^\/v1\/subscriptions\/(\w+)$/, SEVERAL, (_, id) => get(this.subscriptions, "subscription", id)],
    ["POST", /^\/v1\/subscriptions\/(\w+)$/, CHANGE, (p, id) => this.change(id, p)],
    ["DELETE", /^\/v1\/subscriptions\/(\w+)$/, "invoice_now prorate", (_, id) => { const sub = get(this.subscriptions, "subscription", id); if (!alive(sub)) throw missing("subscription", id); this.end(sub); return sub; }],
    ["GET", /^\/v1\/invoices$/, `customer subscription status ${PAGE}`, p => { if (p.customer) get(this.customers, "customer", p.customer, "customer"); return this.page(this.invoices, p, ["customer", "status"], invoice => !p.subscription || invoice.parent.subscription_details.subscription === p.subscription); }],
    ["GET", /^\/v1\/invoices\/(\w+)$/, "", (_, id) => get(this.invoices, "invoice", id)],
    ["POST", /^\/v1\/invoices\/create_preview$/, PREVIEW, p => this.preview(p)],
    ["POST", /^\/v1\/invoices\/(\w+)\/void$/, "", (_, id) => this.void(id)],
    ["GET", /^\/v1\/billing_portal\/configurations$/, `active is_default ${PAGE}`, p => this.page(this.portals, p, ["active"])],
    ["POST", /^\/v1\/billing_portal\/configurations$/, PORTAL, p => {
      if (!p.features) throw new Refusal(400, "Missing required param: features.", "parameter_missing", "features");
      const id = next("bpc"), no = { enabled: false };
      this.portals.set(id, {
        id, object: "billing_portal.configuration", active: true, is_default: false, created: seconds(), name: null, metadata: {}, business_profile: { headline: null, privacy_policy_url: null, terms_of_service_url: null },
        features: { customer_update: { ...no, allowed_updates: [] }, invoice_history: { ...no }, payment_method_update: { ...no }, subscription_cancel: { ...no, mode: "at_period_end" }, subscription_update: { ...no }, subscription_pause: { ...no } },
      });
      return this.update(this.portals.get(id), p);
    }],
    ["POST", /^\/v1\/billing_portal\/configurations\/(\w+)$/, `active ${PORTAL}`, (p, id) => this.update(get(this.portals, "configuration", id), p)],
    ["POST", /^\/v1\/billing_portal\/sessions$/, "customer configuration return_url", p => this.portalSession(p)],
    ["GET", /^\/v1\/webhook_endpoints$/, PAGE, p => this.page(this.endpoints, p)],
    ["POST", /^\/v1\/webhook_endpoints$/, `${ENDPOINT} api_version`, p => {
      const { hostname, protocol } = new URL(p.url);
      if (protocol !== "https:" || /^(localhost|127\.|\[)/.test(hostname)) throw new Refusal(400, "Invalid URL: URL must be publicly accessible.", "url_invalid", "url");
      const id = next("we"), secret = `whsec_${id}`;
      this.endpoints.set(id, { id, object: "webhook_endpoint", status: "enabled", created: seconds(), api_version: p.api_version ?? null, metadata: {} });
      // Only the answer that makes it holds the secret.
      return { ...this.update(this.endpoints.get(id), p), secret };
    }],
    ["POST", /^\/v1\/webhook_endpoints\/(\w+)$/, `${ENDPOINT} disabled`, (p, id) => this.update(get(this.endpoints, "webhook endpoint", id), p)],
  ];

  /** The newest first, ten unless somebody asks for up to a hundred. */
  private page(map: Map<string, any>, p: any, filters: string[] = [], fits: (object: any) => boolean = () => true) {
    const all = [...map.values()].reverse().filter(object => filters.every(name => p[name] === undefined || String(object[name]) === p[name]) && fits(object)), limit = Number(p.limit ?? 10), from = p.starting_after ? all.findIndex(object => object.id === p.starting_after) + 1 : 0;
    if (limit < 1 || limit > 100) throw new Refusal(400, "This value must be between 1 and 100.", undefined, "limit");
    if (p.starting_after && !from) throw missing("object", p.starting_after, 400, "starting_after");
    return { object: "list", has_more: all.length > from + limit, data: all.slice(from, from + limit) };
  }
  /** As it goes out: a price as a whole, and an invoice only when somebody asked for it. */
  private show(object: any, expand: string[] = []): any {
    if (object?.object === "list") return { ...object, data: object.data.map((item: any) => this.show(item, expand.map(path => path.replace(/^data\./, "")))) };
    const { wants: _, ...shown } = structuredClone(object);
    if (shown.object === "subscription") { for (const item of [...shown.items.data, ...(shown.pending_update?.subscription_items ?? [])]) item.price = structuredClone(this.prices.get(item.price)); if (expand.includes("latest_invoice") && shown.latest_invoice) shown.latest_invoice = structuredClone(this.invoices.get(shown.latest_invoice)); }
    return shown;
  }

  private answer({ method, path, params, key }: Asked, names: string[], headers: IncomingMessage["headers"]): { status: number; body: any } {
    const print = JSON.stringify([method, path, params]), known = method === "POST" && key ? this.keys.get(key) : undefined;
    try {
      if (headers.authorization !== `Bearer ${this.key}`) throw new Refusal(401, `Invalid API Key provided: ${String(headers.authorization).replace("Bearer ", "").slice(0, 11)}*****`);
      if (headers["stripe-version"] !== VERSION) throw new Refusal(400, `The fake only knows version ${VERSION}.`);
      const right = `${RIGHTS.find(([start]) => path.startsWith(start))?.[1]}_${method === "GET" ? "read" : "write"}`;
      if (this.denied.has(right) || this.denied.has(right.replace("_write", "_read"))) throw new Refusal(403, `The provided key '${this.key.slice(0, 8)}*****' does not have the required permissions for this endpoint on account 'acct_fake'. Having the 'rak_${right}' permission would allow this request to continue.`);
      const route = this.routes.find(route => route[0] === method && route[1].test(path));
      if (!route) throw new Refusal(404, `Unrecognized request URL (${method}: ${path}).`);
      const allowed = new Set(route[2].split(/\s+/)), sent = names.map(name => name.replace(/\[\d*\]/g, "[]").replace(/(metadata\]?)\[[^\]]*\]$/, "$1[*]")), wrong = sent.findIndex(name => !allowed.has(name));
      if (wrong >= 0) throw new Refusal(400, `Received unknown parameter: ${names[wrong]}`, "parameter_unknown", names[wrong]);
      if (known && known.print !== print) throw Object.assign(new Refusal(400, "Keys for idempotent requests can only be used with the same parameters they were first used with."), { type: "idempotency_error" });
      if (known) { if (known.answer) return known.answer; throw new Refusal(409, "There is currently another in-progress request using this Idempotent Key.", "idempotency_key_in_use"); }
      if (method === "POST" && key) this.keys.set(key, { print });
      this.settle();
      return { status: 200, body: this.show(route[3](params, route[1].exec(path)![1], names.map(name => name.replace(/\[\d+\]/g, ""))), list(params.expand)) };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      if (key && !error.begun && !known) this.keys.delete(key);
      return { status: error.status, body: { error: { type: (error as any).type ?? (error.status >= 500 ? "api_error" : "invalid_request_error"), message: error.message, ...(error.code ? { code: error.code } : {}), ...(error.param ? { param: error.param } : {}) } } };
    }
  }
  private async take(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url!, "http://stripe.test"), form = request.method === "POST" ? Buffer.concat(chunks).toString() : url.search.slice(1), asked: Asked = { method: request.method!, path: url.pathname, params: read(form), key: request.headers["idempotency-key"] as string | undefined };
    if (!url.pathname.startsWith("/v1/")) return this.browse(url, response);
    this.asked.push(asked);
    const early = await this.before?.(asked);
    if (early === "lost") return request.socket.destroy();
    const failed = early && { status: early.status, body: { error: { type: early.status >= 500 ? "api_error" : "invalid_request_error", message: "Something went wrong at Stripe.", ...(early.code ? { code: early.code } : {}) } } };
    // Stripe keeps an error of its own like any other answer.
    if (failed && failed.status >= 500 && asked.key) this.keys.set(asked.key, { print: JSON.stringify([asked.method, asked.path, asked.params]), answer: failed });
    const answer = failed || this.answer(asked, [...new URLSearchParams(form).keys()], request.headers), kept = asked.key && this.keys.get(asked.key), late = await this.after?.(asked);
    if (kept && kept.answer === undefined) kept.answer = answer;
    if (late === "lost") return request.socket.destroy();
    const { status, body } = late ? { status: late.status, body: { error: { type: "api_error", message: "Something went wrong at Stripe." } } } : answer;
    response.writeHead(status, { "content-type": "application/json", "request-id": next("req") }).end(JSON.stringify(body));
  }

  /**
   * Small pages in place of Stripe's own, so that a browser can walk the whole way: a checkout, the page of an invoice, and the
   * portal. Every link with a `do` in it is something that a customer, a bank or time does, so a script can call it just as well.
   */
  private browse(url: URL, response: ServerResponse) {
    const [, page, id] = url.pathname.split("/"), act = url.searchParams.get("do"), back = url.searchParams.get("back") ?? "", session = this.sessions.get(id), invoice = this.invoices.get(id), rest = back && `&back=${encodeURIComponent(back)}`;
    const safe = (text: string) => text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`), euros = (cents: number) => `EUR ${(cents / 100).toFixed(2)}`, day = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);
    const go = (to: string) => void response.writeHead(303, { location: to }).end();
    const show = (title: string, lines: string[], ...parts: [title: string, links: [text: string, to: string][]][]) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>${safe(title)}</title>
      <style>:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif } body { max-width: 560px; margin: 48px auto; padding: 0 16px } h1 { font-size: 22px; font-weight: 500 } h2 { font-size: 15px; font-weight: 500; margin: 28px 0 0 } p { margin: 8px 0 } small { opacity: .7 }</style>
      <small>A made-up Stripe. No money moves here.</small><h1>${safe(title)}</h1>${lines.map(line => `<p>${safe(line)}</p>`).join("")}${parts.filter(([, links]) => links.length).map(([title, links]) => `${title && `<h2>${safe(title)}</h2>`}${links.map(([text, to]) => `<p><a href="${safe(to)}">${safe(text)}</a></p>`).join("")}`).join("")}</html>`);
    const declined = "The bank has declined this card, so nothing was paid.", cards: [string, string][] = [["Use a card that the bank declines", `?do=declined${rest}`], ["Use a card that the bank wants to have confirmed", `?do=confirm${rest}`]], asked: [string, string][] = [["Yes, it is", `?do=pay${rest}`], ["No", `?do=declined${rest}`]], ASKS = "The bank asks whether this payment is yours";
    if (page === "pay" && session) {
      const price = this.prices.get(session.wants.price), trial = session.wants.trial_end, wants = [`${this.products.get(price.product).name}, ${euros(price.unit_amount)} a ${price.recurring.interval}, and ${euros(price.unit_amount * this.tax)} tax.`, trial ? `Nothing is charged before ${day(trial)}.` : `${euros(price.unit_amount * (1 + this.tax))} are charged now.`];
      if (session.status !== "open") return show(`This checkout is ${session.status}`, [], ["", [["Back to the app", session.success_url]]]);
      if (act === "pay" || act === "late") { this.pay(id, act === "late"); return go(session.success_url); }
      if (act === "confirm") return show(ASKS, wants, ["", asked]);
      return show("Checkout", act === "declined" ? [declined, ...wants] : wants, ["", [["Pay", "?do=pay"], ...cards, ["Use a way that takes days, such as a direct debit", "?do=late"], ["Back without paying", session.cancel_url]]]);
    }
    if (page === "invoice" && invoice) {
      if (PAYABLE.includes(invoice.status)) {
        if (act === "pay") { this.payInvoice(id); return go(`?${rest.slice(1)}`); }
        if (act === "confirm") return show(ASKS, [`${euros(invoice.amount_due)}.`], ["", asked]);
      }
      return show(`Invoice of ${day(invoice.created)}`, [...(act === "declined" ? [declined] : []), `${euros(invoice.amount_due)}. It is ${invoice.status}.`], ["", [...(PAYABLE.includes(invoice.status) ? [["Pay", `?do=pay${rest}`], ...cards] as [string, string][] : []), ...(back ? [["Back", back]] as [string, string][] : [])]]);
    }
    if (page === "portal" && this.customers.has(id)) {
      const mine = [...this.invoices.values()].filter(invoice => invoice.customer === id).reverse(), open = mine.filter(invoice => PAYABLE.includes(invoice.status)), sub = [...this.subscriptions.values()].findLast(item => item.customer === id), price = sub && this.prices.get(sub.items.data[0].price), card = this.cards.get(id) ?? "ok", lives = !!sub && alive(sub);
      const can: Record<string, false | [text: string, act: () => void]> = {
        pay: !!open.length && [`Pay what is open, with a card that works`, () => open.forEach(invoice => this.payInvoice(invoice.id))], cancel: lives && !sub.cancel_at && sub.status !== "past_due" && ["Cancel the plan", () => this.portalCancel(sub.id)], keep: lives && !!sub.cancel_at && ["Keep the plan", () => this.portalKeep(sub.id)],
        ok: card !== "ok" && ["It pays from now on", () => this.card(id, "ok")], declined: card !== "declined" && ["It declines from now on", () => this.card(id, "declined")], confirm: card !== "confirm" && ["It wants to have every payment confirmed from now on", () => this.card(id, "confirm")],
        month: lives && ["A month passes, for this customer alone", () => this.pass(31, id)], retry: !!open.length && lives && ["Stripe tries the open invoice once more", () => this.retry(sub.id)], end: !!open.length && lives && ["Stripe gives up, and ends the plan", () => this.giveUp(sub.id)], unpaid: !!open.length && lives && sub.status !== "unpaid" && ["Stripe gives up, and leaves the plan unpaid", () => this.giveUp(sub.id, "unpaid")],
      }, links = (...names: string[]) => names.flatMap(name => (can[name] ? [[can[name][0], `?do=${name}${rest}`] as [string, string]] : []));
      if (act) { const does = can[act]; if (does) does[1](); return go(`?${rest.slice(1)}`); }
      return show(`Portal of ${this.customers.get(id).email ?? "a customer who was deleted"}`, sub ? [`${this.products.get(price.product).name}, ${euros(price.unit_amount)} a ${price.recurring.interval}. The subscription is ${sub.status}.`, !lives ? `It ended on ${day(sub.ended_at)}.` : sub.cancel_at ? `It ends on ${day(sub.cancel_at)}.` : `The next payment is on ${day(ends(sub))}.`, `The bank ${{ ok: "pays", declined: "declines", confirm: "wants to have every payment confirmed" }[card]}.`] : ["There is no subscription."],
        ["", [...links("pay", "cancel", "keep"), ...(back ? [["Back to the app", back]] as [string, string][] : [])]], ["Invoices", mine.map(invoice => [`${day(invoice.created)}, ${euros(invoice.amount_due)}, ${invoice.status}`, `/invoice/${invoice.id}?back=${encodeURIComponent(url.href.slice(url.origin.length))}`])], ["What the bank does", links("ok", "declined", "confirm")], ["What time does", links("month", "retry", "end", "unpaid")]);
    }
    response.writeHead(404).end();
  }
}

export const alive = (sub: any) => !["canceled", "incomplete_expired"].includes(sub.status);
/** The end of the period that is running. */
export const ends = (sub: any): number => sub.items.data[0].current_period_end;
const idIn = (text: string) => text.split(/[/?]/).findLast(part => /^(cs|in)_/.test(part)) ?? text;
const plain = (value: any) => (value === "true" ? true : value === "false" ? false : value === "" ? null : value);
function merge(into: any, from: any) { for (const [name, value] of Object.entries<any>(from)) if (name === "allowed_updates") into[name] = list(value); else if (typeof value === "object") merge((into[name] ??= {}), value); else into[name] = plain(value); }
/** "items[0][price]=x" is { items: { 0: { price: "x" } } }. */
function read(form: string): any {
  const root: any = {};
  for (const [name, value] of new URLSearchParams(form)) {
    const path = name.replaceAll("]", "").split("["), at = path.slice(0, -1).reduce((object, part) => (object[part || Object.keys(object).length] ??= {}), root);
    at[path.at(-1) || Object.keys(at).length] = value;
  }
  return root;
}
