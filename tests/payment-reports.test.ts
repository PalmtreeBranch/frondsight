import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_RIGHTS, can, type Role } from "../lib/auth/roles.ts";
import type { Outside } from "../lib/core/outside.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { clock } from "../lib/format.ts";
import { signal } from "../lib/ingest/signals.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { PROVIDERS, type Provider } from "../lib/payments/names.ts";
import { readProviders } from "../lib/payments/read.ts";
import { lookTwice, twiceOf } from "../lib/payments/twice.ts";
import type { Other } from "../lib/payments/types.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { paidBy, paymentChanges as changes } from "../lib/reports/payments.ts";
import { reportByName } from "../lib/reports/registry.ts";
import type { By } from "../lib/reports/types.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { FAKES, FakePolar, FakeShopify, FakeWooCommerce, type FakeProvider } from "./fake-providers.ts";
import { charge, customer, FakeStripe, price, subscription } from "./fake-stripe.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

/* What a program and an assistant hear of the payment providers, and what a program can change. A key comes in, and never goes out again. */

const DAY = 86_400_000, KEY = "rk_live_working1234567890", before = (days: number) => new Date(Date.now() - days * DAY), at = (days: number) => new Date(Math.floor(before(days).getTime() / 1000) * 1000).toISOString();
const SCRIPT: By = { kind: "key", id: "00000000-0000-4000-8000-000000000001", name: "Nightly" };
let fakes: FakeProvider[] = [], shop: FakeStripe, off: () => void, site: Site, logged: string[], workspace: string;
beforeEach(async () => {
  await reset(); (globalThis as { __frondsightLines?: unknown }).__frondsightLines = undefined; logged = [];
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => fakes.map(fake => fake.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation((...given) => { logged.push(given.map(String).join(" ")); });
  off = hostedOn(); process.env.PUBLIC_URL = "https://stats.example.com"; shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
  workspace = await workspaceIn("active", { created_at: before(800), trial_ends_at: before(780) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" }); site = (await siteById("s1"))!;
});
afterEach(async () => { off(); delete process.env.PUBLIC_URL; delete process.env.STRIPE_API_URL; vi.restoreAllMocks(); await shop.stop(); await Promise.all(fakes.map(fake => fake.stop())); fakes = []; });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const only = async <T extends FakeProvider>(fake: T): Promise<T> => { await Promise.all(fakes.map(one => one.stop())); fakes = [await fake.start()]; return fake; };
const read = async (now = new Date()) => { for (let turn = 0; turn < 50; turn++) if ((await readProviders(site, { signal: new AbortController().signal, now })).again) return; };
const change = async (name: string, args: Record<string, unknown>, dry = false, role: Role = "admin") => { forgetSite("s1"); site = (await siteById("s1"))!; return await changes.find(item => item.name === name)!.run(site, args, SCRIPT, { dry, may: right => can(role, right) }) as { did?: string; would?: string; connection?: Row }; };
type Row = Awaited<ReturnType<typeof paidBy>>[number];
interface Told { open: string; providers: Row[]; ownPayments: { count: boolean; leftOut: number; onlyYours: unknown }; countedTwice: Record<string, unknown> | null }
const report = async () => { forgetSite("s1"); return JSON.parse(JSON.stringify(await reportByName("get_payment_connections")!.run((await siteById("s1"))!, {}))) as Told; };
const row = async (provider: Provider) => (await report()).providers.find(item => item.provider === provider)!;
const status = async () => { forgetSite("s1"); return await reportByName("get_data_status")!.run((await siteById("s1"))!, {}) as { name: string; last_ok_at: Date | null; last_error: string | null; warnings: string[] }[]; };
/** Everything that a change could touch. */
const everything = async () => JSON.stringify(await sql(`select (select jsonb_agg(c) from frondsight.payment_connections c) as others, (select jsonb_agg(c) from frondsight.stripe_connections c) as stripe, (select jsonb_agg(to_jsonb(e) order by e.id) from frondsight.events e) as events,
  (select jsonb_agg(s order by s.id) from frondsight.subscriptions s) as subs, (select jsonb_agg(c order by c.id) from frondsight.chores c) as chores, (select jsonb_agg(s) from frondsight.sites s) as sites`));
/** Three payments and a subscription at Stripe. */
async function sells() {
  shop.add("/v1/customers", customer(at(40), { account_id: "acme" }));
  for (const days of [30, 20, 10]) shop.add("/v1/charges", charge(4900, at(days), { currency: "eur" }));
}

describe("get_payment_connections", () => {
  it("names every provider, also where nobody has connected one", async () => {
    const { open, providers, ownPayments, countedTwice } = await report();
    expect(open).toBe("https://stats.example.com/s1/settings?tab=payments"); expect(providers.map(item => item.provider)).toEqual(Object.keys(PROVIDERS));
    for (const item of providers) expect(item).toEqual({ provider: item.provider, name: PROVIDERS[item.provider], state: "not_connected", says: "Not connected.", warnings: [], key: null, askedAt: null, readUntil: null, webhook: { state: "none", lastMessageAt: null }, payments: 0, lastPaymentAt: null, refunds: 0, withoutVisit: 0, paidThroughStripe: 0, subscriptions: null });
    // Nobody has looked, and that is no zero.
    expect(ownPayments).toEqual({ count: true, leftOut: 0, onlyYours: null }); expect(countedTwice).toBeNull(); expect(await status()).toEqual([]);
  });

  it("follows Stripe from the first read to a key that ended", async () => {
    await sells(); await connectStripe("s1", KEY); expect(await row("stripe")).toMatchObject({ state: "reading", says: "Everything since the first day is being read, so sums are too low until that is done.", readUntil: null, key: { endsWith: "7890", endsAt: null, sandbox: false } });
    expect(await status()).toEqual([expect.objectContaining({ name: "Stripe", last_error: null, last_ok_at: null, warnings: ["What was there before it was connected is still being read."] })]);
    await readStripe("s1"); const there = await row("stripe");
    expect(there).toMatchObject({ state: "up_to_date", says: "Up to date.", payments: 3, refunds: 0, withoutVisit: 3, subscriptions: { running: 0, ended: 0 }, webhook: { state: "none", lastMessageAt: null }, warnings: [] }); expect(Math.abs(Date.parse(there.lastPaymentAt as unknown as string) - before(10).getTime())).toBeLessThan(60_000); expect(there.readUntil).toBeTruthy();
    // Over there somebody has revoked it.
    shop.keys.delete(KEY); await readStripe("s1"); const gone = await row("stripe"); expect(gone.state).toBe("failing"); expect(gone.says).toMatch(/key/); expect(gone).toMatchObject({ payments: 3, readUntil: there.readUntil });
    expect(await status()).toEqual([expect.objectContaining({ name: "Stripe", last_error: gone.says })]);
  });

  it("says what is missing although Stripe answers", async () => {
    await sells(); shop.denied.add("dispute_read"); shop.denied.add("customer_read"); shop.add("/v1/charges", charge(900, at(5), { currency: "usd" })); await connectStripe("s1", KEY); await readStripe("s1");
    expect((await row("stripe")).warnings).toEqual(["Payments in USD are left out of sums in EUR.", "The key may not read customers, so a payment finds its account only when the subscription or the checkout says whose it is.", "This key cannot see disputes. Tick Payment Disputes in Stripe to have lost ones taken off."]);
  });

  it("says that only some products count, so that nobody looks for what was left out on purpose", async () => {
    await sells(); await connectStripe("s1", KEY); await readStripe("s1"); const soon = new Date(Date.now() + 30 * 60_000), chosen = async (set: string) => { await sql(`update frondsight.stripe_connections set sold = '{"prod_a": "Basic", "prod_b": "Pro", "prod_c": "Team"}', chosen = '{"products": ["prod_a"], "not": ["prod_b"], "nameless": false}', ${set}`, set.includes("$1") ? [soon] : []); return (await row("stripe")).warnings; };
    // How many is enough here. What the products are called is for whoever may choose them.
    expect(await chosen("again_at = null")).toEqual(["Counts 1 of 3 products.", "One product is new at Stripe, and does not count here until somebody ticks it in the settings."]);
    expect(await chosen(`again_at = $1, counts = counts || '{"chose": true}'`)).toContain(`The new choice counts from now on. What was here before is put right after ${clock(soon, site.timezone)}, because everything is read again once an hour at most.`); expect((await status())[0].warnings).toContain("Counts 1 of 3 products.");
  });

  it("knows a webhook without a key, and why one brings nothing", async () => {
    const secret = async (text: string | null) => { await sql("update frondsight.sites set stripe_secret_enc = $1 where id = 's1'", [text]); forgetSite("s1"); };
    await secret(encrypt(`whsec_${"a".repeat(24)}`)); expect(await row("stripe")).toMatchObject({ state: "webhook_only", says: "Only the webhook is set up. It tells of each new payment, and of nothing from before.", key: null, subscriptions: null, webhook: { state: "quiet", lastMessageAt: null }, warnings: ["Nothing has come from the webhook in the last seven days."] });
    await signal("s1", "stripe_live", "invoice.paid", Date.now() + 1); const heard = await row("stripe"); expect(heard).toMatchObject({ state: "webhook_only", webhook: { state: "works" }, warnings: [] }); expect(heard.webhook.lastMessageAt).toBeTruthy(); expect(await status()).toEqual([expect.objectContaining({ name: "Stripe", last_error: null, warnings: [heard.says] })]);
    await sql("delete from frondsight.signals"); await signal("s1", "stripe_thin", "", Date.now() + 2); expect(await row("stripe")).toMatchObject({ state: "failing", says: expect.stringContaining("the format Thin"), webhook: { state: "broken" } });
    await secret("nonsense"); expect(await row("stripe")).toMatchObject({ state: "failing", says: expect.stringContaining("cannot be read any more"), webhook: { state: "broken" } });
  });

  it.each(Object.keys(FAKES) as Other[])("knows how %s is doing", async provider => {
    const fake = await only(new FAKES[provider](false)), given: Record<string, string> = fake.given; fake.sell(3, Date.now() - 40 * DAY, DAY); const { connection, did } = await change("connect_payments", { provider, ...given });
    expect(did).toBe(`${PROVIDERS[provider]} is connected. What it brings in is read in the background.`); expect(connection).toMatchObject({ provider, state: "reading", key: { endsWith: (given.secret ?? given.key).slice(-4), sandbox: false }, payments: 0 });
    await read(); const there = await row(provider); expect(there).toMatchObject({ state: "up_to_date", payments: 3, refunds: 0, /* Shopify never says a word about them. */ subscriptions: provider === "shopify" ? null : { running: 0, ended: 0 } }); expect(there.readUntil).toBeTruthy(); expect(await status()).toEqual([expect.objectContaining({ name: PROVIDERS[provider], last_error: null })]);
    // An assistant that looks for missing revenue is no longer told that all is well.
    fake.keys.clear(); if (fake instanceof FakeShopify) { fake.tokens.clear(); fake.refuses = "app_not_installed"; } if (fake instanceof FakeWooCommerce) fake.may = "write"; await sql("update frondsight.payment_connections set asked_at = null"); await read(); const gone = await row(provider); expect(gone.state).toBe("failing"); expect((await status())[0]).toMatchObject({ last_error: gone.says });
    // What was read stays, and the answer says so.
    expect((await change("disconnect_payments", { provider })).did).toContain(`${PROVIDERS[provider]} is disconnected. 3 payments stay.`); expect(await row(provider)).toMatchObject({ state: "not_connected", says: "Not connected any more. 3 payments from before are still here.", key: null, payments: 3 }); expect(await status()).toEqual([]);
  });

  it("calls nothing a webhook that waits over there until it is fetched", async () => {
    const fake = await only(new FAKES.creem(false)); await change("connect_payments", { provider: "creem", ...fake.given as Record<string, string> }); expect((await row("creem")).webhook).toEqual({ state: "quiet", lastMessageAt: null });
    // An install that nobody can reach from outside.
    await sql(`update frondsight.payment_connections set settings = settings || '{"queue": "wh_1"}'`); expect((await row("creem")).webhook).toEqual({ state: "none", lastMessageAt: null });
  });

  it("waits with the workspace, and says so", async () => {
    await sells(); await connectStripe("s1", KEY); await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'a private note'"); const { forgetStanding } = await import("../lib/workspace/standing.ts"); forgetStanding(workspace);
    const waits = await row("stripe"); expect(waits.state).toBe("waiting"); expect(waits.says).not.toContain("private"); expect(waits.says.length).toBeGreaterThan(20);
  });
});

/** The same payments from one's own server and from Stripe. */
async function both(n = 3) {
  shop.add("/v1/customers", customer(at(40), { account_id: "acme" }));
  for (let i = 0; i < n; i++) { const paid = charge(4900, at(10 + i), { currency: "eur", metadata: { account_id: "acme" } }); shop.add("/v1/charges", paid); await recordServerEvents(site, [{ event: "order_paid", id: paid.id, accountId: "acme", revenue: 49, currency: "EUR", timestamp: at(10 + i) }]); }
  await connectStripe("s1", KEY); await readStripe("s1"); await lookTwice(site);
}
const revenue = async () => (await sql("select coalesce(sum(revenue), 0)::float8 as sum from frondsight.events where site_id = 's1'"))[0].sum as number;

describe("payments that count twice", () => {
  it("stand in the report with what they come to, and in the state of the data without it", async () => {
    await both(); const { countedTwice, ownPayments } = await report();
    expect(countedTwice).toMatchObject({ payments: 3, tooHighBy: { EUR: 147 }, yours: ["server"], providers: ["stripe"], says: "3 payments came from your server and from Stripe. Both are counted, so revenue is EUR 147 too high." }); expect(ownPayments).toEqual({ count: true, leftOut: 0, onlyYours: { payments: 0, amounts: {} } });
    // Whoever may not see money reads that too.
    const line = (await status()).find(item => item.name === "Payments")!; expect(line.warnings).toEqual(["3 payments came from your server and from Stripe, and both are counted, so revenue is too high. get_payment_connections says by how much."]); expect(JSON.stringify(await status())).not.toMatch(/147|EUR/);
  });

  it("count once when a program says so, and both again when it takes that back", async () => {
    await both(); expect(await revenue()).toBe(294); const was = await everything();
    expect(await change("count_payments_once", {}, true)).toEqual({ dry: true, would: "Only payments from Stripe would count from now on. The amount would be taken off 3 payments from your server, so revenue would be EUR 147 lower." });
    expect(await change("count_payments_once", { past: false }, true)).toEqual({ dry: true, would: "Only payments from Stripe would count from now on. 3 payments that are here and count twice would stay as they are." }); expect(await everything()).toBe(was);
    expect(await change("count_payments_once", { once: true })).toEqual({ did: "Only payments from Stripe count from now on. The amount is taken off 3 payments from your server, so revenue is EUR 147 lower." }); expect(await revenue()).toBe(147);
    expect(await report()).toMatchObject({ ownPayments: { count: false, leftOut: 3 }, countedTwice: { payments: 0, says: "Nothing counts twice." } }); expect((await status()).some(item => item.name === "Payments")).toBe(false);
    expect(await change("count_payments_once", { once: false }, true)).toMatchObject({ would: expect.stringContaining("3 amounts of yours that are left out would be put back.") });
    expect(await change("count_payments_once", { once: false })).toMatchObject({ did: expect.stringContaining("3 amounts of yours that are left out are put back.") }); await vi.waitFor(async () => { await lookTwice(site); expect(await revenue()).toBe(294); }); expect((await twiceOf("s1")).once).toBe(false);
  });

  it("refuses what makes no sense", async () => {
    await expect(change("count_payments_once", { once: "yes" })).rejects.toThrow("once must be true or false."); await expect(change("count_payments_once", { once: false, past: true })).rejects.toThrow("past only goes with once: true.");
    expect(await change("count_payments_once", {}, true)).toEqual({ dry: true, would: "Only payments from a provider would count from now on. None is connected, so yours go on counting until then." });
  });
});

describe("connecting from a program", () => {
  it("tries the key, and does nothing when it is only asked what would happen", async () => {
    await sells(); const was = await everything();
    expect(await change("connect_payments", { provider: "stripe", key: KEY }, true)).toEqual({ dry: true, would: "Stripe would be connected. Everything since your first day would be read." }); expect(await everything()).toBe(was);
    await expect(change("connect_payments", { provider: "stripe", key: "rk_live_unknown12345678" }, true)).rejects.toThrow("Stripe does not know this key.");
    expect(await change("connect_payments", { provider: "stripe", key: KEY })).toMatchObject({ did: "Stripe is connected. What it brings in is read in the background.", connection: { provider: "stripe", state: "reading" } }); await readStripe("s1");
    // Nobody is a member here, so no member is named as the one who did it.
    const fake = await only(new FakePolar()); expect(await change("connect_payments", { provider: "polar", ...fake.given }, true)).toEqual({ dry: true, would: "Polar would be connected. Everything since your first day would be read." }); expect(await sql("select 1 from frondsight.payment_connections")).toEqual([]); expect(fake.asked.some(line => /POST|DELETE/.test(line))).toBe(false);
    await change("connect_payments", { provider: "polar", ...fake.given }); expect(await sql("select created_by from frondsight.payment_connections")).toEqual([{ created_by: null }]); await read();
    expect(await change("connect_payments", { provider: "polar", ...fake.given }, true)).toEqual({ dry: true, would: "Polar would get this key. It goes on where it is." }); expect((await change("connect_payments", { provider: "polar", ...fake.given })).did).toBe("Polar has this key now. What it brings in is read in the background.");
    const ann = await makeMember("ann@example.com", "admin", workspace), by = () => sql("select created_by from frondsight.stripe_connections union all select created_by from frondsight.payment_connections"); expect(await by()).toEqual([{ created_by: null }, { created_by: null }]);
    for (const given of [{ provider: "stripe", key: KEY }, { provider: "polar", ...fake.given }]) await changes[0].run(site, given, { kind: "member", id: ann.id, name: "Ann" }, { dry: false }); expect(await by()).toEqual([{ created_by: ann.id }, { created_by: ann.id }]);
  });

  it("says how to answer when the payments that are here belong to another account", async () => {
    await sells(); await connectStripe("s1", KEY); await readStripe("s1"); const next = new FakeStripe(), was = await everything(); process.env.STRIPE_API_URL = await next.start(); try {
      next.add("/v1/charges", charge(1000, at(2), { currency: "eur" }));
      const asks = "This key belongs to another account. 3 payments came from the former Stripe account. Keep them if you have moved, so that revenue goes back to before the move. Take them out if they do not belong here. Subscriptions of the former account leave either way, because nobody would say any more when one ends. Send old: \"keep\" to keep them, or old: \"drop\" to take them out. Nothing has changed.";
      for (const dry of [true, false]) await expect(change("connect_payments", { provider: "stripe", key: KEY }, dry)).rejects.toThrow(asks);
      expect(await change("connect_payments", { provider: "stripe", key: KEY, old: "keep" }, true)).toEqual({ dry: true, would: "Stripe would get this key. 3 payments of the former account would stay, and its subscriptions would leave." });
      expect(await change("connect_payments", { provider: "stripe", key: KEY, old: "drop" }, true)).toEqual({ dry: true, would: "Stripe would get this key. 3 payments of the former account would be taken out for good." }); expect(await everything()).toBe(was);
      await expect(change("connect_payments", { provider: "stripe", key: KEY, old: "both" })).rejects.toThrow("old must be keep or drop."); await change("connect_payments", { provider: "stripe", key: KEY, old: "drop" }); await readStripe("s1"); expect(await row("stripe")).toMatchObject({ payments: 1 }); expect(await revenue()).toBe(10);
    } finally { await next.stop(); }
  });

  it("deletes nothing for whoever may connect and not delete, and says who can", async () => {
    await sells(); await connectStripe("s1", KEY); await readStripe("s1"); const next = new FakeStripe(); process.env.STRIPE_API_URL = await next.start(); try {
      next.add("/v1/charges", charge(1000, at(2), { currency: "eur" })); const was = await everything(), link = (old?: string, dry = false) => change("connect_payments", { provider: "stripe", key: KEY, ...(old && { old }) }, dry, "editor");
      for (const dry of [true, false]) await expect(link(undefined, dry)).rejects.toThrow("Keep them if you have moved, so that revenue goes back to before the move. If they do not belong here, ask an admin to connect this account. Only an admin can take them out. Subscriptions of the former account leave either way, because nobody would say any more when one ends. Send old: \"keep\" to keep them. Nothing has changed.");
      for (const dry of [true, false]) await expect(link("drop", dry)).rejects.toThrow('This would delete payments for good. It needs the right "Take out what was counted".');
      // Whoever forgets to say what somebody may do gives away nothing.
      await expect(changes[0].run(site, { provider: "stripe", key: KEY, old: "drop" }, SCRIPT, { dry: false })).rejects.toThrow('It needs the right "Take out what was counted".'); expect(await everything()).toBe(was); expect(next.asked.length).toBeGreaterThan(0);
      expect((await link("keep")).did).toBe("Stripe has this key now. What it brings in is read in the background."); await readStripe("s1"); expect(await row("stripe")).toMatchObject({ payments: 4 });
    } finally { await next.stop(); }
    const first = await only(new FakeWooCommerce(false)); first.sell(1, Date.now() - 30 * DAY, DAY); await change("connect_payments", { provider: "woocommerce", ...first.given }); await read(); const shop = await only(new FakeWooCommerce(false, "https://globex.example.com")); shop.sell(1, Date.now() - 20 * DAY, DAY, 1);
    await expect(change("connect_payments", { provider: "woocommerce", ...shop.given }, false, "editor")).rejects.toThrow(/side by side here\. Add another site for this shop, or ask an admin to connect it here\. Only an admin can take it out\. Nothing has changed\.$/);
  });

  it("does not offer to keep the orders of two shops, whose numbers are the same", async () => {
    const first = await only(new FakeWooCommerce(false)); first.sell(2, Date.now() - 30 * DAY, DAY); await change("connect_payments", { provider: "woocommerce", ...first.given }); await read();
    const next = await only(new FakeWooCommerce(false, "https://globex.example.com")); next.sell(1, Date.now() - 20 * DAY, DAY, 1); const asks = change("connect_payments", { provider: "woocommerce", ...next.given });
    await expect(asks).rejects.toThrow(/^This key belongs to another shop\. .* Send old: "drop" to take them out\. Nothing has changed\.$/); await expect(asks).rejects.not.toThrow('"keep"'); await expect(change("connect_payments", { provider: "woocommerce", ...next.given, old: "keep" }, true)).rejects.toThrow("cannot stand side by side");
  });

  it("refuses what is no provider and no key", async () => {
    for (const name of ["connect_payments", "disconnect_payments", "read_payments_again"]) await expect(change(name, { provider: "Stripe", key: KEY })).rejects.toThrow("provider must be one of stripe, polar, paddle, dodo, creem, woocommerce, shopify.");
    for (const key of [undefined, "", "  ", 12, { a: 1 }]) await expect(change("connect_payments", { provider: "polar", key })).rejects.toThrow("key is missing.");
    await expect(change("connect_payments", { provider: "stripe", key: `sk_${"live"}_abcdefghijklmnop` })).rejects.toThrow("Make a restricted one that can only read"); await expect(change("disconnect_payments", { provider: "stripe" })).rejects.toThrow("Stripe is not connected."); await expect(change("read_payments_again", { provider: "paddle" })).rejects.toThrow("Paddle is not connected.");
  });
});

describe("disconnecting and reading again from a program", () => {
  it("keeps the payments, and ends the webhook of Stripe as well", async () => {
    await sells(); const buyer = customer(at(40), { account_id: "globex" }), plan = subscription(buyer, [[price(2900, { currency: "eur" })]], at(35)); shop.add("/v1/customers", buyer); shop.add("/v1/subscriptions", plan); await connectStripe("s1", KEY); await readStripe("s1");
    await sql("update frondsight.sites set stripe_secret_enc = $1", [encrypt(`whsec_${"a".repeat(24)}`)]); const paid = (await row("stripe")).payments, was = await everything(), rest = `disconnected. ${paid} payments`;
    expect(await change("disconnect_payments", { provider: "stripe" }, true)).toEqual({ dry: true, would: `Stripe would be ${rest} would stay. 1 subscription would leave, because nobody would say any more when one ends. Its webhook would no longer be listened to. Remove the endpoint in Stripe too, so that it stops trying.` }); expect(await everything()).toBe(was);
    expect(await change("disconnect_payments", { provider: "stripe" })).toEqual({ did: `Stripe is ${rest} stay. 1 subscription has left, because nobody would say any more when one ends. Its webhook is no longer listened to. Remove the endpoint in Stripe too, so that it stops trying.` });
    expect(await sql("select stripe_secret_enc from frondsight.sites")).toEqual([{ stripe_secret_enc: null }]); expect(await row("stripe")).toMatchObject({ state: "not_connected", payments: paid, key: null }); await expect(change("disconnect_payments", { provider: "stripe" })).rejects.toThrow("Stripe is not connected.");
  });

  it("takes along what a sandbox brought", async () => {
    shop.keys.add("rk_test_working1234567890"); for (const days of [3, 2]) shop.add("/v1/charges", charge(1500, at(days), { currency: "eur", livemode: false })); await connectStripe("s1", "rk_test_working1234567890"); await readStripe("s1"); expect(await row("stripe")).toMatchObject({ key: { sandbox: true }, payments: 2 });
    expect(await change("disconnect_payments", { provider: "stripe" })).toEqual({ did: "Stripe is disconnected. 2 payments from the sandbox have left with it." }); expect(await row("stripe")).toMatchObject({ payments: 0, says: "Not connected." });
  });

  it("reads everything once more, once an hour", async () => {
    await sells(); await connectStripe("s1", KEY); await expect(change("read_payments_again", { provider: "stripe" })).rejects.toThrow("Everything from Stripe is being read right now. It can be read again once that is done."); await readStripe("s1"); const was = await everything();
    expect(await change("read_payments_again", { provider: "stripe" }, true)).toEqual({ dry: true, would: "Everything from Stripe would be read once more. Nothing would count twice." }); expect(await everything()).toBe(was);
    expect(await change("read_payments_again", { provider: "stripe" })).toEqual({ did: "Everything from Stripe is read once more, in the background. Nothing counts twice." }); await readStripe("s1"); expect(await revenue()).toBe(147); expect((await row("stripe")).payments).toBe(3);
    for (const dry of [true, false]) await expect(change("read_payments_again", { provider: "stripe" }, dry)).rejects.toThrow(/^Everything from Stripe was read again within the last hour\. The next time is possible at \d\d:\d\d\.$/);
  });
});

describe("a key", () => {
  it.each(["stripe", ...Object.keys(FAKES)] as Provider[])("of %s stands in no answer, no error and no log", async provider => {
    const answers: string[] = [], note = async (work: Promise<unknown>) => { answers.push(await work.then(value => JSON.stringify(value) ?? "", error => `${(error as Error).message} ${(error as Error).stack}`)); };
    const fake = provider === "stripe" ? null : await only(new FAKES[provider](false)), given: Record<string, string> = fake ? { ...fake.given } : { key: KEY }; if (provider === "stripe") await sells(); else fake!.sell(2, Date.now() - 20 * DAY, DAY);
    // Whoever answers can repeat what they were sent, in every kind of failure.
    const wrong = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, name === "shop" ? value : `${value.slice(0, -6)}zzzzzz`])), echo = { message: `Invalid API key provided: ${wrong.key} ${wrong.secret ?? ""}`, error: { message: `Invalid API key provided: ${wrong.key}`, code: "api_key_invalid" }, code: "unauthorized", errors: [wrong.key], detail: wrong.key };
    await note(change("connect_payments", { provider, ...wrong })); for (const status of [400, 401, 403, 404, 422, 500]) { if (fake) fake.trouble.push(...Array.from({ length: 6 }, () => ({ status, body: echo }))); await note(change("connect_payments", { provider, ...wrong })); if (fake) fake.trouble.length = 0; }
    await note(change("connect_payments", { provider, ...given, old: "x" })); await note(change("connect_payments", { provider, ...given }, true)); await note(change("connect_payments", { provider, ...given })); if (fake) await read(); else await readStripe("s1"); await note(report()); await note(status());
    if (fake) { fake.keys.clear(); fake.trouble.push(...Array.from({ length: 6 }, () => ({ status: 401, body: { ...echo, message: `${given.key} ${given.secret ?? ""}` } }))); await sql("update frondsight.payment_connections set asked_at = null"); await read(); fake.trouble.length = 0; } else { shop.keys.delete(KEY); await readStripe("s1"); }
    await note(report()); await note(status()); await note(change("read_payments_again", { provider })); await note(change("disconnect_payments", { provider })); await note(report());
    const said = [...answers, ...logged].join("\n"); expect(answers.length).toBeGreaterThan(12); for (const secret of [given, wrong].flatMap(fields => Object.entries(fields).filter(([name]) => name === "key" || name === "secret").map(([, value]) => value))) { expect(said).not.toContain(secret); expect(said).not.toContain(secret.slice(4, -4)); }
  });

  it("is marked as a secret wherever it comes in", () => {
    const { properties } = changes.find(item => item.name === "connect_payments")!.input; for (const name of ["key", "secret"]) expect(properties[name]).toMatchObject({ writeOnly: true, format: "password" });
    expect(Object.entries(properties).filter(([, field]) => "writeOnly" in field).map(([name]) => name)).toEqual(["key", "secret"]);
  });
});

it("never lets a connected assistant connect or disconnect anything", async () => {
  expect(changes.map(item => item.name)).toEqual(["connect_payments", "disconnect_payments", "read_payments_again", "count_payments_once"]); for (const item of changes) { expect(item.right).toBe("share"); expect(APP_RIGHTS).not.toContain(item.right); }
  const tools = await answerMcp({ key: "s1", sites: [site], every: false, rights: APP_RIGHTS } as never, { jsonrpc: "2.0", id: 1, method: "tools/list" } as never, new Headers()) as { body?: { result: { tools: { name: string }[] } } }, names = tools.body!.result.tools.map(tool => tool.name);
  expect(names).toContain("get_payment_connections"); for (const item of changes) expect(names).not.toContain(item.name);
});
