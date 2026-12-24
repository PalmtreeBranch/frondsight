import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { odd, paths } from "./docs-fits.ts";
import { FakeWooCommerce, type FakeProvider } from "./fake-providers.ts";
import { charge, customer, FakeStripe, price, subscription } from "./fake-stripe.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { POST as mcp } from "../app/api/mcp/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as report } from "../app/api/v1/reports/[name]/route.ts";
import { makeKey, type Hand, type Wanted } from "../lib/auth/making.ts";
import type { Right } from "../lib/auth/roles.ts";
import type { Outside } from "../lib/core/outside.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { CHANGES } from "../lib/docs/changing.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { lookTwice } from "../lib/payments/twice.ts";
import { paymentChanges } from "../lib/reports/payments.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "stats.example.com" }) }));

/* Connecting a provider and looking after it, the way a program does: with a key of ours, over the real addresses. */

const DAY = 86_400_000, KEY = CHANGES.connect_payments.send.key as string, before = (days: number) => new Date(Date.now() - days * DAY), at = (days: number) => new Date(Math.floor(before(days).getTime() / 1000) * 1000).toISOString();
let shop: FakeStripe, off: () => void, ws: string, ann: Hand, key: string, logged: string[], fakes: FakeProvider[] = [];
const make = async (rights: Right[], more: Partial<Wanted> = {}, by = ann, workspace = ws) => (await makeKey(by, workspace, { name: "Setup", rights, sites: ["s1"], ...more })).key;
const said = async (answer: Response) => ({ status: answer.status, body: await answer.json() as any }), init = (by: string, body?: object) => ({ headers: { authorization: `Bearer ${by}`, "content-type": "application/json" }, ...(body && { method: "POST", body: JSON.stringify(body) }) });
const tell = async (name: string, body: object, by = key, query = "") => said(await change(new Request(`https://stats.example.com/api/v1/changes/${name}${query}`, init(by, body)), { params: Promise.resolve({ name }) }));
const ask = async (name: string, by = key) => said(await report(new Request(`https://stats.example.com/api/v1/reports/${name}`, init(by)), { params: Promise.resolve({ name }) }));
const everything = async () => JSON.stringify(await sql(`select (select jsonb_agg(c) from frondsight.payment_connections c) as others, (select jsonb_agg(c) from frondsight.stripe_connections c) as stripe, (select jsonb_agg(to_jsonb(e) order by e.id) from frondsight.events e) as events, (select jsonb_agg(s order by s.id) from frondsight.sites s) as sites`));
beforeEach(async () => {
  await reset(); logged = []; for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation((...given) => { logged.push(given.map(String).join(" ")); });
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  off = hostedOn(); process.env.PUBLIC_URL = "https://stats.example.com"; shop = new FakeStripe(); shop.keys.add(KEY); process.env.STRIPE_API_URL = await shop.start();
  ws = await workspaceIn("active", { created_at: before(800), trial_ends_at: before(780) }); for (const id of ["s1", "s2"]) await makeSite(id, { workspace_id: ws, currency: "EUR" }); ann = { person: (await makeMember("ann@example.com", "admin", ws)).id, role: "admin", sites: null }; key = await make(["share"]);
});
afterEach(async () => { off(); delete process.env.PUBLIC_URL; delete process.env.STRIPE_API_URL; vi.restoreAllMocks(); await shop.stop(); await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });
/** Three payments at Stripe, the same three from one's own server, and a subscription. */
async function sells() {
  const buyer = customer(at(40), { account_id: "acme" }), site = (await siteById("s1", true))!; shop.add("/v1/customers", buyer); shop.add("/v1/subscriptions", subscription(buyer, [[price(2900, { currency: "eur" })]], at(35)));
  for (const days of [30, 20, 10]) { const paid = charge(4900, at(days), { currency: "eur", metadata: { account_id: "acme" } }); shop.add("/v1/charges", paid); await recordServerEvents(site, [{ event: "order_paid", id: paid.id, accountId: "acme", revenue: 49, currency: "EUR", timestamp: at(days) }]); }
}

