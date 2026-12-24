/**
 * A Stripe account in memory, behind a real HTTP server. It answers the way the documentation says Stripe does: a hundred things
 * at most, the newest first, references as ids until they are asked for, and an error for a parameter that does not exist.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const LISTS: Record<string, { right: string; filters: string[] }> = {
  "/v1/customers": { right: "customer_read", filters: ["created", "email"] }, "/v1/subscriptions": { right: "subscription_read", filters: ["created", "customer", "price", "status"] },
  "/v1/checkout/sessions": { right: "checkout_session_read", filters: ["created", "customer", "payment_intent", "status", "subscription"] }, "/v1/invoices": { right: "invoice_read", filters: ["created", "customer", "status", "subscription"] },
  "/v1/charges": { right: "charge_read", filters: ["created", "customer", "payment_intent"] }, "/v1/refunds": { right: "charge_read", filters: ["created", "charge", "payment_intent"] },
  "/v1/prices": { right: "plan_read", filters: ["active", "created", "product"] }, "/v1/products": { right: "product_read", filters: ["active", "created"] },
  "/v1/disputes": { right: "dispute_read", filters: ["created", "charge", "payment_intent"] },
  "/v1/events": { right: "event_read", filters: ["created", "type", "types"] }, "/v1/subscription_items": { right: "subscription_read", filters: ["subscription"] },
  "/v1/invoice_payments": { right: "invoice_read", filters: ["invoice", "payment", "status"] },
};
/** From here on a charge does not say any more which invoice it paid. */
const BASIL = "2025-03-31.basil";
/** Left out of an answer until somebody asks for them. */
const HIDDEN: Record<string, string[]> = { invoice: ["payments"], price: ["tiers", "currency_options"], "checkout.session": ["line_items"] };
const copy = <T>(value: T): T => structuredClone(value);

/** An answer that is not the one that was hoped for. `after` is how many seconds it asks to wait, `to` where it wants to send the caller. */
export interface Trouble { status: number; message?: string; code?: string; after?: number; to?: string; /** In place of JSON. */ text?: string; /** It begins, and never comes to an end. */ endless?: boolean }

export class FakeStripe {
  readonly lists = new Map<string, any[]>(Object.keys(LISTS).map(path => [path, []]));
  readonly coupons = new Map<string, any>();
  readonly keys = new Set(["rk_live_working1234567890", "rk_live_another1234567890"]);
  readonly denied = new Set<string>();
  /** What the next requests get, before it answers normally again. */
  readonly trouble: (number | Trouble)[] = [];
  /** How far this Stripe's clock is ahead, in milliseconds. */
  ahead = 0;
  asked: string[] = [];
  /** How it was asked, by method and host. */
  readonly ways = new Set<string>();
  /** Versions of its interface that it does not answer in. */
  readonly forgotten = new Set<string>();
  /** Runs before each answer, to change something in the middle of a read. */
  before?: (path: string) => unknown;
  private server?: Server;
  private readonly sorted = new Map<string, { given: any[]; list: any[] }>();

