import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn } from "./signed-in.ts";
import { linkProvider } from "../app/actions/payments.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { POST } from "../app/api/payments/[site]/[provider]/route.ts";
import { runChores } from "../lib/chores/run.ts";
import { payments as chore } from "../lib/chores/payments.ts";
import type { Outside } from "../lib/core/outside.ts";
import { sign } from "../lib/core/signature.ts";
import { siteById } from "../lib/core/sites.ts";
import { askProviderSoon, connectProvider, disconnectProvider, providerStates, saveHookSecret } from "../lib/payments/connect.ts";
import { readProviders } from "../lib/payments/read.ts";
import type { Other } from "../lib/payments/types.ts";
import { countUsage } from "../lib/usage/meter.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { example, FakeCreem, FAKES, FakePolar, FakeShopify, FakeWooCommerce, type FakeProvider } from "./fake-providers.ts";
import { form } from "./signed-in.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

/* Connecting Polar, Paddle and the others, and what is read from then on. What a payment means is told in providers.test.ts and payments.test.ts. */

const HERE = "https://stats.example.com", DAY = 86_400_000;
let fakes: FakeProvider[] = [], ann: string, said: string[];
beforeEach(async () => {
  await reset(); (globalThis as { __frondsightTurns?: unknown }).__frondsightTurns = undefined; said = [];
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation((...given) => { said.push(given.map(String).join(" ")); });
  ann = (await makeMember("ann@example.com", "admin", (await makeSite("s1")).workspace_id)).id;
});
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const start = async <T extends FakeProvider>(fake: T): Promise<T> => { fakes.push(await fake.start()); return fake; };
const connect = (provider: Other, given: Record<string, string>, origin = "http://localhost:3000") => connectProvider("s1", provider, given, ann, origin);
/** Reads until there is nothing more for now. */
async function read(told = {}, now = new Date()) { for (let turn = 0; ; turn++) { const answer = await readProviders((await siteById("s1"))!, { signal: new AbortController().signal, told, now }); if (answer.again || turn > 50) return answer; } }
const state = async (provider: Other) => (await providerStates((await siteById("s1"))!)).find(item => item.provider === provider)!;
const total = async () => (await sql<{ n: number; sum: number }>("select count(*)::int as n, coalesce(sum(revenue), 0)::float8 as sum from frondsight.events where site_id = 's1' and revenue is not null"))[0];

it.each(Object.keys(FAKES) as Other[])("%s: pastes a key, reads everything, and then only what is new", async provider => {
  const shop = await start(new FAKES[provider](false)), first = Date.now() - 40 * DAY; shop.sell(7, first, DAY);
  await expect(connect(provider, Object.fromEntries(Object.entries(shop.given).map(([name, value]) => [name, name === "shop" ? value : `${value.slice(0, -4)}0000`])))).rejects.toThrow(/know|belong|key/i);
  expect(await state(provider)).toBeUndefined();
  await connect(provider, shop.given); expect(await state(provider)).toMatchObject({ reading: true, waiting: true, payments: 0, error: null, test: false });
  // The keys are nowhere in the open.
  const [row] = await sql("select to_jsonb(c) as all from frondsight.payment_connections c"); for (const [name, value] of Object.entries(shop.given)) if (name !== "shop" && name !== "client") expect(JSON.stringify(row.all)).not.toContain(value);
  await read(); expect(await total()).toEqual({ n: 7, sum: 87.5 }); expect(await state(provider)).toMatchObject({ reading: false, waiting: false, payments: 7, refunds: 0, error: null });
  const late = shop.sold(20, Date.now() - 60_000); shop.giveBack(late, Date.now() - 30_000);
  await read(); expect(await total()).toMatchObject({ n: 7 });
  await askProviderSoon("s1", provider); await read(); expect(await total()).toEqual({ n: 9, sum: 95 }); expect(await state(provider)).toMatchObject({ payments: 8, refunds: 1 });
  await disconnectProvider("s1", provider); expect(await state(provider)).toBeUndefined(); expect(await total()).toEqual({ n: 9, sum: 95 });
  // A tab that was left open still offers the button.
  await expect(askProviderSoon("s1", provider)).rejects.toThrow("is not connected any more.");
  // The same again counts nothing twice.
  await connect(provider, shop.given); await read(); expect(await total()).toEqual({ n: 9, sum: 95 });
  expect(said.join("\n")).not.toMatch(/buyer\d|example\.com/i);
}, 30_000);