it("does what the reference says, with the examples that stand there, and nothing with dry", async () => {
  await sells(); const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  for (const { name } of paymentChanges) {
    const { send, answer, given } = CHANGES[name], seen = new Set<string>(); if (name === "disconnect_payments") continue;
    if (name === "count_payments_once") await lookTwice((await siteById("s1", true))!);
    const was = await everything(), tried = await tell(name, { ...send, dry: true }); expect(tried.status, JSON.stringify(tried.body)).toBe(200); expect(tried.body).toEqual({ dry: true, would: expect.any(String) }); expect(await everything(), name).toBe(was);
    const done = await tell(name, send); expect(done.status, JSON.stringify(done.body)).toBe(200); expect(plain(done.body), name).toEqual(given); for (const one of [tried.body, done.body]) expect(odd(one, answer, name, seen)).toEqual([]);
    expect(paths(answer, name).filter(path => !seen.has(path) && !/At$|\.readUntil$/.test(path)), "a sentence without a field").toEqual([]); await readStripe("s1");
  }
  expect((await ask("get_payment_connections")).body.providers[0]).toMatchObject({ provider: "stripe", state: "up_to_date", payments: 3, subscriptions: { running: 1, ended: 0 } });
  const { send, given } = CHANGES.disconnect_payments; expect((await tell("disconnect_payments", { ...send, dry: true })).body).toEqual({ dry: true, would: "Stripe would be disconnected. 3 payments would stay. 1 subscription would leave, because nobody would say any more when one ends." });
  expect((await tell("disconnect_payments", send)).body).toEqual(given); expect(await tell("disconnect_payments", send)).toEqual({ status: 404, body: { error: "Stripe is not connected.", code: "not_found", field: "provider" } });
});

describe("whoever", () => {
  it("made the key is the one who connected it", async () => {
    await tell("connect_payments", { provider: "stripe", key: KEY }); expect(await sql("select site_id, created_by from frondsight.stripe_connections")).toEqual([{ site_id: "s1", created_by: ann.person }]);
  });
  it("has a key for something else gets no further than the right that is missing", async () => {
    const was = await everything();
    for (const rights of [["read", "visits", "money"], ["send"], ["manage"], ["remove", "delete", "export", "erase"]] as Right[][]) for (const { name } of paymentChanges) expect(await tell(name, CHANGES[name].send, await make(rights)), name).toEqual({ status: 403, body: { error: 'This key was not made for this. Tick "Share and connect" for it under Settings, API and assistants.', code: "no_right" } });
    expect(await everything()).toBe(was); expect(shop.asked).toEqual([]);
    // Somebody who only looks makes no such key, and one from before opens nothing once its maker only looks.
    await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [ann.person]); for (const { name } of paymentChanges) expect(await tell(name, CHANGES[name].send), name).toMatchObject({ status: 403, body: { code: "no_right" } }); expect(await everything()).toBe(was);
  });
  it("comes for a site that the key does not open learns nothing about it, not even that it is there", async () => {
    const other = await workspaceIn("active"), eve = await makeMember("eve@example.com", "admin", other); await makeSite("theirs", { workspace_id: other, name: "Secret" }); const strange = await make(["share", "delete"], { sites: null }, { person: eve.id, role: "admin", sites: null }, other), was = await everything();
    for (const { name } of paymentChanges) for (const [by, there] of [[key, "s2"], [key, "theirs"], [strange, "s1"]] as const) {
      const [found, none] = [await tell(name, CHANGES[name].send, by, `?site=${there}`), await tell(name, CHANGES[name].send, by, "?site=nothing")]; expect(found.status, `${name} ${there}`).toBe(404); expect(JSON.stringify(found).replaceAll(there, "x")).toBe(JSON.stringify(none).replaceAll("nothing", "x"));
    }
    expect(await everything()).toBe(was); expect(shop.asked).toEqual([]); for (const by of ["", "fs_nothing"]) expect((await tell("connect_payments", { provider: "stripe", key: KEY }, by)).status).toBe(401);
  });
  it("may not delete can keep the payments of a former account, and not take them out", async () => {
    await sells(); await tell("connect_payments", { provider: "stripe", key: KEY }); await readStripe("s1"); const next = new FakeStripe(); next.keys.add(KEY); next.add("/v1/charges", charge(1000, at(2), { currency: "eur" })); process.env.STRIPE_API_URL = await next.start(); try {
      const was = await everything(), send = (more: object, by = key) => tell("connect_payments", { provider: "stripe", key: KEY, ...more }, by), may = await make(["share", "remove"]);
      for (const dry of [true, false]) {
        expect(await send({ dry })).toMatchObject({ status: 400, body: { code: "missing", field: "old", known: ["keep"], error: expect.stringContaining('Send old: "keep" to keep them. Nothing has changed.') } }); expect((await send({ dry }, may)).body).toMatchObject({ code: "missing", field: "old", known: ["keep", "drop"] });
        expect(await send({ dry, old: "drop" })).toEqual({ status: 403, body: { error: 'This would delete payments for good. It needs the right "Take out what was counted".', code: "no_right", field: "old" } }); expect(await send({ dry, old: "both" })).toMatchObject({ status: 400, body: { code: "wrong_value", field: "old", known: ["keep", "drop"] } });
      }
      expect(await everything()).toBe(was); expect((await send({ old: "drop" }, may)).status).toBe(200); await readStripe("s1"); expect((await ask("get_payment_connections", may)).body.providers[0]).toMatchObject({ provider: "stripe", payments: 1 });
    } finally { await next.stop(); }
  });
  it("points it at an address inside is stopped, also on an install of one's own", async () => {
    off(); off = () => {}; fakes = [await new FakeWooCommerce(false).start()]; const { given } = fakes[0], inside = { provider: "woocommerce", ...given, shop: "http://127.0.0.1:5432" };
    for (const dry of [true, false]) expect((await tell("connect_payments", { ...inside, dry })).status).toBe(400); expect(await sql("select 1 from frondsight.payment_connections")).toEqual([]);
  });
});

