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