/** Our addresses over there, at the two that take them from a program. */
const madeAt = (shop: FakeProvider) => (shop instanceof FakeCreem ? shop.hooks.map(({ url }) => url) : shop instanceof FakeShopify ? shop.hooks.map(({ uri }) => uri) : []);

it.each(Object.keys(FAKES) as Other[])("%s: tries a key without a change, here or over there", async provider => {
  const shop = await start(new FAKES[provider](false)), stands = async () => JSON.stringify([await sql("select to_jsonb(c) as c from frondsight.payment_connections c"), madeAt(shop)]), tried = (given: Record<string, string> = shop.given) => connectProvider("s1", provider, given, ann, HERE, undefined, true); shop.sell(3, Date.now() - 5 * DAY, DAY);
  expect(await tried()).toBeUndefined(); expect(await stands()).toBe("[[],[]]"); await expect(tried(Object.fromEntries(Object.entries(shop.given).map(([name, value]) => [name, name === "shop" ? value : `${value.slice(0, -4)}0000`])))).rejects.toThrow(/know|belong|key/i);
  await connect(provider, shop.given, HERE); await read(); const before = await stands(); expect(await tried()).toBeUndefined(); expect(await stands()).toBe(before); expect(await total()).toEqual({ n: 3, sum: 37.5 });
});

