/**
 * Made-up servers of the companies that take payments. Each answers like the real one, with the examples of its own
 * documentation in it, page by page, with its limits and its errors. To try out a whole install with them:
 *
 *   node tests/fake-providers.ts
 *
 * It prints the line CALL_INSTEAD for the settings, and a key for each of them to paste.
 */
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

export const example = (provider: string): Record<string, any> => JSON.parse(readFileSync(new URL(`./providers/${provider}.json`, import.meta.url), "utf8"));
const copy = <T>(value: T): T => structuredClone(value);

/** What goes wrong with one question: a status, a page in HTML, nothing at all, half an answer, a long wait, or an object without its fields. */
export type Trouble = number | "html" | "empty" | "cut" | "slow" | "hollow" | Reply;
export interface Reply { status?: number; body?: unknown; headers?: Record<string, string> }
export interface Ask { method: string; path: string; query: URLSearchParams; headers: IncomingMessage["headers"]; body: string; test: boolean }

export abstract class FakeProvider {
  /** Which addresses it stands for. The second is the one for tests. */
  abstract readonly origins: readonly string[];
  /** What was asked: "GET /orders?page=1". */ readonly asked: string[] = [];
  /** What goes wrong with the next questions, one after the other. Null lets one through. */ trouble: (Trouble | null)[] = [];
  /** Called before each answer, for something that happens over there in between. */ before?: (ask: Ask) => unknown;
  /** How many questions a minute it takes before it says 429. */ perMinute = Infinity;
  /** Keys and what they may do. */ readonly keys = new Map<string, { test?: boolean; rights?: string[] }>();
  private server?: Server; private times: number[] = []; port = 0;

  abstract answer(ask: Ask): Reply | Promise<Reply>;
  /** What a person would paste to connect it. */ abstract readonly given: Record<string, string>;
  /** Where its payments are, for changing one. */ abstract money(): any[];
  /** Sells something once for 12.50 EUR, with 2.50 of tax in it, and gives the id of the payment. `number` makes it another one. */ abstract sold(number: number, at: number): string;
  /** Gives 5.00 of it back. */ abstract giveBack(payment: string, at: number): void;
  /** Sells so many times, one every `step` milliseconds. */
  sell(many: number, from: number, step = 60_000, first = 1): string[] { return Array.from({ length: many }, (_, index) => this.sold(first + index, from + index * step)); }
  /** What it says when it gets too many questions. */ busy(): Reply { return { status: 429, body: { error: "too_many_requests" }, headers: { "retry-after": "1" } }; }

  async start(port = 0): Promise<this> {
    this.server = createServer((request, response) => { void this.serve(request, response); });
    await new Promise<void>(resolve => this.server!.listen(port, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }
  async stop() { this.server?.closeAllConnections(); await new Promise(resolve => (this.server ? this.server.close(resolve) : resolve(null))); }
  /** The address to call in its place. */
  instead(url: URL): string | undefined { const index = this.origins.indexOf(url.origin); return index < 0 ? undefined : `http://127.0.0.1:${this.port}${index ? "/~test" : ""}`; }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const url = new URL(request.url ?? "/", "http://x"), test = url.pathname.startsWith("/~test"), path = test ? url.pathname.slice(6) : url.pathname;
    const ask: Ask = { method: request.method ?? "GET", path, query: url.searchParams, headers: request.headers, body: Buffer.concat(parts).toString(), test }, now = Date.now();
    this.asked.push(`${ask.method} ${path}${url.search}`);
    this.times = [...this.times.filter(time => time > now - 60_000), now];
    let reply: Reply, trouble = this.trouble.shift() ?? null;
    if (trouble === "slow") { await new Promise(resolve => setTimeout(resolve, 1_500)); trouble = null; }
    try { await this.before?.(ask); reply = this.times.length > this.perMinute ? this.busy() : typeof trouble === "number" ? { status: trouble, body: { error: "made up" } } : trouble && typeof trouble === "object" ? trouble : await this.answer(ask); }
    catch (error) { reply = { status: 500, body: { error: String(error) } }; }
    const text = trouble === "html" ? "<!DOCTYPE html><html><body><h1>Just a moment...</h1></body></html>" : trouble === "empty" ? "" : trouble === "hollow" ? "{}" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {});
    if (response.destroyed) return;
    response.writeHead(reply.status ?? 200, { "content-type": trouble === "html" ? "text/html" : "application/json", ...reply.headers, ...(trouble === "cut" ? { "content-length": String(Buffer.byteLength(text) + 100) } : {}) });
    if (trouble === "cut") { response.write(text.slice(0, Math.ceil(text.length / 2))); setTimeout(() => response.destroy(), 20); } else response.end(text);
  }
  protected keyIn(ask: Ask): string { return /^Bearer (.+)$/.exec(ask.headers.authorization ?? "")?.[1] ?? ""; }
}