  async start(port = 0): Promise<string> {
    this.server = createServer(async (request, response) => {
      this.ways.add(`${request.method} ${request.headers.host}`);
      const url = new URL(request.url!, "http://stripe.test"), answer = await this.answer(request.method!, url, request.headers.authorization ?? "", String(request.headers["stripe-version"] ?? ""));
      response.writeHead(answer.status, { "content-type": "application/json", date: new Date(Date.now() + this.ahead).toUTCString(), ...answer.headers });
      if (!answer.endless) return void response.end(answer.text ?? JSON.stringify(answer.body));
      const more = setInterval(() => response.write(" "), 10); response.on("close", () => clearInterval(more));
    });
    await new Promise<void>(resolve => this.server!.listen(port, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() { this.server?.closeAllConnections(); return new Promise(resolve => this.server ? this.server.close(resolve) : resolve(undefined)); }

  add(path: string, ...objects: any[]) { this.lists.get(path)!.push(...objects); return objects[0]; }
  find(id: string): any { for (const list of this.lists.values()) { const found = list.find(item => item.id === id); if (found) return found; } return this.coupons.get(id); }

  /** The newest first. A large list is put in order once, and not for every page of it. */
  private inOrder(path: string): any[] {
    const given = this.lists.get(path)!, known = this.sorted.get(path);
    if (known && known.given.length === given.length && known.given.every((item, index) => item === given[index])) return known.list;
    const list = [...given].sort((a, b) => b.created - a.created);
    if (list.length > 5_000) this.sorted.set(path, { given: [...given], list });
    return list;
  }

  private async answer(method: string, url: URL, authorization: string, version: string): Promise<{ status: number; body?: any; text?: string; endless?: boolean; headers?: Record<string, string> }> {
    const error = (status: number, message: string, code?: string) => ({ status, body: { error: { type: "invalid_request_error", message, ...(code ? { code } : {}) } } });
    this.asked.push(`${url.pathname}${decodeURIComponent(url.search)}`);
    await this.before?.(url.pathname);
    const next = this.trouble.shift(), trouble = typeof next === "number" ? { status: next } : next;
    if (trouble) return { ...error(trouble.status, trouble.message ?? "Try again later", trouble.code), text: trouble.text, endless: trouble.endless, headers: { ...(trouble.after ? { "retry-after": String(trouble.after) } : {}), ...(trouble.to ? { location: trouble.to } : {}) } };
    const key = authorization.replace("Bearer ", "");
    if (!this.keys.has(key)) return error(401, `Invalid API Key provided: ${key.slice(0, 11)}*****`);
    if (method !== "GET") return error(405, "This account can only be read");
    if (this.forgotten.has(version)) return error(400, `Invalid Stripe API version: ${version}`);

    const lines = /^\/v1\/(?:invoices\/(\w+)\/lines|checkout\/sessions\/(\w+)\/line_items)$/.exec(url.pathname), path = lines ? "" : Object.keys(LISTS).find(item => url.pathname === item || url.pathname.startsWith(`${item}/`));
    if (!lines && !path) return error(404, `Unrecognized request URL (GET: ${url.pathname}).`);
    const { right, filters } = lines ? { right: lines[1] ? "invoice_read" : "checkout_session_read", filters: [] as string[] } : LISTS[path!];
    if (this.denied.has(right)) return error(403, `The provided key '${key.slice(0, 11)}*****' does not have the required permissions for this endpoint. Having the 'rak_${right}' permission would allow this request to continue.`);

    const expand = url.searchParams.getAll("expand[]"), deep = expand.find(item => item.split(".").length > 4);
    if (deep) return error(400, `You cannot expand more than 4 levels of a property. The property you expanded is ${deep}.`);
    const id = path && url.pathname.length > path.length ? decodeURIComponent(url.pathname.slice(path.length + 1)) : null;
    for (const name of new Set(url.searchParams.keys())) if (![...(id ? [] : ["limit", "starting_after", "ending_before", ...filters]), "expand"].includes(name.replace(/\[.*$/, ""))) return error(400, `Received unknown parameter: ${name}`, "parameter_unknown");
    if (id) { const found = this.lists.get(path!)!.find(item => item.id === id); return found ? { status: 200, body: this.show(found, expand, version) } : error(404, `No such object: '${id}'`, "resource_missing"); }

    let all = lines ? (lines[1] ? this.find(lines[1])?.lines.data : this.find(lines[2])?.line_items?.data) ?? [] : path === "/v1/invoice_payments" ? this.lists.get("/v1/invoices")!.flatMap(item => item.payments?.data ?? []) : this.inOrder(path!);
    const given = (name: string) => url.searchParams.get(name), gte = given("created[gte]"), lt = given("created[lt]"), lte = given("created[lte]"), paid = given("payment[payment_intent]"), active = given("active"), types = url.searchParams.getAll("types[]"), state = given("status");
    if (gte) all = all.filter((item: any) => item.created >= Number(gte));
    if (lt) all = all.filter((item: any) => item.created < Number(lt));
    if (lte) all = all.filter((item: any) => item.created <= Number(lte));
    if (paid) all = all.filter((item: any) => item?.payment?.payment_intent === paid);
    if (active) all = all.filter((item: any) => String(item.active ?? true) === active);
    if (types.length > 20) return error(400, "types may hold 20 names at most");
    if (types.length) all = all.filter((item: any) => types.includes(item.type));
    for (const name of ["customer", "charge", "payment_intent", "subscription"]) if (given(name)) all = all.filter((item: any) => item[name] === given(name));
    if (path === "/v1/subscriptions" ? state !== "all" : state) all = all.filter((item: any) => (state ? item.status === state : item.status !== "canceled"));
    const after = given("starting_after"), from = after ? all.findIndex((item: any) => item.id === after) + 1 : 0, limit = Number(given("limit") ?? 10);
    if (after && !from) return error(400, `No such object: '${after}'`, "resource_missing");
    if (limit > 100) return error(400, "This value must be less than or equal to 100");
    return { status: 200, body: { object: "list", url: url.pathname, has_more: all.length > from + limit, data: this.show({ data: all.slice(from, from + limit) }, expand, version).data } };
  }

  private show(object: any, expand: string[], version: string): any {
    const shown = copy(object);
    for (const item of shown.object === undefined ? shown.data : [shown]) {
      if (item?.object === "product") item.active ??= true;
      if (item?.object === "charge" && version < BASIL) item.invoice ??= this.lists.get("/v1/invoices")!.find(bill => bill?.payments?.data?.some?.((part: any) => part?.payment?.payment_intent === item.payment_intent))?.id ?? null;
    }
    const hide = (value: any, path: string): void => {
      if (Array.isArray(value)) return value.forEach(item => hide(item, path));
      if (!value || typeof value !== "object") return;
      for (const [name, item] of Object.entries(value)) { const at = path ? `${path}.${name}` : name; if (HIDDEN[value.object]?.includes(name) && !expand.some(want => want === at || want.startsWith(`${at}.`))) delete value[name]; else hide(item, at); }
    };
    const open = (value: any, [name, ...rest]: string[]): void => {
      if (Array.isArray(value)) return value.forEach(item => open(item, [name, ...rest]));
      if (!value || typeof value !== "object" || !(name in value)) return;
      const fetch = (item: any) => { if (typeof item !== "string") return item; const found = this.find(item); return found ? copy(found) : item; };
      value[name] = Array.isArray(value[name]) ? value[name].map(fetch) : fetch(value[name]);
      if (rest.length) open(value[name]?.object === "list" && rest[0] !== "data" ? value[name].data : value[name], rest);
    };
    for (const path of expand) open(shown, path.split("."));
    hide(shown, "");
    // What an opened reference holds itself stays an id, unless that was asked for too.
    return shown;
  }
}

/** What nobody expects in a field: a hole, another kind of thing, a number without end, and text that Postgres or a page could choke on. */
const UNKIND = [undefined, null, "", `\u0000\ud800'"\\$1%\u202e</script>${"x".repeat(9_000)}`, 0, -1, 1.5, 1e300, true, [], {}, [null, 7, "x", {}], { id: 7, data: 7 }, { data: [null, 7, "x", {}, [[]]] }];
function* places(value: any, path: string[] = []): Generator<string[]> { if (value && typeof value === "object") for (const name of Object.keys(value)) { yield [...path, name]; yield* places(value[name], [...path, name]); } }
/**
 * The same thing over and over, each time with one place in it broken. Each has an id of its own, apart from those whose id is
 * what is broken, and those come first. `share` leaves only every so many of them, and still each place and each way.
 */
export function brokenIn(object: any, share = UNKIND.length): any[] {
  const all = [...places(object)].flatMap((path, place) => UNKIND.flatMap((value, index) => {
    if ((place + index) % share) return [];
    const one = copy(object); let at = one;
    for (const name of path.slice(0, -1)) at = at[name];
    if (path.join() !== "id" && one.id) one.id += `_${path.join("_")}_${index}`.replaceAll("[]", "");
    if (value === undefined) delete at[path.at(-1)!]; else at[path.at(-1)!] = value;
    return one;
  }));
  return all.sort((a, b) => Number(typeof a.id === "string" && a.id.length > 1) - Number(typeof b.id === "string" && b.id.length > 1));
}

/* The things in it, in the shape of version 2026-12-16. */

let counter = 0;
/** As long as the real ones, so that they are known as the numbers of payments. */
const next = (prefix: string) => `${prefix}_${String(++counter).padStart(14, "0")}`;
export const seconds = (date: Date | string | number) => Math.floor(new Date(date).getTime() / 1000);

export const price = (amount: number | null, more: any = {}): any => ({ id: next("price"), object: "price", active: true, billing_scheme: "per_unit", created: seconds("2025-01-01"), currency: "sek", product: next("prod"), type: "recurring", tiers_mode: null, transform_quantity: null,
  unit_amount: amount, unit_amount_decimal: amount === null ? null : String(amount), tax_behavior: "exclusive", ...more, recurring: { interval: "month", interval_count: 1, usage_type: "licensed", meter: null, trial_period_days: null, ...more.recurring } });

export const customer = (created: string, metadata: Record<string, string> = {}, more: any = {}): any =>
  ({ id: next("cus"), object: "customer", created: seconds(created), currency: "sek", discount: null, email: "anna.svensson@example.com", name: "Anna Svensson", livemode: true, metadata, ...more });

export const subscription = (customer: any, items: [any, number?, any?][], start: string, more: any = {}): any => {
  const id = next("sub"), created = seconds(start);
  return { id, object: "subscription", cancel_at: null, cancel_at_period_end: false, canceled_at: null, created, currency: "sek", customer: customer.id, default_tax_rates: [], discounts: [], ended_at: null, latest_invoice: null, livemode: true, metadata: {}, pause_collection: null, start_date: created, status: "active", trial_end: null, trial_start: null, ...more,
    items: { object: "list", has_more: false, data: items.map(([price, quantity = 1, item = {}]) => ({ id: next("si"), object: "subscription_item", created, current_period_start: created, current_period_end: created + 30 * 86_400, current_trial: null, discounts: [], metadata: {}, price, quantity: price.recurring.usage_type === "metered" ? undefined : quantity, subscription: id, tax_rates: [], ...item })) } };
};

interface Line { amount: number; from: string; to: string; price: any; proration?: boolean; quantity?: number; taxes?: any[]; discounts?: { amount: number; discount: string }[]; fee?: boolean }
export const invoice = (subscription: any, lines: Line[], more: any = {}): any => {
  const id = next("in"), total = lines.reduce((sum, line) => sum + line.amount - (line.discounts ?? []).reduce((all, item) => all + item.amount, 0) + (line.taxes ?? []).reduce((all, tax) => all + (tax.tax_behavior === "exclusive" ? tax.amount : 0), 0), 0);
  const paid = more.paid_at ? seconds(more.paid_at) : lines.length ? seconds(lines[0].from) : 0, payment = more.payment ?? (total > 0 ? next("pi") : null), { paid_at: _paid, payment: _payment, ...rest } = more;
  return { id, object: "invoice", amount_paid: Math.max(0, total), billing_reason: "subscription_cycle", created: paid, currency: subscription?.currency ?? "sek", customer: subscription?.customer ?? null, livemode: true, metadata: {}, status: "paid", status_transitions: { finalized_at: paid, paid_at: paid },
    parent: subscription ? { type: "subscription_details", quote_details: null, subscription_details: { metadata: subscription.metadata, subscription: subscription.id } } : null,
    payments: { object: "list", has_more: false, data: payment ? [{ id: next("inpay"), object: "invoice_payment", amount_paid: Math.max(0, total), amount_requested: total, created: paid, currency: "sek", invoice: id, is_default: true, status: "paid", payment: { type: "payment_intent", payment_intent: payment }, status_transitions: { canceled_at: null, paid_at: paid } }] : [] },
    lines: { object: "list", has_more: false, data: lines.map(line => ({ id: next("il"), object: "line_item", amount: line.amount, currency: "sek", discount_amounts: line.discounts ?? [], discounts: [], metadata: {}, period: { start: seconds(line.from), end: seconds(line.to) }, quantity: line.quantity ?? 1, subtotal: line.amount, taxes: line.taxes ?? [],
      pricing: { type: "price_details", price_details: { price: line.price.id, product: line.price.product }, unit_amount_decimal: line.price.unit_amount_decimal },
      parent: line.fee || line.proration ? { type: "invoice_item_details", subscription_item_details: null, invoice_item_details: { invoice_item: next("ii"), proration: !!line.proration, proration_details: null, subscription: subscription?.id ?? null } }
        : { type: "subscription_item_details", invoice_item_details: null, subscription_item_details: { invoice_item: null, proration: false, proration_details: null, subscription: subscription.id, subscription_item: subscription.items.data[0].id } } })) }, ...rest };
};

export const charge = (amount: number, created: string, more: any = {}): any =>
  ({ id: next("ch"), object: "charge", amount, amount_captured: amount, amount_refunded: 0, billing_details: { email: "anna.svensson@example.com", name: "Anna Svensson" }, captured: true, created: seconds(created), currency: "sek", customer: null, livemode: true, metadata: {}, paid: true, payment_intent: next("pi"), payment_method_details: { type: "card" }, status: "succeeded", ...more });
export const refund = (charge: any, amount: number, created: string, more: any = {}): any =>
  ({ id: next("re"), object: "refund", amount, charge: charge.id, created: seconds(created), currency: charge.currency, customer: charge.customer, metadata: {}, payment_intent: charge.payment_intent, reason: null, status: "succeeded", ...more });
/** The buyer had their bank take it back. An invoice that was paid by a payment stands for its charge as well. */
export const dispute = (charge: any, amount: number, created: string, more: any = {}): any =>
  ({ id: next("dp"), object: "dispute", amount, balance_transactions: [], charge: charge.object === "invoice" ? next("ch") : charge.id, created: seconds(created), currency: charge.currency, evidence: { customer_email_address: "anna.svensson@example.com", customer_name: "Anna Svensson", customer_purchase_ip: "203.0.113.7" }, is_charge_refundable: false, livemode: true, metadata: {},
    payment_intent: charge.object === "invoice" ? charge.payments.data[0].payment.payment_intent : charge.payment_intent, reason: "fraudulent", status: "lost", ...more });
export const session = (created: string, more: any = {}): any =>
  ({ id: next("cs_live"), object: "checkout.session", amount_total: 0, client_reference_id: null, created: seconds(created), currency: "sek", customer: null, customer_details: { email: "anna.svensson@example.com", name: "Anna Svensson" }, invoice: null, livemode: true, metadata: {}, mode: "payment", payment_intent: null, payment_status: "paid", status: "complete", subscription: null, ...more });
/** What was sold in it, by the price and for how much. */
export const sold = (...lines: [price: any, amount: number][]): any => ({ object: "list", has_more: false, data: lines.map(([price, amount]) => ({ id: next("li"), object: "item", amount_discount: 0, amount_subtotal: amount, amount_tax: 0, amount_total: amount, currency: price.currency, description: "Whatever stands on it", price: copy(price), quantity: 1 })) });
export const event = (type: string, object: any, created: string | number | Date, before?: any): any =>
  ({ id: next("evt"), object: "event", api_version: "2024-06-20", created: seconds(created), livemode: true, type, data: { object: copy(object), ...(before ? { previous_attributes: before } : {}) } });

/**
 * A shop whose past stands in the lists that a key reads, and in `told` as the messages that a webhook sends. An invoice in such a
 * message does not say with which payment it was paid, as at Stripe since 2025. Every `at` is in seconds.
 */
export function shopAt(stripe: FakeStripe) {
  const told: any[] = [], iso = (at: number) => new Date(at * 1000).toISOString(), tell = (type: string, object: any, at: number, before?: any) => { told.push(event(type, object, at * 1000, before)); };
  const plan = (whose: any, of: any, at: number, more = {}) => stripe.add("/v1/subscriptions", subscription(whose, [[of]], iso(at), more));
  /** A payment, with the charge that Stripe lists. */
  const paid = (amount: number, at: number, whose: any, more: any = {}) => {
    const made = stripe.add("/v1/charges", charge(amount, iso(at), { customer: whose?.id ?? null, ...more }));
    tell("payment_intent.succeeded", { id: made.payment_intent, object: "payment_intent", amount, amount_received: amount, created: at - 9, currency: made.currency, customer: made.customer, latest_charge: made.id, metadata: made.metadata, status: "succeeded" }, at);
    return made;
  };
  const billed = (of: any, amount: number, at: number, why: string, parts: [number, number][] = [[amount, at]], currency = "sek") => {
    const whose = { id: of.customer }, payments = amount ? parts.map(([part, when]) => ({ part, when, by: paid(part, when, whose, { currency }).payment_intent as string })) : [], end = at + 30 * 86_400;
    const made = stripe.add("/v1/invoices", invoice({ ...of, currency }, [{ amount, from: iso(at), to: iso(end), price: of.items.data[0].price }], { billing_reason: why, paid_at: iso(at) })), { payments: _hidden, ...seen } = made;
    made.payments.data = payments.map(({ part, when, by }) => ({ id: `inpay_${by}`, object: "invoice_payment", amount_paid: part, amount_requested: part, created: when, currency, invoice: made.id, is_default: true, status: "paid", payment: { type: "payment_intent", payment_intent: by }, status_transitions: { canceled_at: null, paid_at: when } }));
    for (const part of made.payments.data) tell("invoice_payment.paid", part, part.status_transitions.paid_at);
    tell("invoice.paid", seen, at); return made;
  };
  const gave = (made: any, amount: number, at: number) => { const before = made.amount_refunded; made.amount_refunded += amount; stripe.add("/v1/refunds", refund(made, amount, iso(at))); tell("charge.refunded", made, at, { amount_refunded: before }); };
  const chargeOf = (bill: any, part = 0) => stripe.lists.get("/v1/charges")!.find(made => made.payment_intent === bill.payments.data[part].payment.payment_intent);
  return { told, tell, plan, paid, billed, gave, chargeOf };
}