describe("a connection", () => {
  it.each(["creem", "shopify"] as const)("has our address at %s once, however often a key is pasted, and takes it along when it goes", async provider => {
    const shop = await start(new FAKES[provider](false)), once = Array(provider === "creem" ? 1 : 2).fill(`${HERE}/api/payments/s1/${provider}`);
    for (let turn = 0; turn < 3; turn++) { await connect(provider, shop.given, HERE); expect(madeAt(shop)).toEqual(once); expect((await state(provider)).hook).toBe("made"); }
    await disconnectProvider("s1", provider); expect(madeAt(shop)).toEqual([]);
  });
  it("of an install that nobody can reach has one queue at Creem, and an address once it can be reached", async () => {
    const shop = await start(new FakeCreem(false)); for (let turn = 0; turn < 3; turn++) { await connect("creem", shop.given); expect(madeAt(shop)).toEqual([null]); expect((await state("creem")).hook).toBe("waits"); }
    await connect("creem", shop.given, HERE); expect(madeAt(shop)).toEqual([`${HERE}/api/payments/s1/creem`]); expect((await state("creem")).hook).toBe("made"); await connect("creem", shop.given); expect(madeAt(shop)).toEqual([null]);
    await disconnectProvider("s1", "creem"); expect(shop.hooks).toEqual([]);
  });
  it("can be made in a full month. A workspace that takes nothing in asks nobody, and one has only so many tries", async () => {
    const off = hostedOn(); try {
      const shop = await start(new FakePolar(false)), workspace = await workspaceIn("active"), to = (id: string, given = shop.given) => connectProvider(id, "polar", given, ann, HERE).then(() => "", (error: Error) => error.message); for (const [id, place] of [["shut", await workspaceIn("suspended")], ["full", workspace], ["other", await workspaceIn("active")]]) await makeSite(id, { workspace_id: place });
      expect(await to("shut")).toMatch(/suspended/); expect(shop.asked).toEqual([]); countUsage(workspace, new Date(), { events: 2_000_000 }); expect(await to("full")).toBe(""); expect((await providerStates((await siteById("full"))!))[0]).toMatchObject({ stopped: true, reading: true, error: expect.stringMatching(/nothing more is taken in until/) });
      const guess = { key: `polar_oat_${"x".repeat(43)}` }; for (let turn = 0; turn < 19; turn++) expect(await to("full", guess)).toMatch(/know|key/); shop.asked.length = 0; expect(await to("full", guess)).toBe("Too many tries. Wait a minute and try again."); expect(shop.asked).toEqual([]); expect(await to("other")).toBe("");
      // Asking at once goes by the same rule.
      await askProviderSoon("other", "polar"); await sql("update frondsight.workspaces set suspended_at = now() where id = (select workspace_id from frondsight.sites where id = 'other')"); forgetStanding((await siteById("other"))!.workspace_id); await expect(askProviderSoon("other", "polar")).rejects.toThrow(/suspended/);
    } finally { off(); }
  });
  it("is read in the background, and tells the team once when its key stops working", async () => {
    const shop = await start(new FakePolar());
    await connect("polar", shop.given); await runChores("outside", { chores: [chore], fresh: true }); const before = await total(); expect(before.n).toBeGreaterThan(0); expect((await state("polar")).subscriptions).toBeGreaterThan(0);
    shop.keys.clear();
    await askProviderSoon("s1", "polar"); let answer = await read(); expect(await state("polar")).toMatchObject({ error: expect.stringMatching(/^Polar /), payments: before.n - (await state("polar")).refunds }); expect(answer.again).toBeGreaterThan(1);
    // It waits longer each time, and somebody who asks does not have to.
    const later = async () => Date.parse((await sql("select counts ->> 'next' as next from frondsight.payment_connections"))[0].next) - Date.now(), one = await later(); await askProviderSoon("s1", "polar"); answer = await read(answer.told); expect(await later()).toBeGreaterThan(one * 1.5);
    shop.keys.set("polar_oat_".padEnd(53, "b"), { rights: ["orders:read", "subscriptions:read", "refunds:read", "disputes:read"] }); await connect("polar", { key: "polar_oat_".padEnd(53, "b") }); await read(); expect(await state("polar")).toMatchObject({ error: null, key: "bbbb" }); expect(await total()).toEqual(before);
  });
  it("takes no key of a sandbox where real money is counted, and leaves nothing of a sandbox behind", async () => {
    const shop = await start(new FakePolar(false)); shop.sell(2, Date.now() - DAY); const sandbox = `polar_oat_${"c".repeat(43)}`; shop.keys.set(sandbox, { test: true, rights: ["orders:read", "subscriptions:read", "refunds:read", "disputes:read"] });
    await connect("polar", { key: sandbox }); await read(); expect(await state("polar")).toMatchObject({ test: true, payments: 2 }); await disconnectProvider("s1", "polar"); expect(await total()).toEqual({ n: 0, sum: 0 });
    await connect("polar", { key: sandbox }); await read(); expect(await state("polar")).toMatchObject({ test: true, payments: 2 });
    await connect("polar", shop.given); await read(); expect(await state("polar")).toMatchObject({ test: false, payments: 2 }); expect(await total()).toEqual({ n: 2, sum: 25 });
    await expect(connect("polar", { key: sandbox })).rejects.toThrow("This key is for a sandbox, and this site already has real payments."); await disconnectProvider("s1", "polar"); await expect(connect("polar", { key: sandbox })).rejects.toThrow("sandbox");
  });
  it("keeps nothing of a key that was replaced while it was read", async () => {
    const shop = await start(new FakePolar(false)); shop.sell(3, Date.now() - DAY); await connect("polar", shop.given); let once = true;
    shop.before = async ({ path }) => { if (once && path.startsWith("/v1/orders")) { once = false; await disconnectProvider("s1", "polar"); } };
    expect((await readProviders((await siteById("s1"))!, { signal: new AbortController().signal })).again).toBe(1); expect(await total()).toEqual({ n: 0, sum: 0 });
  });
  it("can be seen and made in the settings, by admins", async () => {
    const shop = await start(new FakePolar(false)); shop.sell(2, Date.now() - DAY); const { workspace_id } = (await siteById("s1"))!, admin = await signedIn(await makeMember("bo@example.com", "admin", workspace_id)), viewer = await signedIn(await makeMember("vic@example.com", "viewer", workspace_id));
    const page = async () => String(await admin.show(Settings, { site: "s1" }, { tab: "payments", open: "polar" })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " "); expect(await page()).toMatch(/Payment providers.*Polar Not connected.*Make a token.*Connect Polar/);
    expect(await viewer.run(() => linkProvider("s1", "polar", form(shop.given)))).toMatchObject({ ok: false }); expect(await admin.run(() => linkProvider("s1", "nobody", form(shop.given)))).toEqual({ ok: false, error: "There is no payment provider by that name." });
    expect(await admin.run(() => linkProvider("s1", "polar", form({ key: "sk_live_x" })))).toMatchObject({ ok: false }); expect(await admin.run(() => linkProvider("s1", "polar", form(shop.given)))).toEqual({ ok: true });
    expect(await sql("select m.email from frondsight.payment_connections c join frondsight.members m on m.id = c.created_by")).toEqual([{ email: "bo@example.com" }]);
    expect(await page()).toContain("Reading everything since your first day. No payment so far."); await read(); const now = await page(); expect(now).toContain("2 payments. Asked"); expect(now).toContain("Set up a webhook"); expect(now).not.toContain(shop.given.key);
  });
});