const uuid = (kind: number, number: number) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(number).padStart(12, "0")}`, digits = (number: number, long = 12) => String(number).padStart(long, "0"), iso = (at: number, end = "Z") => new Date(at).toISOString().replace("Z", end);
/** Whoever buys here has a name and an address, as with the real ones. */
const buyer = (number: number) => ({ name: `Buyer ${number}`, email: `buyer${number}@example.com` });
const byText = (field: string, down = false) => (a: any, b: any) => (a[field] === b[field] ? 0 : (a[field] ?? "") < (b[field] ?? "") !== down ? -1 : 1);

/** Polar: numbered pages, times with six decimals, and a version in a header. */
export class FakePolar extends FakeProvider {
  static opened = 0;
  /** Polar says of each product and each refund whose it is, and that is how the same account is known again. */
  readonly organization = uuid(9, ++FakePolar.opened);
  readonly origins = ["https://api.polar.sh", "https://sandbox-api.polar.sh"];
  readonly key = `polar_oat_${"a".repeat(43)}`; version = "2026-10";
  orders: any[] = []; subscriptions: any[] = []; refunds: any[] = []; disputes: any[] = [];
  constructor(filled = true) {
    super();
    this.keys.set(this.key, { rights: ["orders:read", "subscriptions:read", "refunds:read", "disputes:read"] });
    if (filled) { const files = example("polar"); this.orders = files["orders-list"].items; this.subscriptions = files["subscriptions-list"].items; this.refunds = files["refunds-list"].items; }
  }
  readonly given = { key: this.key };
  money() { return this.orders; }
  sold(number: number, at: number) {
    const id = uuid(1, number), time = iso(at, "000Z"), customer = uuid(2, number);
    this.orders.push({
      id, created_at: time, modified_at: time, status: "paid", paid: true, subtotal_amount: 1000, discount_amount: 0, net_amount: 1000, tax_amount: 250, total_amount: 1250, applied_balance_amount: 0, due_amount: 1250, refunded_amount: 0, refunded_tax_amount: 0, currency: "eur", billing_reason: "purchase", billing_name: buyer(number).name, billing_address: { line1: "1 Example Street", postal_code: "94103", city: "Example", state: null, country: "DE" }, seats: null,
      customer_id: customer, product_id: uuid(3, 1), discount_id: null, subscription_id: null, checkout_id: uuid(4, number), metadata: {}, custom_field_data: {}, customer: { id: customer, metadata: {}, external_id: null, ...buyer(number) }, product: { id: uuid(3, 1), name: "Handbook", organization_id: this.organization, metadata: {} }, discount: null, subscription: null, items: [],
    });
    return id;
  }
  giveBack(payment: string, at: number) {
    const order = this.orders.find(({ id }) => id === payment);
    Object.assign(order, { status: "partially_refunded", refunded_amount: 400, refunded_tax_amount: 100, modified_at: iso(at, "000Z") });
    this.refunds.push({ created_at: iso(at, "000Z"), modified_at: iso(at, "000Z"), id: payment.replace(/^0{7}1/, "00000009"), metadata: {}, status: "succeeded", reason: "customer_request", amount: 400, tax_amount: 100, currency: order.currency, organization_id: this.organization, order_id: payment, subscription_id: null, customer_id: order.customer_id, revoke_benefits: false, dispute: null });
  }
  override busy(): Reply { return { status: 429, body: { error: "RateLimitExceeded", detail: "Too many requests" }, headers: { "retry-after": "2" } }; }
  answer({ path, query, headers, test, ...ask }: Ask): Reply {
    const list = /^\/v1\/(orders|subscriptions|refunds|disputes)(\/?)([\w-]*)$/.exec(path), wanted = headers["polar-version"];
    if (wanted && wanted !== this.version) return { status: 404, body: { detail: "Not Found" } };
    const version = { "polar-version": String(wanted ?? this.version) };
    if (list && !list[2]) return { status: 307, headers: { location: `${path}/` } };
    const key = this.keys.get(this.keyIn({ path, query, headers, test, ...ask }));
    if (!headers.authorization) return { status: 401, body: { error: "Unauthorized", detail: "Unauthorized" }, headers: version };
    if (!key || Boolean(key.test) !== test) return { status: 401, body: { error: "invalid_token", error_description: "The access token provided is expired, revoked, malformed, or invalid for other reasons." }, headers: version };
    if (!list) return { status: 404, body: { detail: "Not Found" }, headers: version };
    if (!key.rights?.includes(`${list[1]}:read`)) return { status: 403, body: { error: "insufficient_scope", error_description: `The request requires higher privileges than provided by the access token. Required scopes: ${list[1]}:read` }, headers: version };
    if (list[3]) { const one = (this as unknown as Record<string, any[]>)[list[1]].find(({ id }) => id === list[3]); return one ? { body: one, headers: version } : { status: 404, body: { error: "ResourceNotFound", detail: "Not found" }, headers: version }; }
    const limit = Number(query.get("limit") ?? 10), page = Number(query.get("page") ?? 1), sorting = query.get("sorting") ?? "-created_at", after = query.get("created_after");
    if (limit > 100 || limit < 1 || page < 1) return { status: 422, body: { detail: [{ loc: ["query", "limit"], msg: "Input should be less than or equal to 100" }] }, headers: version };
    const among = (name: string, field = name) => { const values = query.getAll(name); return (item: any) => !values.length || values.includes(item[field]); }, status = among("status"), id = among("id"), subscription = among("subscription_id");
    const found = (this as unknown as Record<string, any[]>)[list[1]].filter(item => status(item) && id(item) && subscription(item) && (!after || Date.parse(item.created_at) > Date.parse(after))).sort(byText(sorting.replace(/^-/, ""), sorting.startsWith("-")));
    return { body: { items: found.slice((page - 1) * limit, page * limit), pagination: { total_count: found.length, max_page: Math.ceil(found.length / limit) } }, headers: version };
  }
}

/** Paddle: pages by the last id, amounts as text, 240 questions a minute for everybody, and 403 for a key that it does not know. */
export class FakePaddle extends FakeProvider {
  readonly origins = ["https://api.paddle.com", "https://sandbox-api.paddle.com"];
  readonly key = ["pdl_live", `apikey_01${"a".repeat(24)}`, "B".repeat(22), "cc1"].join("_"); readonly testKey = this.key.replace("live", "sdbx");
  transactions: any[] = []; subscriptions: any[] = []; adjustments: any[] = []; /** What the next bill of a subscription comes to, by its id. */ next = new Map<string, any>(); expires: string | null = null; /** Whose account this is. */ account = "slr_01k1e8w9df9pz73s399svdkxtg";
  constructor(filled = true) {
    super();
    const rights = ["transaction.read", "subscription.read", "adjustment.read"];
    this.keys.set(this.key, { rights }); this.keys.set(this.testKey, { rights, test: true });
    if (filled) { const files = example("paddle"); this.transactions = files["transactions-list"].data; this.subscriptions = files["subscriptions-list"].data; this.adjustments = files["adjustments-list"].data; }
  }
  readonly given = { key: this.key };
  money() { return this.transactions; }
  sold(number: number, at: number) {
    const id = `txn_01${digits(number, 24)}`, time = iso(at, "123456Z"), totals = { subtotal: "1000", tax: "250", discount: "0", total: "1250" };
    this.transactions.push({
      id, status: "completed", customer_id: `ctm_01${digits(number, 24)}`, address_id: "add_01", business_id: null, custom_data: null, origin: "web", collection_mode: "automatic", subscription_id: null, invoice_number: `7-${number}`, billing_period: null, currency_code: "EUR", discount_id: null, created_at: time, updated_at: time, billed_at: time,
      items: [{ price: { id: "pri_01once", product_id: "pro_01once", billing_cycle: null, unit_price: { amount: "1000", currency_code: "EUR" } }, quantity: 1, proration: null }], details: { totals: { ...totals, grand_total: "1250", fee: "63", credit: "0", balance: "0", currency_code: "EUR" }, line_items: [{ id: "txnitm_01", price_id: "pri_01once", quantity: 1, totals, product: { id: "pro_01once", name: "Handbook" }, proration: null }] },
      payments: [{ amount: "1250", status: "captured", captured_at: time, method_details: { type: "card", card: { type: "visa", last4: "4242", cardholder_name: buyer(number).name } } }], checkout: { url: `https://shop.example.com/pay?_ptxn=${id}` },
    });
    return id;
  }
  giveBack(payment: string, at: number) {
    const paid = this.transactions.find(({ id }) => id === payment), time = iso(at, "123456Z"), totals = { subtotal: "400", tax: "100", total: "500", fee: "0", earnings: "400", currency_code: paid.currency_code };
    this.adjustments.push({ id: payment.replace("txn", "adj"), action: "refund", type: "partial", transaction_id: payment, subscription_id: null, customer_id: paid.customer_id, reason: "error", currency_code: paid.currency_code, status: "approved", items: [], totals, payout_totals: totals, created_at: time, updated_at: time });
    paid.updated_at = time;
  }
  private no(status: number, code: string): Reply { return { status, body: { error: { type: "request_error", code, detail: "Made up.", documentation_url: "https://developer.paddle.com/errors" }, meta: { request_id: "x" } }, ...(status === 429 ? { headers: { "retry-after": "60" } } : {}) }; }
  override busy() { return this.no(429, "too_many_requests"); }
  answer(ask: Ask): Reply {
    const { path, query, test } = ask, given = this.keyIn(ask), known = this.keys.get(given), key = known && Boolean(known.test) === test ? known : undefined, what = path.split("/")[1], one = path.split("/")[2];
    if (path === "/") return { body: { data: { api: { name: "Paddle API", version: "1", environment: test ? "sandbox" : "production" }, caller: key ? { auth_type: "api_key", account: { id: this.account, name: "Sam Miller" }, permissions: key.rights } : { auth_type: null, account: null, permissions: [] } }, meta: { request_id: "x" } } };
    if (!given) return this.no(403, "forbidden");
    if (!key) return this.no(403, "invalid_token");
    if (what === "api-keys") return { body: { data: { id: one, name: "FrondSight", status: "active", expires_at: this.expires, permissions: key.rights } } };
    if (!key.rights?.includes(`${what.replace(/s$/, "")}.read`)) return this.no(403, "forbidden");
    const all = (this as unknown as Record<string, any[]>)[what];
    if (!Array.isArray(all)) return this.no(404, "not_found");
    if (one) { const found = all.find(item => item.id === one); return found ? { body: { data: { ...found, ...(query.get("include") === "recurring_transaction_details" ? { recurring_transaction_details: found.scheduled_change ? null : this.next.get(one) ?? null } : {}) } } } : this.no(404, "not_found"); }
    const most = { transactions: 30, subscriptions: 200, adjustments: 50 }[what]!, size = Math.min(most, Number(query.get("per_page") ?? (what === "adjustments" ? 10 : 50))), [, field, way] = /^(\w+)\[(ASC|DESC)\]$/.exec(query.get("order_by") ?? "id[DESC]") ?? [];
    if (!field || (what !== "transactions" && field !== "id")) return this.no(400, "invalid_field");
    const among = (name: string) => { const values = query.get(name)?.split(","); return (item: any) => !values || values.includes(item[name]); }, filters = ["status", "action", "origin", "subscription_id", "id"].map(among), from = query.get("updated_at[GTE]");
    // Times with nine decimals are compared as text, the way the real one keeps them.
    const long = (time: string) => time.replace(/(?:\.(\d+))?Z$/, (_, digits = "") => `.${digits.padEnd(9, "0")}Z`), sorted = all.filter(item => filters.every(filter => filter(item)) && (!from || long(item.updated_at) >= long(from))).sort((a, b) => (byText(field)(a, b) || byText("id")(a, b)) * (way === "ASC" ? 1 : -1));
    const start = query.get("after") ? sorted.findIndex(item => item.id === query.get("after")) + 1 : 0, items = sorted.slice(start, start + size), more = start + size < sorted.length, next = new URL(`${this.origins[test ? 1 : 0]}${path}?${query}`);
    next.searchParams.set("after", items.at(-1)?.id ?? query.get("after") ?? "");
    return { body: { data: items, meta: { request_id: "x", pagination: { per_page: size, next: next.href, has_more: more, estimated_total: sorted.length } } } };
  }
}

