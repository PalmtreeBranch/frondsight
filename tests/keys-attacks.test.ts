import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { POST as mcp } from "../app/api/mcp/route.ts";
import * as elsewhere from "../app/api/v1/[...rest]/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { DELETE as takeOut } from "../app/api/v1/payments/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { ADDRESSES } from "../lib/api/nowhere.ts";
import { createKey } from "../lib/auth/keys.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import type { Right } from "../lib/auth/roles.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { MONEY_EVENTS } from "../lib/query/meaning.ts";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "stats.example.com" }) }));

/** What somebody finds who tries to learn more with a key than its rights say. The world has an account that paid, in a visit that is still known. */
let ws: string, ann: Hand, visit: string;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), named = (name: string) => ({ params: Promise.resolve({ name }) });
const make = async (rights: Right[], more: Partial<Wanted> = {}) => (await makeKey(ann, ws, { name: "Test", rights, sites: ["s1"], ...more })).key;
const call = (key: string, body?: unknown, query = "") => new Request(`https://stats.example.com/api/v1/x${query}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ask = async (key: string, name: string, settings: Record<string, string> = {}) => { const answer = await report(call(key, undefined, `?${new URLSearchParams(settings)}`) as never, named(name) as never); return { status: answer.status, body: await answer.json() as any }; };
const PAYING = [{ page: "/pricing" }, { event: "order_placed" }, { event: "invoice_paid" }], MONEY = new RegExp(`${MONEY_EVENTS.join("|").replaceAll("_", "[ _]")}|4321`, "i");

beforeEach(async () => {
  await reset(); const first = await makeMember("ann@example.com"); ws = first.workspace!; ann = { person: first.id, role: "admin", sites: null }; const site = await makeSite("s1", { workspace_id: ws, single_visits: true }); visit = randomUUID();
  await recordServerEvents(site, [{ event: "order_placed", accountId: "secret-account", userId: "secret-user", timestamp: ago(28).toISOString(), props: { size: "large" } }, { event: "invoice_paid", accountId: "secret-account", timestamp: ago(27).toISOString(), revenue: 4321.5, currency: "USD", props: { plan: "secret-plan" } }] as never);
  await insert("sessions", { id: visit, site_id: "s1", visitor_id: "v1", account_id: "secret-account", user_id: "secret-user", started_at: ago(30), last_at: ago(1), pageviews: 1, custom_events: 1, entry_path: "/pricing", exit_path: "/pricing", channel: "Direct" });
  await insert("events", { site_id: "s1", ts: ago(30), name: "$pageview", path: "/pricing", source: "browser", session_id: visit, visitor_id: "v1", account_id: "secret-account" });
  await sql("update frondsight.events set session_id = $1 where site_id = 's1'", [visit]);
});
afterAll(stop);

describe("a key for sums", () => {
  it("reads no kind of payment and no amount in any report, also without renewals, with a goal and in another zone", async () => {
    const key = await make(["read"]), whole = await make(["read", "money"]), ALL = "4321|7000|7177|177.5|11321|2500", SUM = new RegExp(ALL.replaceAll(".", "\\."));
    const paid = (revenue: number, at: number, more: object) => insert("events", { site_id: "s1", ts: ago(at), name: revenue < 0 ? "refund" : "invoice_paid", source: "stripe", account_id: "secret-account", revenue, currency: "SEK", session_id: visit, ...more });
    await paid(7000, 20, { props: { reason: "renewal", payment: "p1" } }); await paid(177.5, 15, { props: { reason: "upgrade" } }); await paid(2500, 10, { account_id: null, session_id: null }); await paid(900, 5, { currency: "NOK" });
    await sql("update frondsight.sites set timezone = 'UTC' where id = 's1'");
    for (const name of ["get_overview", "get_sources", "get_breakdown", "get_live", "get_live_history", "list_events", "get_alerts", "get_data_status", "get_retention", "get_journeys"]) for (const more of [{}, { renewals: "false" }, { timezone: "Asia/Tokyo" }, { goal: "order_placed" }, { by: "entry" }] as Record<string, string>[]) {
      const [some, all] = [await ask(key, name, more), await ask(whole, name, more)], at = `${name} ${JSON.stringify(more)}`; expect(some.status, at).toBe(all.status); if (some.status !== 200) { expect(some.body, at).toEqual(all.body); continue; }
      // The only words about it are the names of what is left out.
      const { leftOut, ...rest } = some.body; expect(JSON.stringify(Array.isArray(some.body) ? some.body : rest), at).not.toMatch(SUM); expect(JSON.stringify(rest), at).not.toMatch(/renewal|upgrade|refund|payment|notCounted|leftOutUnlinked|NOK|secret-/i);
      if (["get_overview", "get_sources"].includes(name)) expect(JSON.stringify(all.body), at).toMatch(SUM);
    }
    for (const name of ["get_payments", "get_revenue", "get_recurring", "get_payment_connections"]) { expect(await ask(key, name), name).toMatchObject({ status: 403, body: { code: "no_right" } }); expect((await ask(whole, name)).status, name).toBe(200); }
    // Who may see customers and no single visits learns no more of a payment than what it was for and whose it is.
    expect(JSON.stringify((await ask(whole, "get_payments")).body)).not.toContain(visit);
  });
  it("does not learn who paid by asking for the event in another way", async () => {
    const [{ id: funnel }] = await sql<{ id: string }>("insert into frondsight.funnels (site_id, name, entity, steps) values ('s1', 'To payment', 'mixed', $1) returning id", [JSON.stringify(PAYING)]), key = await make(["read"]), whole = await make(["read", "money"]), steps = JSON.stringify(PAYING);
    const asked: [string, Record<string, string>, string][] = [
      ["run_funnel", { funnel_id: funnel }, "funnel_id"], ["run_funnel", { steps, counts: "mixed" }, "steps"], ["explain_funnel", { funnel_id: funnel }, "funnel_id"], ["get_retention", { return_event: "paid" }, "return_event"], ["get_retention", { start_event: "subscription_started" }, "start_event"],
      ["get_journeys", { end: "invoice_paid", unit: "account" }, "end"], ["get_journeys", { start: "invoice_paid", unit: "account" }, "start"], ["get_overview", { goal: "paid" }, "goal"], ["get_breakdown", { by: "channel", goal: "invoice_paid" }, "goal"], ["get_event", { event: "invoice_paid" }, "event"], ["get_event", { event: "order_placed", by: "account:plan" }, "by"], ["run_funnel", { steps: JSON.stringify(PAYING.slice(0, 2)), by: "prop:plan" }, "by"],
    ];
    for (const [name, settings, field] of asked) {
      expect((await ask(key, name, settings)), `${name} ${field}`).toMatchObject({ status: 403, body: { code: "no_right", field, error: expect.stringContaining('It needs the right "Read customers and money".') } });
      expect((await ask(whole, name, settings)).status, `${name} ${field}`).toBe(200);
    }
    // How many signed up and what an event comes with are sums like any other.
    for (const [name, settings] of [["get_overview", { goal: "signed_up" }], ["get_event", { event: "order_placed", by: "prop:size" }], ["run_funnel", { steps: JSON.stringify(PAYING.slice(0, 2)), counts: "mixed" }]] as const) expect((await ask(key, name, settings)).status, name).toBe(200);
  });
  it("finds no payment among what people do", async () => {
    const key = await make(["read"]), whole = await make(["read", "money"]);
    for (const [name, settings] of [["get_journeys", { unit: "account", show: "events" }], ["get_journeys", { unit: "session", show: "both" }], ["list_events", {}], ["list_events", { range: "7d" }], ["get_breakdown", { by: "event" }]] as const) {
      const [some, all] = [await ask(key, name, settings), await ask(whole, name, settings)]; expect([some.status, all.status], name).toEqual([200, 200]);
      expect(JSON.stringify(all.body), name).toMatch(MONEY); expect(JSON.stringify(some.body), name).not.toMatch(MONEY); expect(JSON.stringify(some.body), name).not.toMatch(/secret-/);
    }
    const { body } = await ask(key, "run_funnel", { steps: JSON.stringify(PAYING.slice(0, 2)), counts: "mixed" }); expect(body.leftOut.fields.sort()).toEqual(["revenue", "revenuePerStart"]); expect((await ask(key, "list_events", { range: "7d" })).body).toMatchObject({ leftOut: { fields: ["revenue"] } });
    // What people who finish have in common can be a payment as well, and so can what the others did instead.
    const { body: why } = await ask(key, "explain_funnel", { steps: JSON.stringify([{ page: "/pricing" }, { event: "never" }]), counts: "mixed" }); expect(why.entered).toBe(1); expect(JSON.stringify(why)).not.toMatch(MONEY);
  });
});

describe("a key for single visits", () => {
  it("hears of no payment and no customer in one", async () => {
    const key = await make(["visits"]), whole = await make(["visits", "money"]);
    for (const [name, settings] of [["get_visit", { visit_id: visit, text: "true" }], ["get_visits", { range: "7d" }], ["get_live", {}], ["get_live", { log: "events" }], ["get_live", { log: "payments" }], ["get_live", { log: "events", filters: JSON.stringify({ page: "/pricing" }) }], ["get_live_history", {}]] as const) {
      const { status, body } = await ask(key, name, settings), text = JSON.stringify(body); expect(status, name).toBe(200); expect(text, name).not.toMatch(MONEY); expect(text, name).not.toMatch(/secret-/);
      if (name !== "get_live_history") { expect(text, name).toMatch(/order_placed|Order placed/); expect(JSON.stringify((await ask(whole, name, settings)).body), name).toMatch(/secret-/); }
    }
    // Asked for payments, it gets what else happened and is told so.
    expect((await ask(key, "get_live", { log: "payments" })).body.log).toBe("events"); expect((await ask(whole, "get_live", { log: "payments" })).body).toMatchObject({ log: "payments", events: [{ name: expect.stringMatching(/paid/) }] });
    expect((await ask(whole, "get_visit", { visit_id: visit })).body.entries.map((one: any) => one.name)).toEqual(["$pageview", "order_placed", "invoice_paid"]);
  });
});

describe("a key for customers", () => {
  it("gets no single visit of an account", async () => {
    const key = await make(["money"]), whole = await make(["visits", "money"]), asked = { account_id: "secret-account", text: "true" }, { status, body } = await ask(key, "get_account", asked);
    expect(status).toBe(200); expect(body).toMatchObject({ account: { id: "secret-account" }, leftOut: { fields: expect.arrayContaining(["timeline", "text"]), why: 'It needs the right "Read single visits".' } }); for (const name of ["visits", "timeline", "text"]) expect(body).not.toHaveProperty(name);
    expect(JSON.stringify(body)).not.toContain(visit); expect((await ask(whole, "get_account", asked)).body).toMatchObject({ visits: [{ id: visit }], timeline: expect.any(Array), text: expect.any(String) });
    // Whoever is stopped in a funnel of visitors is a visit.
    const stuck = { steps: JSON.stringify([{ page: "/pricing" }, { event: "never" }]), counts: "visitor", step: "1" }; expect(JSON.stringify((await ask(key, "get_stuck_accounts", stuck)).body)).not.toContain(visit); expect(JSON.stringify((await ask(whole, "get_stuck_accounts", stuck)).body)).toContain(visit);
  });
});

it("is told that it may not read, and not to sign in, when an assistant comes with a key for something else", async () => {
  const say = async (key: string) => { const answer = await mcp(call(key, { jsonrpc: "2.0", id: 1, method: "tools/list" })); return [answer.status, answer.headers.get("www-authenticate"), (await answer.json() as any).code]; };
  expect(await say(await make(["notes"]))).toEqual([403, null, "no_right"]); expect(await say("fs_read_nothing")).toEqual([401, expect.stringContaining("Bearer"), "no_key"]); expect((await say(await make(["read"])))[0]).toBe(200);
});

it("lets a key from before go on with the changes that it could make", async () => {
  const key = await createKey("s1", "Old", "write"); await sql("update frondsight.api_keys set rights = null, created_by = $1", [ann.person]);
  const send = async (name: string, body: object) => (await change(call(key, body) as never, named(name) as never)).status;
  expect(await send("name_event", { event: "order_placed", title: "Ordered" })).toBe(200); expect(await send("save_funnel", { name: "To order", steps: PAYING.slice(0, 2) })).toBe(200); expect(await send("save_segment", { name: "Phones", filters: { device: "Mobile" } })).toBe(200);
  expect(await send("change_site", { name: "Mine now" })).toBe(403);
});

describe("a program that makes keys", () => {
  it("is told in its own words what is wrong with a name or a site", async () => {
    const key = await make(["read", "keys"], { sites: null }), send = async (body: object) => { const answer = await change(call(key, { rights: ["read"], dry: true, ...body }) as never, named("create_key") as never); return { status: answer.status, body: await answer.json() as any }; };
    for (const name of [7, null, ["x"], {}]) expect(await send({ name }), JSON.stringify(name)).toMatchObject({ status: 400, body: { code: "wrong_value", field: "name", error: "name must be text." } });
    for (const sites of [[], "s1", [null], [{}]]) expect(await send({ name: "x", sites }), JSON.stringify(sites)).toMatchObject({ status: 400, body: { code: "wrong_value", field: "sites", error: expect.stringMatching(/^sites must be a list/) } });
    expect(await send({ name: "x", sites: ["s1", "nope"] })).toMatchObject({ status: 400, body: { field: "sites", error: 'There is no site with the id "nope".', known: ["s1"] } });
    expect((await send({ name: " a\n b\u0000c ", sites: ["s1"] })).body).toMatchObject({ name: "a b c", sites: ["s1"] }); expect((await send({ name: "x" })).body.sites).toBeNull();
  });
});

it("finds a site by its domain, in whatever letters it is written", async () => {
  await makeSite("s2", { workspace_id: ws, hostnames: ["xn--bcher-kva.example.com"] }); const key = await make(["read"], { sites: ["s1", "s2"] });
  for (const site of ["b\u00fccher.example.com", "B\u00dcCHER.example.com", "https://b\u00fccher.example.com/x", "xn--bcher-kva.example.com", "s2"]) expect((await ask(key, "list_funnels", { site })).status, site).toBe(200);
  expect(await ask(key, "list_funnels", { site: "nope" })).toMatchObject({ status: 404, body: { code: "unknown_site" } });
});

describe("ids of another site of the same workspace", () => {
  it("are answered like none at all, by reports and by changes", async () => {
    await makeSite("s2", { workspace_id: ws, single_visits: true }); const key = await make(["read", "visits", "money", "manage", "notes"]), none = randomUUID(), there = randomUUID(); await insert("sessions", { id: there, site_id: "s2", visitor_id: "v2", started_at: ago(5), last_at: ago(1), pageviews: 1 });
    const [{ id: funnel }] = await sql<{ id: string }>("insert into frondsight.funnels (site_id, name, entity, steps) values ('s2', 'Theirs', 'visitor', $1) returning id", [JSON.stringify([{ page: "/a" }, { event: "b" }])]), send = async (name: string, body: object) => { const answer = await change(call(key, body) as never, named(name) as never); return { status: answer.status, body: await answer.json() as any }; };
    const alike = async (get: (id: string) => Promise<object>, theirs: string, field: string) => { const answer = await get(theirs); expect(answer).toMatchObject({ status: 404, body: { code: "not_found", field } }); expect(JSON.parse(JSON.stringify(answer).replaceAll(theirs, none))).toEqual(await get(none)); };
    for (const name of ["run_funnel", "explain_funnel"]) await alike(id => ask(key, name, { funnel_id: id }), funnel, "funnel_id"); await alike(id => ask(key, "get_visit", { visit_id: id }), there, "visit_id");
    for (const [name, more] of [["save_funnel", { name: "Mine" }], ["switch_funnel", { on: false }], ["delete_funnel", {}]] as const) await alike(id => send(name, { id, ...more }), funnel, "id");
    for (const [name, more] of [["switch_alert", { on: false }], ["delete_alert", {}]] as const) expect(await send(name, { id: none, ...more }), name).toMatchObject({ status: 404, body: { code: "not_found", field: "id" } });
    expect(await sql("select name, off_at from frondsight.funnels")).toEqual([{ name: "Theirs", off_at: null }]);
  });
});

it("answers every message of an assistant or none, and never leaves some out", async () => {
  const key = await make(["read"]), say = async (many: number) => { const answer = await mcp(call(key, Array.from({ length: many }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" })))); return [answer.status, await answer.json() as any] as const; };
  const [status, all] = await say(20); expect([status, all.map((one: any) => one.id)]).toEqual([200, Array.from({ length: 20 }, (_, id) => id)]); expect(await say(21)).toEqual([400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send up to 20 messages at once." } }]);
});

describe("an address that does not exist", () => {
  const at = async (path: string, method: "GET" | "POST" = "GET") => { const answer = await elsewhere[method](new Request(`https://analytics.example.com/api/v1/${path}`, { method })); return { status: answer.status, type: answer.headers.get("content-type"), open: answer.headers.get("access-control-allow-origin"), body: await answer.json() as any }; };
  it("answers a program in JSON, and names the address that was meant", async () => {
    expect(await at("get_live?log=all")).toEqual({ status: 404, type: "application/json", open: "*", body: { error: 'There is nothing at "/api/v1/get_live". Did you mean "/api/v1/reports/get_live"?', code: "not_found", known: ADDRESSES } });
    for (const [path, meant] of [["report/get_overview", "reports/get_overview"], ["get_overveiw", "reports/get_overview"], ["create_key", "changes/create_key"], ["exports/visits", "export/visits"], ["visits", "export/visits"], ["event", "events"], ["events/order_placed", "events"], ["Sites", "sites"]]) expect((await at(path, "POST")).body.error, path).toContain(`Did you mean "/api/v1/${meant}"?`);
    expect((await at("zzzzzzzzzz")).body.error).toBe('There is nothing at "/api/v1/zzzzzzzzzz".');
  });
  it("costs little, however long it is, and says no more of it back than a line", async () => {
    const from = performance.now(), { status, body } = await at(Array.from({ length: 4_000 }, (_, i) => `a${i}`).join("/")); expect(status).toBe(404); expect(body.error.length).toBeLessThan(200); expect(performance.now() - from).toBeLessThan(500);
  });
  it("knows every address there is", () => {
    const root = fileURLToPath(new URL("../app/api/v1", import.meta.url)), files = (readdirSync(root, { recursive: true }) as string[]).filter(file => file.endsWith("/route.ts") && !file.startsWith("[...rest]"));
    expect(files.map(file => `/api/v1/${file.slice(0, -"/route.ts".length).replace(/\[(\w+)\]/g, "{$1}")}`).sort()).toEqual([...ADDRESSES].sort());
  });
});