describe("a message", () => {
  const SECRET = "whsec_".concat(Buffer.from("a secret of twenty-four b").toString("base64"));
  const send = (provider: string, body: string, headers: Record<string, string>, site = "s1"): Promise<Response> => POST(new Request(`${HERE}/api/payments/${site}/${provider}`, { method: "POST", body, headers }), { params: Promise.resolve({ site, provider }) });
  const signed = (body: string, id = "m1", secret = SECRET) => { const at = String(Math.floor(Date.now() / 1000)); return { "webhook-id": id, "webhook-timestamp": at, "webhook-signature": `v1,${sign(secret, `${id}.${at}.${body}`, "base64")}` }; };
  it("counts once when it is signed, and is turned away without a word about why when it is not", async () => {
    const shop = await start(new FakePolar(false)); await connect("polar", shop.given); await read();
    const files = example("polar"), name = Object.keys(files).find(key => files[key]?.type === "order.paid" && files[key].data.total_amount > 0)!, body = JSON.stringify(files[name]), who = await signedIn(await makeMember("cy@example.com", "viewer", (await siteById("s1"))!.workspace_id)), post = (...given: Parameters<typeof send>) => who.run(() => send(...given)) as Promise<Response>;
    const no = { error: "The signature does not match." }; for (const [provider, site] of [["polar", "s1"], ["polar", "none"], ["paddle", "s1"], ["nobody", "s1"], ["constructor", "s1"]]) { const answer = await post(provider, body, signed(body), site); expect([answer.status, await answer.json()], provider).toEqual([400, no]); }
    await expect(saveHookSecret("s1", "polar", "a b c d e f g")).rejects.toThrow("signing secret"); await saveHookSecret("s1", "polar", SECRET); expect(await state("polar")).toMatchObject({ hook: "set", messages: 0 });
    expect((await post("polar", `${body} `, signed(body))).status).toBe(400); expect(await total()).toEqual({ n: 0, sum: 0 });
    for (const id of ["m1", "m1", "m2"]) expect((await post("polar", body, signed(body, id))).status).toBe(200);
    expect(await total()).toMatchObject({ n: 1 }); expect(await state("polar")).toMatchObject({ messages: 3, payments: 1 }); await saveHookSecret("s1", "polar", ""); expect((await post("polar", body, signed(body, "m3"))).status).toBe(400);
  });
  it("of WooCommerce is signed with the secret that stands here, and a trial of the address does nothing", async () => {
    const shop = await start(new FakeWooCommerce(false)); shop.sell(1, Date.now() - DAY); await connect("woocommerce", shop.given); const { secret } = await state("woocommerce"); expect(secret).toMatch(/^[\w-]{32}$/); await expect(saveHookSecret("s1", "woocommerce", "something-else")).rejects.toThrow("takes the secret that stands here");
    const who = await signedIn(await makeMember("cy@example.com", "viewer", (await siteById("s1"))!.workspace_id)); expect((await who.run(() => send("woocommerce", "webhook_id=12", {})) as Response).status).toBe(200); expect(await total()).toEqual({ n: 0, sum: 0 });
    // Another key for the same shop does not ask anybody to paste the secret over there once more.
    await connect("woocommerce", shop.given); expect((await state("woocommerce")).secret).toBe(secret);
  });
  it("without a time in its signature counts once, however often somebody sends it again", async () => {
    const shop = await start(new FakeWooCommerce(false)); shop.sell(1, Date.now() - DAY); await connect("woocommerce", shop.given); const { secret } = await state("woocommerce"), who = await signedIn(await makeMember("cy@example.com", "viewer", (await siteById("s1"))!.workspace_id));
    const says = async (order: unknown, delivery: string) => { const body = JSON.stringify(order); return (await (who.run(() => send("woocommerce", body, { "x-wc-webhook-topic": "order.updated", "x-wc-webhook-delivery-id": delivery, "x-wc-webhook-signature": sign(secret!, body, "base64") })) as Promise<Response>)).status; };
    for (const delivery of ["d1", "d1", "d1", "d2"]) expect(await says(shop.orders[0], delivery)).toBe(200); expect(await total()).toEqual({ n: 1, sum: 12.5 }); expect(await state("woocommerce")).toMatchObject({ messages: 2, payments: 1 });
    // Five hundred of them are remembered, and the oldest ones go.
    await sql("update frondsight.payment_connections set heard = (select array_agg('x' || i) from generate_series(1, 499) i)"); for (const delivery of ["d3", "d4", "d3", "x499", "x1"]) await says(shop.orders[0], delivery); expect(await state("woocommerce")).toMatchObject({ messages: 5 }); expect((await sql("select cardinality(heard) as n from frondsight.payment_connections"))[0].n).toBeLessThanOrEqual(500);
  });
});