/** Dodo Payments: pages from 0, an error with a code, and lists that can only be asked for by when something was made. */
export class FakeDodo extends FakeProvider {
  readonly origins = ["https://live.dodopayments.com", "https://test.dodopayments.com"];
  readonly key = ["dodo_live", `AbCd1234EfGh5678.${"s".repeat(24)}`].join("_"); readonly testKey = this.key.replace("live", "test"); readonly oldKey = `Zz9.${"k".repeat(40)}`;
  payments: any[] = []; subscriptions: any[] = []; refunds: any[] = []; disputes: any[] = []; brands: any[] = [{ brand_id: "bus_P3SXLcppjXgagmHS", business_id: "bus_P3SXLcppjXgagmHS", name: "Acme", enabled: true, archived_at: null }];
  /** False is how it was before December 2026: whatever is asked for, the newest come first. */ sorts: boolean | "no" = true; expires: string | null = null; scopes = ["payments:read", "subscriptions:read", "refunds:read", "disputes:read", "brands:read"]; /** Whose account this is. */ account = "bus_P3SXLcppjXgagmHS";
  /** What only a question about one of them tells. */ readonly more = new Map<string, any>();
  constructor(filled = true) {
    super();
    this.keys.set(this.key, { rights: this.scopes }); this.keys.set(this.testKey, { rights: this.scopes, test: true });
    if (filled) { const files = example("dodo"); this.payments = files["payments-list-made-up"].items; this.subscriptions = files["subscriptions-list-made-up"].items; this.refunds = files["refunds-list-made-up"].items; }
  }
  readonly given = { key: this.key };
  money() { return this.payments; }
  sold(number: number, at: number) {
    const id = `pay_${digits(number, 21)}`;
    this.payments.push({
      billing_country: "DE", brand_id: "bus_P3SXLcppjXgagmHS", created_at: iso(at), currency: "EUR", customer: { customer_id: `cus_${digits(number, 21)}`, ...buyer(number), metadata: {}, phone_number: null }, digital_products_delivered: false, has_license_key: false, includes_usage: false, is_multi_subscription: false, metadata: {}, payment_id: id, payment_provider: "dodo", retry_attempt: 0, service_periods: [], subscription_ids: [], total_amount: 1250,
      card_exp_month: "08", card_exp_year: "2029", card_last_four: "4242", card_network: "visa", card_type: "credit", charge_type: null, checkout_session_id: null, dispute_status: null, invoice_id: null, payment_method: "card", refund_status: null, status: "succeeded", subscription_id: null,
    });
    return id;
  }
  giveBack(payment: string, at: number) {
    const paid = this.payments.find(({ payment_id }) => payment_id === payment);
    paid.refund_status = "partial";
    this.refunds.push({ business_id: "bus_P3SXLcppjXgagmHS", created_at: iso(at), is_partial: true, payment_id: payment, refund_id: payment.replace("pay", "ref"), status: "succeeded", amount: 500, currency: paid.currency, reason: "Text of the shop" });
  }
  private no(status: number, code: string, message = "Made up."): Reply { return { status, body: { code, message }, ...(status === 429 ? { headers: { "retry-after": "3", "x-ratelimit-remaining": "0" } } : {}) }; }
  override busy() { return this.no(429, "RATE_LIMIT_EXCEEDED"); }
  answer(ask: Ask): Reply {
    const { path, query, test } = ask, known = this.keys.get(this.keyIn(ask)), [, what, one] = path.split("/");
    if (!known || Boolean(known.test) !== test) return this.no(401, "UNAUTHORIZED");
    if (known.rights?.includes("elsewhere")) return this.no(403, "IP_ADDRESS_NOT_ALLOWED");
    if (what === "me") return { body: { business_id: this.account, business_name: "Acme", live_mode: !test, credential: { type: "api_key", id: "AbCd1234EfGh5678", name: "FrondSight", scopes: known.rights, allowed_cidrs: [], created_at: "2026-12-20T10:00:00Z", expires_at: this.expires, never_expires: !this.expires } } };
    if (!known.rights?.includes(`${what}:read`)) return this.no(403, "INSUFFICIENT_PERMISSION", `This API key does not have the required permission. Required: ${what}:read. Scopes: [${known.rights}]`);
    const all = (this as unknown as Record<string, any[]>)[what], id = { payments: "payment_id", subscriptions: "subscription_id", refunds: "refund_id", disputes: "dispute_id", brands: "brand_id" }[what];
    if (!Array.isArray(all) || !id) return this.no(404, "NOT_FOUND");
    if (one) { const found = all.find(item => item[id] === one); return found ? { body: { ...found, ...this.more.get(one) } } : this.no(404, "NOT_FOUND"); }
    if (what === "brands") return { body: { items: all } };
    const size = Number(query.get("page_size") ?? 10), page = Number(query.get("page_number") ?? 0), from = query.get("created_at_gte"), to = query.get("created_at_lte"), up = this.sorts === true && query.get("sort_order") === "asc";
    if (this.sorts === "no" && query.has("sort_order")) return this.no(422, "UNPROCESSABLE_ENTITY");
    // How deep one may go is not said. Nobody should have to.
    if (size > 100 || page > 50) return this.no(422, "UNPROCESSABLE_ENTITY");
    const among = (name: string) => { const value = query.get(name); return (item: any) => !value || item[name] === value || (name === "subscription_id" && item.subscription_ids?.includes(value)); }, filters = ["status", "brand_id", "subscription_id"].map(among);
    const found = all.filter(item => filters.every(filter => filter(item)) && (!from || Date.parse(item.created_at) >= Date.parse(from)) && (!to || Date.parse(item.created_at) <= Date.parse(to))).sort((a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at) || (a[id] < b[id] ? -1 : 1)) * (up ? 1 : -1));
    return { body: { items: found.slice(page * size, (page + 1) * size) } };
  }
}

