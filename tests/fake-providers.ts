/**
 * Made-up servers of the companies that take payments. Each answers like the real one, with the examples of its own
 * documentation in it, page by page, with its limits and its errors. To try out a whole install with them:
 *
 *   node tests/fake-providers.ts
 *
 * It prints the line CALL_INSTEAD for the settings, and a key for each of them to paste.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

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

const byText = (field: string, down = false) => (a: any, b: any) => (a[field] === b[field] ? 0 : (a[field] ?? "") < (b[field] ?? "") !== down ? -1 : 1);

/** Polar: numbered pages, times with six decimals, and a version in a header. */
export class FakePolar extends FakeProvider {
  readonly origins = ["https://api.polar.sh", "https://sandbox-api.polar.sh"];
  readonly key = `polar_oat_${"a".repeat(43)}`; version = "2026-10";
  orders: any[] = []; subscriptions: any[] = []; refunds: any[] = []; disputes: any[] = [];
  constructor(filled = true) {
    super();
    this.keys.set(this.key, { rights: ["orders:read", "subscriptions:read", "refunds:read", "disputes:read"] });
    if (filled) { const files = example("polar"); this.orders = files["orders-list"].items; this.subscriptions = files["subscriptions-list"].items; this.refunds = files["refunds-list"].items; }
  }
  override busy(): Reply { return { status: 429, body: { error: "RateLimitExceeded", detail: "Too many requests" }, headers: { "retry-after": "2" } }; }
  answer({ path, query, headers, test, ...ask }: Ask): Reply {
    const list = /^\/v1\/(orders|subscriptions|refunds|disputes)(\/?)$/.exec(path), wanted = headers["polar-version"];
    if (wanted && wanted !== this.version) return { status: 404, body: { detail: "Not Found" } };
    const version = { "polar-version": String(wanted ?? this.version) };
    if (list && !list[2]) return { status: 307, headers: { location: `${path}/` } };
    const key = this.keys.get(this.keyIn({ path, query, headers, test, ...ask }));
    if (!headers.authorization) return { status: 401, body: { error: "Unauthorized", detail: "Unauthorized" }, headers: version };
    if (!key || Boolean(key.test) !== test) return { status: 401, body: { error: "invalid_token", error_description: "The access token provided is expired, revoked, malformed, or invalid for other reasons." }, headers: version };
    if (!list) return { status: 404, body: { detail: "Not Found" }, headers: version };
    if (!key.rights?.includes(`${list[1]}:read`)) return { status: 403, body: { error: "insufficient_scope", error_description: `The request requires higher privileges than provided by the access token. Required scopes: ${list[1]}:read` }, headers: version };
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
  transactions: any[] = []; subscriptions: any[] = []; adjustments: any[] = []; /** What the next bill of a subscription comes to, by its id. */ next = new Map<string, any>(); expires: string | null = null;
  constructor(filled = true) {
    super();
    const rights = ["transaction.read", "subscription.read", "adjustment.read"];
    this.keys.set(this.key, { rights }); this.keys.set(this.testKey, { rights, test: true });
    if (filled) { const files = example("paddle"); this.transactions = files["transactions-list"].data; this.subscriptions = files["subscriptions-list"].data; this.adjustments = files["adjustments-list"].data; }
  }
  private no(status: number, code: string): Reply { return { status, body: { error: { type: "request_error", code, detail: "Made up.", documentation_url: "https://developer.paddle.com/errors" }, meta: { request_id: "x" } }, ...(status === 429 ? { headers: { "retry-after": "60" } } : {}) }; }
  override busy() { return this.no(429, "too_many_requests"); }
  answer(ask: Ask): Reply {
    const { path, query, test } = ask, given = this.keyIn(ask), known = this.keys.get(given), key = known && Boolean(known.test) === test ? known : undefined, what = path.split("/")[1], one = path.split("/")[2];
    if (path === "/") return { body: { data: { api: { name: "Paddle API", version: "1", environment: test ? "sandbox" : "production" }, caller: key ? { auth_type: "api_key", account: { id: "slr_01k1e8w9df9pz73s399svdkxtg", name: "Sam Miller" }, permissions: key.rights } : { auth_type: null, account: null, permissions: [] } }, meta: { request_id: "x" } } };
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
  /** False is how it was before December 2026: whatever is asked for, the newest come first. */ sorts: boolean | "no" = true; expires: string | null = null; scopes = ["payments:read", "subscriptions:read", "refunds:read", "disputes:read", "brands:read"];
  /** What only a question about one of them tells. */ readonly more = new Map<string, any>();
  constructor(filled = true) {
    super();
    this.keys.set(this.key, { rights: this.scopes }); this.keys.set(this.testKey, { rights: this.scopes, test: true });
    if (filled) { const files = example("dodo"); this.payments = files["payments-list-made-up"].items; this.subscriptions = files["subscriptions-list-made-up"].items; this.refunds = files["refunds-list-made-up"].items; }
  }
  private no(status: number, code: string, message = "Made up."): Reply { return { status, body: { code, message }, ...(status === 429 ? { headers: { "retry-after": "3", "x-ratelimit-remaining": "0" } } : {}) }; }
  override busy() { return this.no(429, "RATE_LIMIT_EXCEEDED"); }
  answer(ask: Ask): Reply {
    const { path, query, test } = ask, known = this.keys.get(this.keyIn(ask)), [, what, one] = path.split("/");
    if (!known || Boolean(known.test) !== test) return this.no(401, "UNAUTHORIZED");
    if (known.rights?.includes("elsewhere")) return this.no(403, "IP_ADDRESS_NOT_ALLOWED");
    if (what === "me") return { body: { business_id: "bus_P3SXLcppjXgagmHS", business_name: "Acme", live_mode: !test, credential: { type: "api_key", id: "AbCd1234EfGh5678", name: "FrondSight", scopes: known.rights, allowed_cidrs: [], created_at: "2026-12-20T10:00:00Z", expires_at: this.expires, never_expires: !this.expires } } };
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
  /** What its key may do. */ may: "read" | "write" | "nothing" = "read";
  constructor(filled = true, shop = "https://shop.example.com") {
    super();
    this.shop = shop; this.origins = [new URL(shop).origin];
    if (filled) { const files = example("woocommerce"); this.orders = files["orders-list"]; this.refunds = files["refunds-list"]; this.subscriptions = [files.subscription]; }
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
    if (this.may === "nothing") return this.no(403, "woocommerce_rest_cannot_view");
    const of = /^orders\/(\d+)\/refunds$/.exec(route[2]), rows = of ? this.refunds.filter(refund => String(refund.parent_id) === of[1]) : route[2] === "orders" ? this.orders : route[2] === "subscriptions" ? this.subscriptions : route[2] === "refunds" && this.version >= 9 ? this.refunds : null;
    if (!rows) return this.no(404, "rest_no_route", "No route was found matching the URL and request method.");
    const size = Number(query.get("per_page") ?? 10), page = Number(query.get("page") ?? 1), after = query.get("modified_after"), include = query.get("include")?.split(","), fields = query.get("_fields")?.split(","), meta = query.get("include_meta")?.split(",");
    if (size > 100) return this.no(400, "rest_invalid_param", "Invalid parameter(s): per_page");
    if (size > this.most) return { status: 500, body: "<html><body>There has been a critical error on this website.</body></html>", headers: { "content-type": "text/html" } };
    if (after && /Z$|[+-]\d\d:\d\d$/.test(after)) return { body: [], headers: { "x-wp-total": "0", "x-wp-totalpages": "0" } };
    const changed = (item: any) => item.date_modified_gmt ?? "", byId = (a: any, b: any) => a.id - b.id, wanted = rows.filter(item => (!after || changed(item) > after) && (!include || include.includes(String(item.id)))).sort((a, b) => (query.get("orderby") === "modified" ? (changed(a) < changed(b) ? -1 : changed(a) > changed(b) ? 1 : byId(a, b)) : byId(a, b)));
    const shown = (item: any) => { const all = { ...item, ...(meta && item.meta_data ? { meta_data: item.meta_data.filter((entry: any) => meta.includes(entry.key)) } : {}) }; return fields ? Object.fromEntries(fields.filter(name => name in all).map(name => [name, all[name]])) : all; };
    return { body: copy(wanted.slice((page - 1) * size, page * size).map(shown)), headers: { "x-wp-total": String(wanted.length), "x-wp-totalpages": String(Math.ceil(wanted.length / size)) } };
  }
}
