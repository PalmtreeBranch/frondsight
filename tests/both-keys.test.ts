import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { connectProvider, disconnectProvider, providerStates } from "../lib/payments/connect.ts";
import { readProviders } from "../lib/payments/read.ts";
import { countOnce, lookTwice, twiceOf } from "../lib/payments/twice.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { FakeDodo, FakeShopify, FakeWooCommerce, type FakeProvider } from "./fake-providers.ts";
import { charge, event, FakeStripe, refund } from "./fake-stripe.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/* A shop and the Stripe account that takes its cards, each connected with a key of its own and read for real, in either order. */

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, KEY = "rk_live_working1234567890", HERE = "https://stats.example.com", quick = (key: string) => stripeClient(key, async () => {});
type Shop = FakeWooCommerce | FakeShopify | FakeDodo;
/** As long as a number at Stripe really is. */
const at = (kind: "ch" | "pi", number: number) => `${kind}_3MtwBwLkdIwHu7${String(number).padStart(4, "0")}`;
let off: () => void, workspace: string, ann: string, shops: FakeProvider[] = [], stripe: FakeStripe, start: number;
beforeEach(async () => {
  await reset(); await sql("delete from frondsight.chores"); (globalThis as { __frondsightLines?: unknown }).__frondsightLines = undefined; start = Math.floor(Date.now() / DAY) * DAY - 40 * DAY;
  (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = { instead: url => shops.map(shop => shop.instead(url)).find(Boolean) ?? "http://127.0.0.1:9", wait: async () => {} };
  for (const way of ["error", "warn", "log"] as const) vi.spyOn(console, way).mockImplementation(() => {});
  off = hostedOn(); workspace = await workspaceIn("active", { created_at: new Date(Date.now() - 800 * DAY), trial_ends_at: new Date(Date.now() - 780 * DAY) }); await makeSite("s1", { workspace_id: workspace, currency: "EUR" }); ann = (await makeMember("ann@example.com", "admin", workspace)).id;
  stripe = new FakeStripe(); process.env.STRIPE_API_URL = await stripe.start();
});
afterEach(async () => { try { await expectCounted(workspace); } finally { off(); vi.restoreAllMocks(); await Promise.all([stripe, ...shops].map(shop => shop.stop())); shops = []; delete process.env.STRIPE_API_URL; } });
afterAll(async () => { (globalThis as { __frondsightOutside?: Outside }).__frondsightOutside = undefined; await stop(); });

const opens = async <T extends Shop>(shop: T): Promise<T> => { shops.push(await shop.start()); return shop; }, iso = (at: number) => new Date(at).toISOString();
/** One sale for 12.50 EUR, as the shop has it and as the Stripe account of the shop has it. */
function sale(shop: Shop, number: number, when: number) {
  const id = shop.sold(number, when), order = shop.money().at(-1);
  if (shop instanceof FakeWooCommerce) Object.assign(order, { payment_method: "stripe", transaction_id: at("ch", number), meta_data: [{ id: 2, key: "_stripe_intent_id", value: at("pi", number) }] }); else if (shop instanceof FakeShopify) order.transactions[0].gateway = "stripe"; else order.payment_provider = "stripe";
  const money = stripe.add("/v1/charges", charge(1_250, iso(when), { id: at("ch", number), payment_intent: at("pi", number), currency: "eur", customer: `cus_${number}` })); stripe.add("/v1/events", event("charge.succeeded", money, iso(when)));
  return { id, order, money };
}
/** 5.00 of it goes back, by a click in the shop. */
function giveBack(shop: Shop, { id, money }: ReturnType<typeof sale>, when: number) { shop.giveBack(id, when); const back = stripe.add("/v1/refunds", refund(money, 500, iso(when))); money.amount_refunded = 500; stripe.add("/v1/events", event("charge.refunded", { ...money }, iso(when)), event("refund.created", back, iso(when))); }
const readShop = async () => { for (let turn = 0; turn < 60; turn++) if ((await readProviders((await siteById("s1"))!, { signal: new AbortController().signal })).again) return; throw new Error("It never ends."); };
const readMoney = async () => { for (let turn = 0; turn < 60; turn++) if (!(await readStripe("s1", { client: quick })).more) return; throw new Error("It never ends."); };
const withShop = async (provider: string, shop: Shop, old?: "keep" | "drop") => { await connectProvider("s1", provider, shop.given, ann, HERE, old); await readShop(); }, withStripe = async () => { await connectStripe("s1", KEY, quick); await readMoney(); };
/** Time goes by, and everybody is asked again. */
const later = async () => { for (const table of ["stripe_connections", "payment_connections"]) await sql(`update frondsight.${table} set asked_at = null`); await readShop(); await readMoney(); };
/** How many amounts each of them told, refunds among them, and what they add up to. */
const sums = async () => Object.fromEntries((await sql<{ source: string; n: number; sum: number }>("select source, count(*)::int as n, sum(revenue)::float8 as sum from frondsight.events where revenue is not null group by 1")).map(row => [row.source, [row.n, row.sum]]));
const states = async () => Object.fromEntries((await providerStates((await siteById("s1"))!)).map(state => [state.provider, state]));

describe.each([["woocommerce", () => new FakeWooCommerce(false)], ["shopify", () => new FakeShopify(false)]] as [string, () => Shop][])("%s and Stripe", (provider, made) => {
  it.each(["the shop", "Stripe"])("count every order once when %s was connected first", async first => {
    const shop = await opens(made()), sold = Array.from({ length: 12 }, (_, i) => sale(shop, i + 1, start + i * DAY)); giveBack(shop, sold[3], start + 14 * DAY);
    // This one was sold somewhere else.
    stripe.add("/v1/charges", charge(9_900, iso(start + 5 * DAY + HOUR), { currency: "eur" }));
    if (first === "Stripe") { await withStripe(); expect(await sums()).toEqual({ stripe: [14, 244] }); await withShop(provider, shop); } else { await withShop(provider, shop); expect(await sums()).toEqual({ [provider]: [13, 145] }); await withStripe(); }
    const once = { [provider]: [13, 145], stripe: [1, 99] }; expect(await sums()).toEqual(once); await later(); expect(await sums()).toEqual(once);
    expect(await states()).toMatchObject({ [provider]: { payments: 12, charged: 12 } }); expect(await stripeState("s1")).toMatchObject({ orders: { [provider]: 12 } });
    // What is sold from then on is told by whoever is asked first. So is what goes back of it.
    const next = sale(shop, 20, Date.now() - 9 * MINUTE); await later(); const then = sale(shop, 21, Date.now() - 6 * MINUTE); await sql("update frondsight.stripe_connections set asked_at = null"); await readMoney(); await later(); expect(await sums()).toEqual({ [provider]: [15, 170], stripe: [1, 99] });
    giveBack(shop, next, Date.now() - 3 * MINUTE); await later(); giveBack(shop, then, Date.now() - 2 * MINUTE); await sql("update frondsight.stripe_connections set asked_at = null"); await readMoney(); await later(); expect(await sums()).toEqual({ [provider]: [17, 160], stripe: [1, 99] });
    // Everything that both of them know, once more from the first day.
    await sql("update frondsight.stripe_connections set again_at = now()"); await sql("update frondsight.payment_connections set again_at = now()"); await later(); await later(); expect(await sums()).toEqual({ [provider]: [17, 160], stripe: [1, 99] });
  }, 60_000);
});

describe("WooCommerce and Stripe", () => {
  it.each([true, false])("count a renewal that carries the number of the first order, with the shop first: %s", async first => {
    const shop = await opens(new FakeWooCommerce(false)); sale(shop, 1, start); const { order } = sale(shop, 2, start + 30 * DAY); order.meta_data = [{ id: 2, key: "_stripe_intent_id", value: at("pi", 1) }];
    if (first) { await withShop("woocommerce", shop); await withStripe(); } else { await withStripe(); await withShop("woocommerce", shop); }
    expect(await sums()).toEqual({ woocommerce: [2, 25] }); await later(); expect(await sums()).toEqual({ woocommerce: [2, 25] });
  }, 30_000);
  it("have what Stripe knows back when the orders of the shop are taken out", async () => {
    const shop = await opens(new FakeWooCommerce(false)); for (const number of [1, 2, 3]) sale(shop, number, start + number * DAY); await withStripe(); await withShop("woocommerce", shop); expect(await sums()).toEqual({ woocommerce: [3, 37.5] });
    // The other shop is paid by bank transfer.
    const other = await opens(new FakeWooCommerce(false, "https://globex.example.com")); for (const number of [7, 8]) { other.sold(number, start + number * DAY); Object.assign(other.orders.at(-1), { payment_method: "bacs", transaction_id: "" }); }
    await withShop("woocommerce", other, "drop"); await readMoney(); expect(await sums()).toEqual({ stripe: [3, 37.5], woocommerce: [2, 25] }); await later(); expect(await sums()).toEqual({ stripe: [3, 37.5], woocommerce: [2, 25] });
  }, 30_000);
  it("still count each order once after one of the two was disconnected", async () => {
    const shop = await opens(new FakeWooCommerce(false)); for (const number of [1, 2]) sale(shop, number, start + number * DAY); await withShop("woocommerce", shop); await withStripe();
    // What came in stays. A payment that only Stripe tells of from then on is one of Stripe.
    await disconnectProvider("s1", "woocommerce"); sale(shop, 3, Date.now() - 9 * MINUTE); await sql("update frondsight.stripe_connections set asked_at = null, again_at = now()"); await readMoney(); expect(await sums()).toEqual({ woocommerce: [2, 25], stripe: [1, 12.5] });
    // The shop comes back, and with it the order that belongs to that payment.
    await withShop("woocommerce", shop); await later(); expect(await sums()).toEqual({ woocommerce: [3, 37.5] });
    await disconnectStripe("s1"); await sql("update frondsight.payment_connections set asked_at = null, again_at = now()"); await readShop(); expect(await sums()).toEqual({ woocommerce: [3, 37.5] });
  }, 30_000);
  it("are one place for what the shop sends from its own server, under the number at Stripe", async () => {
    const shop = await opens(new FakeWooCommerce(false)); for (const number of [1, 2, 3]) sale(shop, number, start + number * DAY); await withShop("woocommerce", shop); await withStripe(); const site = (await siteById("s1"))!;
    // Another day and without the tax, so nothing but the number can tell.
    await recordServerEvents(site, [{ event: "order_paid", accountId: "acme", revenue: 10, currency: "EUR", timestamp: iso(start + 6 * DAY), props: { payment_id: at("pi", 2) } }]); await later(); for (let turn = 0; "again" in (await lookTwice(site)) && turn < 50; turn++);
    expect((await twiceOf("s1")).found).toMatchObject({ payments: 1, providers: ["woocommerce"], own: ["server"] });
    await countOnce(site, true); for (let turn = 0; (await twiceOf("s1")).working && turn < 50; turn++) await lookTwice((await siteById("s1"))!); expect(await sums()).toEqual({ woocommerce: [3, 37.5] });
  }, 30_000);
});

describe("Dodo Payments and Stripe", () => {
  it("count what Dodo takes through a Stripe account of the shop where all of it is read", async () => {
    const shop = await opens(new FakeDodo(false)); for (const number of [1, 2, 3]) sale(shop, number, start + number * DAY); shop.sold(4, start + 4 * DAY); await withShop("dodo", shop); expect(await sums()).toEqual({ dodo: [4, 50] });
    // Stripe knows the money of three of them, and the fourth went another way.
    await withStripe(); await later(); expect(await sums()).toEqual({ stripe: [3, 37.5], dodo: [1, 12.5] }); sale(shop, 5, Date.now() - 9 * MINUTE); await later(); expect(await sums()).toEqual({ stripe: [4, 50], dodo: [1, 12.5] });
    // Without a key for Stripe, Dodo is the only one that tells of anything.
    await disconnectStripe("s1"); sale(shop, 6, Date.now() - 5 * MINUTE); await sql("update frondsight.payment_connections set asked_at = null"); await readShop(); expect(Object.values(await sums()).reduce((sum, [, amount]) => sum + (amount as number), 0)).toBe(75);
  }, 30_000);
});