/** A shop with WooCommerce: it leaves out what a question did not ask for, and the second from which on it was asked for changes. */
export class FakeWooCommerce extends FakeProvider {
  readonly shop: string; readonly origins: string[];
  readonly key = `ck_${"a1b2".repeat(10)}`; readonly secret = ["cs", "c3d4".repeat(10)].join("_");
  orders: any[] = []; subscriptions: any[] | null = []; refunds: any[] = [];
  /** The version. Before 9.0 there is no list of refunds. */ version = 11.4; /** The server drops the header with the key. */ drops = false; /** So many at once is all that it can do. */ most = Infinity; /** Permalinks are plain, so every address is a page for people. */ plain = false;
  /** What its key may do. */ may: "read" | "orders" | "write" | "nothing" = "read";
  constructor(filled = true, shop = "https://shop.example.com") {
    super();
    this.shop = shop; this.origins = [new URL(shop).origin];
    if (filled) { const files = example("woocommerce"); this.orders = files["orders-list"]; this.refunds = files["refunds-list"]; this.subscriptions = [files.subscription]; }
  }
  get given() { return { shop: this.shop, key: this.key, secret: this.secret }; }
  money() { return this.orders; }
  sold(number: number, at: number) {
    const time = iso(at).slice(0, 19), person = { first_name: "Buyer", last_name: String(number), address_1: "1 Example Street", city: "Example", postcode: "94103", country: "DE", email: buyer(number).email, phone: "(555) 555-5555" };
    this.orders.push({
      id: 10_000 + number, parent_id: 0, number: String(10_000 + number), order_key: `wc_order_${number}`, created_via: "checkout", status: "completed", currency: "EUR", date_created_gmt: time, date_modified_gmt: time, date_paid_gmt: time, date_completed_gmt: time, discount_total: "0.00", total: "12.50", total_tax: "2.50", customer_id: 500 + number, customer_ip_address: "198.51.100.7", customer_note: "Leave it at the door", billing: person, shipping: person, payment_method: "stripe", transaction_id: `ch_${number}`,
      meta_data: [{ id: 1, key: "_billing_vat", value: "DE123456789" }], line_items: [{ id: number, name: "Handbook", product_id: 93, variation_id: 0, quantity: 1, total: "10.00", total_tax: "2.50", meta_data: [] }], refunds: [],
    });
    return String(10_000 + number);
  }
  giveBack(payment: string, at: number) {
    const order = this.orders.find(({ id }) => String(id) === payment), time = iso(at).slice(0, 19), id = 900_000 + Number(payment);
    this.refunds.push({ id, parent_id: order.id, date_created_gmt: time, amount: "5.00", reason: "Text of the shop", refunded_by: 1, refunded_payment: true, meta_data: [], line_items: [] });
    Object.assign(order, { date_modified_gmt: time, refunds: [...order.refunds, { id, reason: "Text of the shop", total: "-5.00" }] });
  }
  private no(status: number, code: string, message = "Sorry, you cannot list resources."): Reply { return { status, body: { code, message, data: { status } } }; }
  override busy(): Reply { return { status: 429, body: "Too many requests", headers: { "retry-after": "5" } }; }
  answer({ path, query, headers }: Ask): Reply {
    const route = /^(.*)\/wp-json\/wc\/v3\/(.*)$/.exec(path), base = new URL(this.shop).pathname.replace(/\/$/, "");
    if (!route || this.plain || route[1] !== base) return { status: this.plain ? 200 : 404, body: "<!DOCTYPE html><html><body>Hello world</body></html>", headers: { "content-type": "text/html; charset=UTF-8" } };
    const [user, password] = headers.authorization?.startsWith("Basic ") && !this.drops ? Buffer.from(headers.authorization.slice(6), "base64").toString().split(":") : [query.get("consumer_key"), query.get("consumer_secret")];
    if (user !== this.key) return this.no(401, "woocommerce_rest_cannot_view");
    if (password !== this.secret) return this.no(401, "woocommerce_rest_authentication_error", "Consumer secret is invalid.");
    if (this.may === "write") return this.no(401, "woocommerce_rest_authentication_error", "The API key provided does not have read permissions.");
    if (this.may === "nothing" || (this.may === "orders" && route[2] === "subscriptions")) return this.no(403, "woocommerce_rest_cannot_view");
    const of = /^orders\/(\d+)\/refunds$/.exec(route[2]), rows = of ? this.refunds.filter(refund => String(refund.parent_id) === of[1]) : route[2] === "orders" ? this.orders : route[2] === "subscriptions" ? this.subscriptions : route[2] === "refunds" && this.version >= 9 ? this.refunds : null;
    if (!rows) return this.no(404, "rest_no_route", "No route was found matching the URL and request method.");
    const size = Number(query.get("per_page") ?? 10), page = Number(query.get("page") ?? 1), after = query.get("modified_after"), include = query.get("include")?.split(","), fields = query.get("_fields")?.split(","), meta = query.get("include_meta")?.split(",");
    if (size > 100) return this.no(400, "rest_invalid_param", "Invalid parameter(s): per_page");
    if (after && /Z$|[+-]\d\d:\d\d$/.test(after)) return { body: [], headers: { "x-wp-total": "0", "x-wp-totalpages": "0" } };
    const changed = (item: any) => item.date_modified_gmt ?? "", byId = (a: any, b: any) => a.id - b.id, wanted = rows.filter(item => (!after || changed(item) > after) && (!include || include.includes(String(item.id)))).sort((a, b) => (query.get("orderby") === "modified" ? (changed(a) < changed(b) ? -1 : changed(a) > changed(b) ? 1 : byId(a, b)) : byId(a, b)) * (query.get("order") === "desc" ? -1 : 1));
    const shown = (item: any) => { const all = { ...item, ...(meta && item.meta_data ? { meta_data: item.meta_data.filter((entry: any) => meta.includes(entry.key)) } : {}) }; return fields ? Object.fromEntries(fields.filter(name => name in all).map(name => [name, all[name]])) : all; };
    const given = wanted.slice((page - 1) * size, page * size);
    if (given.length > this.most) return { status: 500, body: "<html><body>There has been a critical error on this website.</body></html>", headers: { "content-type": "text/html" } };
    return { body: copy(given.map(shown)), headers: { "x-wp-total": String(wanted.length), "x-wp-totalpages": String(Math.ceil(wanted.length / size)) } };
  }
}