describe("what an answer says without a name or an amount", () => {
  const sums = () => make(["read"]);
  it("does not put the source that earned most first, nor one that is only there because somebody paid", async () => {
    const visitFrom = (channel: string, n: number) => Promise.all(Array.from({ length: n }, (_, i) => insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `${channel}${i}`, started_at: ago(50), last_at: ago(50), pageviews: 1, custom_events: 0, entry_path: "/", exit_path: "/", channel })));
    await visitFrom("Email", 3); await visitFrom("Referral", 2);
    // The one visit of whoever paid came directly, and another one paid long after the only visit.
    await insert("accounts", { site_id: "s1", id: "late", first_seen_at: ago(60 * 24 * 90), channel: "Paid search", attributed_by: "session" }); await insert("events", { site_id: "s1", ts: ago(9), name: "invoice_paid", source: "server", account_id: "late", revenue: 900, currency: "SEK" });
    const listed = async (key: string) => (await ask(key, "get_sources", { range: "7d" })).body.rows.map(({ value }: any) => value);
    expect((await listed(await make(["read", "money"])))[0]).toBe("Paid search"); const seen = await listed(await sums()); expect(seen).not.toContain("Paid search"); expect(seen.slice(0, 3).sort()).toEqual(["Direct", "Email", "Referral"]);
    const rows = (await ask(await sums(), "get_sources", { range: "7d" })).body.rows as { signups: number; leads: number; visitors: number }[]; expect(rows).toEqual([...rows].sort((a, b) => b.signups - a.signups || b.leads - a.leads || b.visitors - a.visitors));
  });
  it("does not count payments among the events that it cannot place", async () => {
    // Nobody knows a visit of either.
    await insert("events", { site_id: "s1", ts: ago(8), name: "job_done", source: "server", account_id: "nobody-saw" }); await insert("events", { site_id: "s1", ts: ago(8), name: "invoice_paid", source: "server", account_id: "nobody-saw", revenue: 5, currency: "SEK" });
    const about = async (key: string, filter: object) => { const { body } = await ask(key, "list_events", { range: "7d", filters: JSON.stringify(filter) }); return [body.notKnown, body.nothingFits]; };
    const [key, whole] = [await sums(), await make(["read", "money"])];
    expect((await about(whole, { country: "SE" }))[0]).toMatch(/of 4 events/); expect((await about(key, { country: "SE" }))[0]).toMatch(/of 2 events/);
    expect((await about(whole, { channel: "Email" }))[1]).toMatch(/it is 4 events/); expect((await about(key, { channel: "Email" }))[1]).toMatch(/it is 2 events/);
  });
  it("does not say how often an alert about payments went off", async () => {
    const [{ id }] = await sql<{ id: string }>("insert into frondsight.alert_rules (site_id, name, kind, config) values ('s1', 'New customer', 'payment', '{\"from\":null,\"only\":[],\"which\":\"first\"}') returning id");
    await insert("sent", { site_id: "s1", kind: "payment", rule_id: id, rule: "New customer", key: "one", place: "slack", at: ago(9), delivered_at: ago(9), try_at: null, attempts: 1 });
    expect((await ask(await make(["read", "money"]), "get_alerts")).body[0]).toMatchObject({ name: "New customer", sent30: 1, lastSent: expect.any(String) });
    const [told] = (await ask(await sums(), "get_alerts")).body; expect(told).toMatchObject({ name: "New customer", enabled: true }); expect(told).not.toHaveProperty("sent30"); expect(told).not.toHaveProperty("lastSent");
  });
  it("tells a key that may only take payments out how many there are, and not what they come to", async () => {
    const day = (minutes: number) => ago(minutes).toISOString(), asked = { account: "secret-account", from: day(60), to: day(0) }, send = async (key: string, body: object) => (await change(call(key, body), named("delete_payments") as never)).json() as any;
    expect((await send(await make(["remove"]), { ...asked, dry: true })).found).toBe("1 payment"); expect((await send(await make(["remove", "money"]), { ...asked, dry: true })).found).toMatch(/^1 payment, .*4,321/);
    const take = async (key: string) => (await takeOut(new Request(`https://stats.example.com/api/v1/payments?account=secret-account`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } }))).json() as any;
    expect(await take(await make(["remove"]))).toEqual({ ok: true, deleted: 1 });
  });
});