describe("a workspace", () => {
  it("whose plan has ended can still disconnect, and do nothing else", async () => {
    await sells(); await tell("connect_payments", { provider: "stripe", key: KEY }); await readStripe("s1"); await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'a private note' where id = $1", [ws]); forgetStanding(ws); forgetSite("s1");
    for (const name of ["connect_payments", "read_payments_again", "count_payments_once"]) { const no = await tell(name, CHANGES[name].send); expect(no, name).toMatchObject({ status: 402, body: { code: "locked" } }); expect(JSON.stringify(no)).not.toContain("private"); }
    expect((await tell("disconnect_payments", { provider: "stripe" })).status).toBe(200); expect(await sql("select 1 from frondsight.stripe_connections")).toEqual([]);
  });
  it("gets no answer that holds a key, and none stands in the log, whatever somebody sends", async () => {
    const wrong = `rk_live_${"wrong".repeat(5)}`, answers: string[] = []; for (const body of [{ provider: "stripe", key: wrong }, { provider: "stripe", key: KEY, kye: wrong }, { provider: "stripe", secret: wrong }, { provider: wrong, key: KEY }, { provider: "stripe", key: [wrong] }, { provider: "stripe", key: { a: wrong } }, { provider: "stripe", key: `${wrong}\u0000` }, { provider: "stripe", key: `${wrong}\n${KEY}` }, { provider: "stripe", key: KEY, old: wrong }, { provider: "stripe", key: KEY, dry: wrong }, { provider: "stripe", key: "x".repeat(10_000) }, { provider: "woocommerce", key: wrong, secret: wrong, shop: 12 }, { provider: "__proto__", key: wrong }])
      { const no = await tell("connect_payments", body); expect(no.status, JSON.stringify(body).slice(0, 90)).toBe(400); answers.push(JSON.stringify(no)); }
    const text = [...answers, ...logged].join("\n"); for (const secret of [KEY, wrong]) { expect(text.replace("rk_live_…", "")).not.toContain(secret); expect(text).not.toContain(secret.slice(8)); } expect(await sql("select 1 from frondsight.stripe_connections union all select 1 from frondsight.payment_connections")).toEqual([]);
  });
});

it("offers an assistant what needs no key of a provider, and only with the right to connect", async () => {
  const say = async (by: string, method: string, params: object = {}) => (await said(await mcp(new Request("https://stats.example.com/api/mcp", init(by, { jsonrpc: "2.0", id: 1, method, params })) as never))).body.result ?? {}, names = async (by: string) => (await say(by, "tools/list")).tools.map((tool: { name: string }) => tool.name) as string[], mine = paymentChanges.map(({ name }) => name);
  expect((await names(key)).filter(name => mine.includes(name))).toEqual(["disconnect_payments", "read_payments_again", "count_payments_once"]); expect((await names(await make(["read", "money", "manage"]))).filter(name => mine.includes(name))).toEqual([]);
  // Whoever guesses the name gets no further.
  const answer = await said(await mcp(new Request("https://stats.example.com/api/mcp", init(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connect_payments", arguments: { provider: "stripe", key: KEY } } })) as never)); expect(answer.body.error.message).toBe('There is no tool called "connect_payments".'); expect(shop.asked).toEqual([]);
});

it("tells a key without money that payments count twice, and not how many", async () => {
  await sells(); await tell("connect_payments", { provider: "stripe", key: KEY }); await readStripe("s1"); await lookTwice((await siteById("s1", true))!); await sql(`update frondsight.stripe_connections set counts = counts || '{"left": 7}'`);
  const status = async (rights: Right[]) => JSON.stringify((await ask("get_data_status", await make(rights))).body), [some, all] = [await status(["read"]), await status(["read", "money"])];
  expect(all).toContain("3 payments came from your server and from Stripe, and both are counted"); expect(some).toContain("Some payments came from your server and from Stripe, and both are counted, so revenue is too high."); expect(some).not.toMatch(/\d payment|147|get_payment_connections/); expect((await ask("get_payment_connections", await make(["read"]))).body).toMatchObject({ code: "no_right" });
});