/** Creem: the newest first, a page as large as it likes, and messages that wait to be fetched. */
export class FakeCreem extends FakeProvider {
  readonly origins = ["https://api.creem.io", "https://test-api.creem.io"];
  readonly key = `creem_${"a1B2c3D4".repeat(3)}`; readonly testKey = this.key.replace("creem_", "creem_test_");
  transactions: any[] = []; subscriptions: any[] = [];
  /** Its web addresses, and what waits in those that have none. */ readonly hooks: { id: string; url: string | null; events: string[]; secret: string; waiting: any[]; done: string[] }[] = [];
  /** Messages that went to an address. */ readonly sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  /** So many are on a page, whatever was asked for. */ most = 50;
  constructor(filled = true) {
    super();
    const rights = ["transactions:read", "subscriptions:read", "webhooks:read", "webhooks:write"];
    this.keys.set(this.key, { rights }); this.keys.set(this.testKey, { rights, test: true });
    if (filled) { const files = example("creem"); this.transactions = files["transactions-list-made-up"].items; this.subscriptions = files["subscriptions-list-made-up"].items; }
  }
  readonly given = { key: this.key };
  money() { return this.transactions; }
  sold(number: number, at: number) {
    const id = `tran_${digits(number, 20)}`;
    this.transactions.push({ id, mode: "prod", object: "transaction", amount: 1000, amount_paid: 1250, discount_amount: null, currency: "EUR", type: "payment", tax_country: "DE", tax_amount: 250, status: "paid", refunded_amount: null, order: `ord_${number}`, subscription: null, customer: `cust_${digits(number, 20)}`, description: "Payment", created_at: at });
    return id;
  }
  giveBack(payment: string) { Object.assign(this.transactions.find(({ id }) => id === payment), { status: "partialRefund", refunded_amount: 500 }); }
  /** Sends a message to everybody who wants it. */
  tell(kind: string, object: unknown, at = Date.now(), id = `evt_${randomBytes(8).toString("hex")}`) {
    const body = JSON.stringify({ id, eventType: kind, created_at: at, object });
    for (const { url, events, secret, waiting } of this.hooks.filter(hook => !hook.events.length || hook.events.includes(kind))) {
      const headers = { "creem-signature": createHmac("sha256", secret).update(body).digest("hex"), "content-type": "application/json" };
      if (url) this.sent.push({ url, body, headers }); else waiting.push({ id, object: "webhook_event", event_type: kind, created_at: iso(at), body, headers });
    }
    return body;
  }
  private no(status: number, error: string, message?: string): Reply { return { status, body: message ? { trace_id: "x", status, error, message: [message], timestamp: Date.now() } : { error } }; }
  override busy() { return { ...this.no(429, "Too Many Requests", "Slow down"), headers: { "retry-after": "2" } }; }
  answer({ method, path, query, headers, body, test }: Ask): Reply {
    const known = this.keys.get(String(headers["x-api-key"])), [, , what, one, more, event, last] = path.split("/"), may = `${what}:${method === "GET" || last === "ack" ? "read" : "write"}`;
    if (!known || Boolean(known.test) !== test) return this.no(401, "Unauthorized", "Invalid API Key");
    if (!known.rights?.includes(may)) return this.no(403, "Forbidden");
    if (what === "webhooks") {
      const hook = this.hooks.find(({ id }) => id === one), shown = ({ id, url, events }: any) => ({ id, store_id: "sto_exampleStore", name: "FrondSight", url, delivery_mode: url ? "http" : "cli", status: "enabled", events });
      if (!one && method === "POST") { const { url = null, events = [], delivery_mode } = JSON.parse(body); if (!url && delivery_mode !== "cli") return this.no(400, "Bad Request", "url should not be empty"); this.hooks.push({ id: `wh_${this.hooks.length + 1}example`, url, events, secret: `whsec_${randomBytes(16).toString("hex")}`, waiting: [], done: [] }); const made = this.hooks.at(-1)!; return { status: 201, body: { ...shown(made), secret: made.secret } }; }
      if (!one) return { body: { items: this.hooks.map(shown), pagination: { total_records: this.hooks.length, total_pages: 1, current_page: 1, next_page: null, prev_page: null } } };
      if (!hook) return this.no(404, "Not Found", "Webhook not found");
      if (method === "DELETE") { this.hooks.splice(this.hooks.indexOf(hook), 1); return { status: 204, body: "" }; }
      if (more === "secret") return { body: { secret: hook.secret } };
      // For a day, and the oldest first.
      if (more === "events" && event === "pending" && !hook.url) return { body: { items: hook.waiting.filter(({ created_at }) => Date.parse(created_at) > Date.now() - 86_400_000).slice(0, Math.min(100, Number(query.get("limit") ?? 10))) } };
      if (more === "events" && last === "ack") { const index = hook.waiting.findIndex(({ id }) => id === event); if (index < 0) return this.no(404, "Not Found", "Event not found"); hook.waiting.splice(index, 1); hook.done.push(event); return { body: { id: event, status: "delivered" } }; }
      return this.no(404, "Not Found", "Cannot find that");
    }
    const all = more === undefined && one === "search" ? { transactions: this.transactions, subscriptions: this.subscriptions }[what] : undefined;
    if (!all) return this.no(404, "Not Found", "Cannot find that");
    const page = Number(query.get("page_number") ?? 1), size = Math.min(this.most, Number(query.get("page_size") ?? 10)), at = (item: any) => (typeof item.created_at === "number" ? item.created_at : Date.parse(item.created_at)), limit = (name: string) => { const text = query.get(name); return text === null ? null : /^\d{4}-\d\d-\d\dT[\d:]+(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(text) ? Date.parse(text) : NaN; }, after = limit("created_after"), before = limit("created_before");
    if (Number.isNaN(after) || Number.isNaN(before) || !(page >= 1) || !(size >= 1)) return this.no(400, "Bad Request", "created_after must be a valid ISO 8601 date string");
    const status = query.get("status"), found = all.filter(item => (!status || item.status === status || (status === "chargeback" && item.status === "chargedBack")) && (after === null || at(item) >= after) && (before === null || at(item) <= before)).sort((a, b) => at(b) - at(a) || (a.id < b.id ? 1 : -1)), pages = Math.ceil(found.length / size);
    return { body: { items: found.slice((page - 1) * size, page * size), pagination: { total_records: found.length, total_pages: pages, current_page: page, next_page: page < pages ? page + 1 : null, prev_page: page > 1 ? page - 1 : null } } };
  }
}

/** Which fields a question asks for: { orders: { nodes: { id: {} } } }. */
interface Wanted { [field: string]: Wanted }
function wantedIn(query: string): Wanted {
  const words = query.replace(/\((?:[^()]|\([^()]*\))*\)/g, "").match(/[{}]|[A-Za-z_]\w*/g) ?? [];
  const read = (): Wanted => { const all: Wanted = {}; for (let last = ""; ;) { const word = words.shift(); if (!word || word === "}") return all; if (word === "{") all[last] = read(); else all[last = word] = {}; } };
  while (words.length && words.shift() !== "{");
  return read();
}
const only = (value: any, wanted: Wanted): any => (Array.isArray(value) ? value.map(item => only(item, wanted)) : value && typeof value === "object" && Object.keys(wanted).length ? Object.fromEntries(Object.entries(wanted).map(([field, of]) => [field, only(value[field] ?? null, of)])) : value ?? null);
const named = (wanted: Wanted): string[] => Object.entries(wanted).flatMap(([field, of]) => [field, ...named(of)]);

/** A shop at Shopify: a token for a day, one question for everything, a bucket of points, and only the fields that were asked for. */
export class FakeShopify extends FakeProvider {
  readonly shop: string; readonly origins: string[];
  readonly client = "0123456789abcdef0123456789abcdef"; readonly key = ["shpss", "0123456789abcdef".repeat(2)].join("_");
  orders: any[] = []; scopes = ["read_orders", "read_all_orders", "read_customers"]; readonly hooks: { id: string; topic: string; uri: string; includeFields: string[] }[] = []; readonly tokens = new Set<string>();
  /** What it says in place of a token: "app_not_installed" or "shop_not_permitted". */ refuses: string | null = null; /** Whether protected customer data was asked for in the settings of the app. */ approved = true; /** What it says to everybody: that the app is paused. */ paused: string | null = null;
  /** Fields that this version does not know. */ unknown = new Set<string>(); /** So many orders at once are too much for it. */ most = 250;
  /** Points left to ask with, and how much time a test let pass. */ points = 2_000; ahead = 0; private counted = Date.now();
  constructor(filled = true, shop = "acme.myshopify.com") {
    super();
    this.shop = shop; this.origins = [`https://${shop}`];
    if (filled) this.orders = example("shopify")["orders-answer-made-up"].data.orders.nodes;
  }
  get given() { return { shop: this.shop, client: this.client, key: this.key }; }
  money() { return this.orders; }
  private move(number: number, kind: string, amount: string, at: number, more = {}) { return { id: `gid://shopify/OrderTransaction/${number}`, kind, status: "SUCCESS", test: false, createdAt: iso(at).slice(0, 19) + "Z", processedAt: iso(at).slice(0, 19) + "Z", gateway: "shopify_payments", amountSet: { shopMoney: { amount, currencyCode: "EUR" } }, ...more }; }
  sold(number: number, at: number) {
    const time = `${iso(at).slice(0, 19)}Z`;
    this.orders.push({
      id: `gid://shopify/Order/${5_000_000 + number}`, legacyResourceId: String(5_000_000 + number), name: `#${number}`, email: buyer(number).email, note: "Leave it at the door", processedAt: time, createdAt: time, updatedAt: time, cancelledAt: null, test: false, sourceName: "web", currencyCode: "EUR", displayFinancialStatus: "PAID", totalPriceSet: { shopMoney: { amount: "12.5", currencyCode: "EUR" } },
      checkoutToken: createHmac("md5", "x").update(String(number)).digest("hex"), customAttributes: [{ key: "Gift note", value: `Happy birthday, ${buyer(number).name}` }], customer: { id: `gid://shopify/Customer/${7_000_000 + number}`, displayName: buyer(number).name, email: buyer(number).email }, customerJourneySummary: { ready: true, customerOrderIndex: 1 }, transactions: [this.move(6_000_000 + number, "SALE", "12.5", at)], disputes: [], lineItems: { nodes: [{ title: "Handbook", sellingPlan: null }] },
    });
    return String(6_000_000 + number);
  }
  giveBack(payment: string, at: number) {
    const order = this.orders.find(({ transactions }) => transactions.some(({ id }: any) => id.endsWith(`/${payment}`)));
    order.transactions.push(this.move(1_000_000 + Number(payment), "REFUND", "5.0", at, { processedAt: null })); order.updatedAt = `${iso(at).slice(0, 19)}Z`;
  }
  private no(message: string, code: string, more = {}): Reply { return { body: { errors: [{ message, extensions: { code } }], ...more } }; }
  answer({ method, path, headers, body }: Ask): Reply {
    const page = (status: number): Reply => ({ status, body: "<!DOCTYPE html><html><body>Sorry, this shop is currently unavailable.</body></html>", headers: { "content-type": "text/html" } });
    if (method !== "POST") return page(404);
    if (path === "/admin/oauth/access_token") {
      const form = new URLSearchParams(body), refused = (status: number, error: string): Reply => ({ status, body: { error, error_description: "Made up." } });
      if (form.get("client_id") !== this.client) return refused(400, "application_cannot_be_found");
      if (form.get("client_secret") !== this.key) return refused(400, "invalid_client");
      if (this.refuses) return refused(400, this.refuses);
      const token = `shpat_${randomBytes(16).toString("hex")}`;
      this.tokens.add(token);
      return { body: { access_token: token, scope: this.scopes.join(","), expires_in: 86_399 } };
    }
    if (path !== "/admin/api/2026-10/graphql.json") return page(404);
    if (!this.tokens.has(String(headers["x-shopify-access-token"]))) return { status: 401, body: { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" } };
    if (this.paused) return { status: 403, body: { errors: this.paused } };
    const { query, variables = {} } = JSON.parse(body), wanted = wantedIn(query), strange = named(wanted).find(field => this.unknown.has(field)), first = Number(variables.first ?? 1), cost = wanted.orders ? 20 + first : 10, now = Date.now() + this.ahead;
    if (strange) return this.no(`Field '${strange}' doesn't exist on type 'Order'`, "undefinedField");
    this.points = Math.min(2_000, this.points + (now - this.counted) / 10); this.counted = now;
    const extensions = { cost: { requestedQueryCost: cost, actualQueryCost: cost, throttleStatus: { maximumAvailable: 2_000, currentlyAvailable: Math.floor(this.points), restoreRate: 100 } } };
    if (cost > this.points) return this.no("Throttled", "THROTTLED", { extensions });
    this.points -= cost;
    if (wanted.webhookSubscriptions) return { body: { data: only({ webhookSubscriptions: { nodes: this.hooks } }, wanted), extensions } };
    if (wanted.webhookSubscriptionCreate) {
      const { topic, webhookSubscription: { uri, includeFields } } = variables, wrong = !uri.startsWith("https://") ? "Address protocol http:// is not supported" : this.hooks.some(hook => hook.topic === topic && hook.uri === uri) ? "Address for this topic has already been taken" : null;
      if (!wrong) this.hooks.push({ id: `gid://shopify/WebhookSubscription/${8_000 + this.hooks.length}`, topic, uri, includeFields });
      return { body: { data: only({ webhookSubscriptionCreate: { webhookSubscription: wrong ? null : this.hooks.at(-1), userErrors: wrong ? [{ field: ["webhookSubscription", "uri"], message: wrong }] : [] } }, wanted), extensions } };
    }
    if (wanted.webhookSubscriptionDelete) { const index = this.hooks.findIndex(({ id }) => id === variables.id); if (index >= 0) this.hooks.splice(index, 1); return { body: { data: { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: index >= 0 ? variables.id : null, userErrors: index >= 0 ? [] : [{ field: ["id"], message: "Webhook subscription does not exist" }] } }, extensions } }; }
    if (!this.scopes.includes("read_orders")) return this.no("Access denied for orders field. Required access: `read_orders` access scope.", "ACCESS_DENIED");
    if (!this.approved) return this.no("This app is not approved to access the Order object. See https://shopify.dev/docs/apps/launch/protected-customer-data for more details.", "ACCESS_DENIED");
    if (wanted.node) return { body: { data: { node: this.orders.flatMap(({ transactions }) => transactions).some(({ id }: any) => id === variables.id) ? { id: variables.id } : null }, extensions } };
    if (first > this.most) return this.no("Internal error. Looks like something went wrong on our end.", "INTERNAL_SERVER_ERROR");
    const search = String(variables.since ?? ""), from = /updated_at:>='([^']+)'/.exec(search)?.[1], made = /created_at:>='([^']+)'/.exec(search.replace(/updated_at:\S+/, ""))?.[1], states = [...search.matchAll(/chargeback_status:(\w+)/g)].map(([, state]) => state.toUpperCase());
    const place = (order: any) => `${order.updatedAt} ${order.id}`, after = variables.after ? Buffer.from(variables.after, "base64").toString() : "", found = this.orders.filter(order => (!from || order.updatedAt >= from) && (!made || (order.createdAt ?? order.processedAt) >= made) && (!states.length || (order.disputes ?? []).some(({ status }: any) => states.includes(status))) && place(order) > after).sort((a, b) => (place(a) < place(b) ? -1 : 1)), nodes = found.slice(0, first);
    return { body: { data: only({ shop: { name: "Acme" }, orders: { pageInfo: { hasNextPage: found.length > first, endCursor: nodes.length ? Buffer.from(place(nodes.at(-1))).toString("base64") : null }, nodes } }, wanted), extensions } };
  }
}

export const FAKES = { polar: FakePolar, paddle: FakePaddle, dodo: FakeDodo, creem: FakeCreem, woocommerce: FakeWooCommerce, shopify: FakeShopify };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const all = await Promise.all(Object.values(FAKES).map((Fake, index) => new Fake().start(4_401 + index)));
  console.log(`CALL_INSTEAD=${all.flatMap(fake => fake.origins.map(origin => `${origin}=${fake.instead(new URL(origin))}`)).join(",")}\n`);
  for (const [index, name] of Object.keys(FAKES).entries()) console.log(name.padEnd(12), Object.entries(all[index].given).map(([field, value]) => `${field} ${value}`).join("   "));
}
