import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tx } from "../lib/core/db.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { forgetRates } from "../lib/money/rates.ts";
import { providerStates } from "../lib/payments/connect.ts";
import { save, type Keeping } from "../lib/payments/keep.ts";
import { leaveOut } from "../lib/payments/owner.ts";
import { nothing, type Payment } from "../lib/payments/types.ts";
import { readShopOrder } from "../lib/payments/shopify.ts";
import { readOrder } from "../lib/payments/woocommerce.ts";
import { chargedWords, ordersWords } from "../lib/payments/words.ts";
import { paidBy } from "../lib/reports/payments.ts";
import { stripeState } from "../lib/stripe/connect.ts";
import { linkCustomers } from "../lib/stripe/owner.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { storing, written } from "../lib/usage/meter.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { asItIs, expectCounted } from "./recount.ts";

/* A shop that takes cards through a Stripe account of its owner, with both of them connected here. Every payment is told twice, and is one. */

const NOW = new Date("2026-12-22T12:00:00Z"), DAY = 86_400_000;
const ago = (days: number, minutes = 0) => new Date(NOW.getTime() - days * DAY + minutes * 60_000);
let site: Site, workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); off = hostedOn();
  workspace = await workspaceIn("active", { created_at: ago(800), trial_ends_at: ago(780) }); site = await makeSite("s1", { currency: "EUR", workspace_id: workspace });
});
afterEach(async () => { try { await expectCounted(workspace); } finally { vi.useRealTimers(); off(); } });
afterAll(stop);

/** An order as WooCommerce sends it, paid with the plugin for Stripe. */
const order = (id: number, days: number, total: string, more: Record<string, unknown> = {}) => ({ id, status: "processing", currency: "EUR", date_created_gmt: ago(days, -1).toISOString().slice(0, 19), date_modified_gmt: ago(days).toISOString().slice(0, 19), date_paid_gmt: ago(days).toISOString().slice(0, 19), total, customer_id: 26, payment_method: "stripe", transaction_id: `ch_${id}`, refunds: [], line_items: [{ product_id: 93, name: "Handbook", total }], meta_data: [{ key: "_stripe_intent_id", value: `pi_${id}` }], ...more });
const shop = async (orders: ReturnType<typeof order>[], options: Keeping = {}) => { const told = nothing(); for (const one of orders) readOrder(told, one, new Map(one.refunds.map((refund: any) => [String(refund.id), new Date(refund.at)]))); return save(site, "woocommerce", told, { sure: true, ...options }); };

let counter = 0;
const event = (type: string, object: any, at: Date) => ({ id: `evt_${++counter}`, object: "event", created: at.getTime() / 1000, livemode: true, type, data: { object } });
/** What Stripe tells of the same payment. */
const paid = (id: number, days: number, minor: number, more: Record<string, unknown> = {}) => recordStripe(site, event("payment_intent.succeeded", { id: `pi_${id}`, object: "payment_intent", amount: minor, amount_received: minor, created: ago(days, -1).getTime() / 1000, currency: "eur", customer: `cus_${id}`, latest_charge: `ch_${id}`, metadata: { order_id: String(id) }, status: "succeeded", ...more }, ago(days)));
const rows = async () => (await sql<{ line: string }>("select concat_ws(' ', source, dedupe_key, revenue::float8, account_id) as line from frondsight.events where revenue is not null order by ts, dedupe_key collate \"C\"")).map(row => row.line);

const words = async (key: string) => (await sql<{ props: Record<string, unknown> }>("select props from frondsight.events where dedupe_key = $1", [key]))[0]?.props;
const accounts = async () => (await sql("select id from frondsight.accounts order by id")).map(row => row.id as string), links = async () => (await sql("select customer_id || ' ' || account_id as line from frondsight.stripe_customers order by 1")).map(row => row.line as string);
/** Money that went back, as Stripe tells it, and a payment that the bank took back. */
const back = (id: number, days: number, minor: number) => recordStripe(site, event("charge.refunded", { id: `ch_${id}`, object: "charge", amount_refunded: minor, currency: "eur", customer: `cus_${id}`, payment_intent: `pi_${id}` }, ago(days)));
const bank = (id: number, days: number, minor: number, status: string) => recordStripe(site, event("charge.dispute.closed", { id: `dp_${id}`, object: "dispute", amount: minor, currency: "eur", charge: `ch_${id}`, payment_intent: `pi_${id}`, created: ago(days).getTime() / 1000, status }, ago(days - 1)));
/** An order as Shopify sends it. It says that the money went through Stripe, and not which payment that is over there. */
const move = (id: number, kind: string, days: number, amount: string, more: Record<string, unknown> = {}) => ({ id: `gid://shopify/OrderTransaction/${id}`, kind, status: "SUCCESS", test: false, createdAt: ago(days).toISOString(), processedAt: ago(days).toISOString(), gateway: "stripe", amountSet: { shopMoney: { amount, currencyCode: "EUR" } }, ...more });
const sale = (id: number, moves: ReturnType<typeof move>[], customer: number | null = 7001) => ({ id: `gid://shopify/Order/${id}`, updatedAt: ago(0).toISOString(), test: false, sourceName: "web", customAttributes: [], customer: customer && { id: `gid://shopify/Customer/${customer}` }, customerJourneySummary: null, transactions: moves, disputes: [], lineItems: { nodes: [{ title: "Handbook" }] } });
const shopify = async (...orders: ReturnType<typeof sale>[]) => { const told = nothing(); for (const one of orders) readShopOrder(told, one); return save(site, "shopify", told, { sure: true }); };
function* orders<T>(list: T[]): Generator<T[]> { if (list.length < 2) { yield list; return; } for (const [i, one] of list.entries()) for (const rest of orders([...list.slice(0, i), ...list.slice(i + 1)])) yield [one, ...rest]; }

describe("an order that was paid through Stripe", () => {
  it("counts once, as an order of the shop, whichever of the two comes first", async () => {
    await paid(727, 9, 4_900); await shop([order(727, 9, "49.00")]);
    await shop([order(728, 8, "19.50")]); await paid(728, 8, 1_950);
    const once = ["woocommerce s:wc:727 49 wc_26", "woocommerce s:wc:728 19.5 wc_26"]; expect(await rows()).toEqual(once);
    // Whoever tells of it again changes nothing, and neither does a message of the shop.
    await paid(727, 9, 4_900); await shop([order(727, 9, "49.00"), order(728, 8, "19.50")]); await shop([order(727, 9, "49.00")], { sure: false }); await paid(728, 8, 1_950);
    expect(await rows()).toEqual(once); expect(await words("s:wc:727")).toMatchObject({ charge: "pi_727", payment: "s:wc:727", customer: "wc_26" }); expect(await words("s:wc:727")).not.toHaveProperty("guess");
  });
  it("counts once when both tell of it at the same moment", async () => {
    const all = Array.from({ length: 16 }, (_, i) => i);
    await Promise.all(all.flatMap(i => [shop([order(700 + i, 9 - i / 10, "49.00", { customer_id: 26 + (i % 3) })], { sure: i % 2 === 0 }), paid(700 + i, 9 - i / 10, 4_900, { customer: `cus_${i % 3}` })]));
    expect(await rows()).toEqual(all.map(i => `woocommerce s:wc:${700 + i} 49 wc_${26 + (i % 3)}`)); expect(await accounts()).toEqual(["wc_26", "wc_27", "wc_28"]);
  });
  it("has no room of its own to find in a full month, because it is there already", async () => {
    await paid(727, 9, 4_900); await shop([order(728, 8, "19.50")]); await written(true); const left = vi.fn(), room = { full: () => true, leave: left };
    expect(await shop([order(727, 9, "49.00")], { room })).toMatchObject({ payments: 1, left: 0 }); expect(left).not.toHaveBeenCalled(); expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26", "woocommerce s:wc:728 19.5 wc_26"]);
    expect(await shop([order(729, 7, "5.00")], { room })).toMatchObject({ payments: 0, left: 1 });
  });
  it("is found by its charge where the shop knows no more than that", async () => {
    const old = (id: number, days: number, total: string) => order(id, days, total, { payment_method: "stripe_cc", meta_data: [] });
    await shop([old(727, 9, "49.00")]); expect(await words("s:wc:727")).toMatchObject({ charge: "ch_727" }); await paid(727, 9, 4_900); expect(await words("s:wc:727")).toMatchObject({ charge: "pi_727" });
    // Stripe goes by another number, so what was here before is found by the amount and the moment.
    await paid(728, 8, 1_950); await shop([old(728, 8, "19.50")]); expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26", "woocommerce s:wc:728 19.5 wc_26"]); expect(await words("s:wc:728")).toMatchObject({ charge: "pi_728", guess: true });
    // An older interface of Stripe names the charge in a list.
    await shop([old(729, 7, "12.00")]); await paid(729, 7, 1_200, { latest_charge: undefined, charges: { data: [{ id: "ch_729" }] } }); expect(await rows()).toHaveLength(3);
  });
  it("lets those stand that went another way, although they are as much and were made at the same moment", async () => {
    // The account behind WooPayments belongs to WooCommerce, a transfer goes to the bank, and the last one went to a Stripe account that is not connected here.
    await shop([order(730, 5, "49.00", { payment_method: "woocommerce_payments" }), order(731, 5, "49.00", { payment_method: "bacs", transaction_id: "" }), order(732, 5, "49.00", { payment_method: "ppcp-gateway", transaction_id: "8AB12345CD678901E" })]); await shop([order(733, 5, "49.00")]);
    await paid(999, 5, 4_900); expect(await rows()).toEqual([...[730, 731, 732, 733].map(id => `woocommerce s:wc:${id} 49 wc_26`), "stripe st:pi_999 49 cus_999"]); expect(await words("s:wc:730")).not.toHaveProperty("charge");
  });
  it("goes back once, as the shop tells it, and what a bank takes back as Stripe tells it", async () => {
    const given = (id: number, total: string, amount: string) => order(id, 9, total, { refunds: [{ id: 1_000 + id, total: `-${amount}`, at: ago(6).toISOString() }] });
    await paid(727, 9, 4_900); await back(727, 6, 900); await shop([given(727, "49.00", "9.00")]);
    await shop([given(728, "20.00", "5.00")]); await back(728, 6, 500); await paid(728, 9, 2_000);
    const once = ["woocommerce s:wc:727 49 wc_26", "woocommerce s:wc:728 20 wc_26", "woocommerce s:wc:727:refund:1727 -9 wc_26", "woocommerce s:wc:728:refund:1728 -5 wc_26"]; expect(await rows()).toEqual(once);
    // The bank takes no more than what is left. It can be won after all.
    await bank(727, 3, 4_900, "lost"); expect(await rows()).toEqual([...once, "woocommerce s:wc:dp_727:dispute -40 wc_26"]); await shop([given(727, "49.00", "9.00")]); expect(await rows()).toHaveLength(5);
    await bank(727, 3, 4_900, "won"); expect(await rows()).toEqual(once);
    // Before the shop had said anything.
    await paid(740, 5, 3_000); await bank(740, 4, 3_000, "lost"); await shop([order(740, 5, "30.00")]); expect((await rows()).filter(row => row.includes("740"))).toEqual(["woocommerce s:wc:740 30 wc_26", "woocommerce s:wc:dp_740:dispute -30 wc_26"]);
  });
  it("is worth what it was in the currency of the site, and is found by what it was before that", async () => {
    await sql("insert into frondsight.rates (day, currency, rate) select day, 'USD', 1.25 from generate_series($1::date, $2::date, '1 day') day", [ago(30), ago(0)]); forgetRates(); await sql("update frondsight.sites set convert = true"); forgetSite("s1"); site = (await siteById("s1"))!;
    await paid(727, 9, 5_000, { currency: "usd" }); await shop([order(727, 9, "50.00", { currency: "USD" })]); const dollars = { amountSet: { shopMoney: { amount: "25", currencyCode: "USD" } } };
    await paid(801, 4, 2_500, { currency: "usd" }); await shopify(sale(1, [move(11, "SALE", 4, "", dollars)])); await shopify(sale(2, [move(12, "SALE", 3, "", dollars)])); await paid(802, 3, 2_500, { currency: "usd" });
    expect(await rows()).toEqual(["woocommerce s:wc:727 40 wc_26", "shopify sh:11 20 shopify_7001", "shopify sh:12 20 shopify_7001"]);
  });
  it("takes back what does not count any more, and has Stripe asked for it", async () => {
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at, again_at) values ('s1', '', '', now(), null)"); const again = async () => (await sql("select again_at is not null as again from frondsight.stripe_connections"))[0].again;
    await paid(727, 9, 4_900); await shop([order(727, 9, "49.00")]); expect(await again()).toBe(false);
    await shop([order(727, 9, "49.00")], { only: { products: ["94"], nameless: true } }); expect([await rows(), await again()]).toEqual([[], true]);
  });
});

describe("what the settings say about it", () => {
  const connected = async () => { await sql("insert into frondsight.payment_connections (site_id, provider, name, key_end, again_at) values ('s1', 'woocommerce', 'shop.example.com', '1234', null), ('s1', 'shopify', 'acme.myshopify.com', '1234', null), ('s1', 'dodo', null, '1234', null)"); };
  const cards = async () => Object.fromEntries((await providerStates(site)).map(({ provider, charged }) => [provider, charged])), told = async () => Object.fromEntries((await paidBy(site)).filter(row => row.payments).map(row => [row.provider, [row.payments, row.paidThroughStripe]]));
  it("is how many orders of a shop Stripe tells of as well, on both cards", async () => {
    await connected(); await shop([order(727, 9, "49.00"), order(728, 8, "19.50"), order(729, 7, "5.00", { payment_method: "bacs", transaction_id: "", meta_data: [] })]); await shopify(sale(1, [move(11, "SALE", 6, "49.0")]), sale(2, [move(12, "SALE", 5, "25.0")]));
    // Without Stripe there is nobody else who could count them.
    expect(await cards()).toEqual({ woocommerce: 0, shopify: 0, dodo: 0 }); expect(await stripeState("s1")).toBeUndefined();
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at, again_at) values ('s1', '', '7890', now(), null)"); await paid(727, 9, 4_900); await paid(740, 6, 4_900); await paid(741, 1, 700);
    expect(await cards()).toEqual({ woocommerce: 2, shopify: 1, dodo: 0 }); expect(await stripeState("s1")).toMatchObject({ payments: 1, orders: { woocommerce: 2, shopify: 1 } }); expect(await told()).toEqual({ stripe: [1, 0], woocommerce: [3, 2], shopify: [2, 1] });
  });
  it("is said so that it fits one and many", () => {
    expect([chargedWords(1, 1), chargedWords(1, 9), chargedWords(1_204, 9_000), chargedWords(3, 3)]).toEqual(["The payment went through Stripe. It counts here, and not a second time there.", "One of these payments went through Stripe. It counts here, and not a second time there.", "1,204 of these payments went through Stripe. They count here, and not a second time there.", "All payments went through Stripe. They count here, and not a second time there."]);
    expect([ordersWords({}), ordersWords({ woocommerce: 1 }), ordersWords({ woocommerce: 12, shopify: 1_200 })]).toEqual([null, "One order of WooCommerce went through Stripe. It counts at the shop, and not a second time here.", "1,212 orders of Shopify and WooCommerce went through Stripe. They count at the shop, and not a second time here."]);
  });
});

describe("whoever paid it", () => {
  /** A database says whose customer that is. */
  const names = async (customer: string, account: string) => { const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'App', 'X', '{}') on conflict do nothing returning id"); return storing(site, db => linkCustomers(db, "s1", [[customer, account]], id, async () => [])); };
  it("is known by both numbers from then on, and no account is left that only stood in", async () => {
    await paid(727, 9, 4_900); expect(await accounts()).toEqual(["cus_727"]); await shop([order(727, 9, "49.00")]); expect([await accounts(), await links()]).toEqual([["wc_26"], ["cus_727 wc_26", "wc_26 wc_26"]]);
    // Something that they bought without the shop.
    await paid(900, 5, 1_000, { customer: "cus_727" }); expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26", "stripe st:pi_900 10 wc_26"]);
    // A database says later whose customer that is at Stripe, and everything goes there: what was bought in the shop as well.
    await names("cus_727", "acme");
    expect([await rows(), await accounts(), await links()]).toEqual([["woocommerce s:wc:727 49 acme", "stripe st:pi_900 10 acme"], ["acme"], ["cus_727 acme", "wc_26 acme"]]);
    await shop([order(728, 1, "19.50"), order(727, 9, "49.00")]); expect((await rows()).at(-1)).toBe("woocommerce s:wc:728 19.5 acme");
  });
  it("is the account that Stripe knows, also when the shop comes first", async () => {
    await paid(727, 9, 4_900, { metadata: { account_id: "acme" } }); await shop([order(727, 9, "49.00")]); expect([await rows(), await accounts()]).toEqual([["woocommerce s:wc:727 49 acme"], ["acme"]]);
    await paid(900, 8, 1_000, { customer: "cus_728", metadata: { account_id: "globex" } }); await shop([order(728, 5, "19.50", { customer_id: 27 })]); expect((await rows()).at(-1)).toBe("woocommerce s:wc:728 19.5 wc_27");
    await paid(728, 5, 1_950); expect([(await rows()).at(-1), await accounts()]).toEqual(["woocommerce s:wc:728 19.5 globex", ["acme", "globex"]]); await shop([order(729, 2, "5.00", { customer_id: 27 })]); expect((await rows()).at(-1)).toBe("woocommerce s:wc:729 5 globex");
  });
  it("stays who it is where both know somebody", async () => {
    await names("wc_26", "globex"); await paid(727, 9, 4_900, { metadata: { account_id: "acme" } }); await shop([order(727, 9, "49.00"), order(728, 8, "19.50")]); await paid(728, 8, 1_950, { customer: "cus_727" });
    expect([await rows(), await accounts(), await links()]).toEqual([["woocommerce s:wc:727 49 globex", "woocommerce s:wc:728 19.5 globex"], ["acme", "globex"], ["cus_727 acme", "wc_26 globex"]]);
  });
  it("is one order for a guest, also where Stripe takes two guests for one customer", async () => {
    const guest = (id: number, days: number) => order(id, days, "49.00", { customer_id: 0 }), whose = { customer: "cus_same" };
    await paid(727, 9, 4_900, whose); await paid(728, 8, 4_900, whose); await shop([guest(727, 9), guest(728, 8)]); await shop([guest(729, 7)]); await paid(729, 7, 4_900, whose);
    expect(await rows()).toEqual([727, 728, 729].map(id => `woocommerce s:wc:${id} 49 wc_order_${id}`)); expect(await accounts()).toEqual(["wc_order_727", "wc_order_728", "wc_order_729"]);
  });
  it("does not come back once they were erased, neither by the shop nor by Stripe", async () => {
    await paid(727, 9, 4_900); await shop([order(727, 9, "49.00"), order(728, 8, "19.50", { customer_id: 0 })]); await paid(750, 8, 1_950); await paid(760, 6, 700, { customer: null });
    for (const id of ["wc_26", "wc_order_728"]) expect(await eraseAccount("s1", id)).toMatchObject({ found: true, events: 1 });
    // What was counted stays counted, whoever is erased.
    await asItIs(workspace); await paid(727, 9, 4_900); await paid(728, 8, 1_950); await back(727, 1, 900); await shop([order(727, 9, "49.00"), order(728, 8, "19.50", { customer_id: 0 })]);
    // Another sale over the same amount at that moment has nothing to do with it.
    expect(await rows()).toEqual(["stripe st:pi_750 19.5 cus_750", "stripe st:pi_760 7"]); expect(await accounts()).toEqual(["cus_750"]);
  });
  it("is ignored at Stripe as well, once somebody ignores the order", async () => {
    await tx(db => leaveOut(db, "s1", ["s:wc:727"])); await paid(727, 9, 4_900); await shop([order(727, 9, "49.00")]); expect(await rows()).toEqual([]); await paid(727, 9, 4_900); expect(await rows()).toEqual([]);
  });
});

describe("an order of which nobody knows the number at Stripe", () => {
  it("is found by the amount and the moment, whichever comes first", async () => {
    await paid(727, 9, 4_900); await shopify(sale(1, [move(11, "SALE", 9, "49.0")])); await shopify(sale(2, [move(12, "SALE", 8, "49.0")], 7002)); await paid(728, 8, 4_900);
    expect(await rows()).toEqual(["shopify sh:11 49 shopify_7001", "shopify sh:12 49 shopify_7002"]); expect([await words("sh:11"), await words("sh:12")]).toMatchObject([{ charge: "pi_727", guess: true }, { charge: "pi_728", guess: true }]);
    // Nothing is concluded from that about who it was, and nobody is left who only stood in.
    expect([await accounts(), await links()]).toEqual([["shopify_7001", "shopify_7002"], ["shopify_7001 shopify_7001", "shopify_7002 shopify_7002"]]);
    // Later on both sides tell of it again, and Stripe tells what went back.
    await shopify(sale(1, [move(11, "SALE", 9, "49.0"), move(13, "REFUND", 2, "9.0")])); await paid(727, 9, 4_900); await back(727, 2, 900); await bank(728, 5, 4_900, "lost"); expect(await rows()).toEqual(["shopify sh:11 49 shopify_7001", "shopify sh:12 49 shopify_7002", "shopify sh:dp_728:dispute -49 shopify_7002", "shopify sh:13 -9 shopify_7001"]);
  });
  it("goes back once, also where Stripe never told of the payment itself", async () => {
    // Its webhook is younger than the order. What a charge says of the money that came in with it is all that there is to go by.
    const gone = (id: number, days: number, more: Record<string, unknown> = {}) => recordStripe(site, event("charge.refunded", { id: `ch_${id}`, object: "charge", amount: 4_900, amount_captured: 4_900, amount_refunded: 500, created: ago(9).getTime() / 1000 + 20, currency: "eur", customer: `cus_${id}`, payment_intent: `pi_${id}`, ...more }, ago(days)));
    await shopify(sale(1, [move(11, "SALE", 9, "49.00")])); await gone(1, 5); await shopify(sale(1, [move(11, "SALE", 9, "49.00"), move(12, "REFUND", 5, "5.00")])); await gone(1, 5);
    const once = ["shopify sh:11 49 shopify_7001", "shopify sh:12 -5 shopify_7001"]; expect(await rows()).toEqual(once); expect(await words("sh:11")).toMatchObject({ charge: "pi_1", guess: true });
    // Another amount, another day, or a payment that Stripe did tell of is one of its own.
    await gone(2, 4, { amount: 5_000, amount_captured: 5_000 }); await gone(3, 3, { created: ago(8).getTime() / 1000 }); expect((await rows()).filter(row => row.startsWith("stripe"))).toHaveLength(2);
    await shopify(sale(4, [move(41, "SALE", 2, "20.00")], 7004)); await recordStripe(site, event("invoice.paid", { id: "in_4", object: "invoice", amount_paid: 2_000, created: ago(2).getTime() / 1000, currency: "eur", customer: "cus_4", payment_intent: "pi_4", status_transitions: { paid_at: ago(2).getTime() / 1000 } }, ago(2)));
    await gone(4, 1, { amount: 2_000, amount_captured: 2_000, created: ago(2).getTime() / 1000 }); expect((await rows()).slice(-3)).toEqual(["shopify sh:41 20 shopify_7004", "stripe st:in_4 20 cus_4", expect.stringMatching(/^stripe st:evt_\d+ -5 cus_4$/)]); expect(await words("sh:41")).toMatchObject({ charge: "stripe" });
  });
  it("belongs to nobody where the shop knows nobody, and not to whoever paid the other one", async () => {
    await paid(727, 9, 4_900, { metadata: { account_id: "acme" } }); await shopify(sale(1, [move(11, "SALE", 9, "49.0")], null)); expect(await rows()).toEqual(["shopify sh:11 49"]);
    // An account that somebody named is a real one, and stays.
    expect(await accounts()).toEqual(["acme"]);
  });
  it("is found by when the card was checked, where the money was taken days later", async () => {
    const held = (id: number, days: number) => [move(id, "AUTHORIZATION", days, "49.0"), move(id + 1, "CAPTURE", days - 3, "49.0")];
    await paid(727, 9, 4_900); await shopify(sale(1, held(20, 9))); await shopify(sale(2, held(30, 8))); expect(await words("sh:31")).toMatchObject({ charge: `stripe ${ago(8).toISOString()}` }); await paid(728, 8, 4_900);
    // Or by when it was taken, which is what a message says.
    await shopify(sale(3, held(40, 7))); await paid(729, 4, 4_900); expect(await rows()).toEqual(["shopify sh:21 49 shopify_7001", "shopify sh:31 49 shopify_7001", "shopify sh:41 49 shopify_7001"]);
  });
  it("leaves alone what cannot be its money, although it is as much", async () => {
    const minute = 1 / 1_440, near = minute / 10, here = async (id: string) => (await rows()).filter(row => row.includes(id));
    // The shop knows the number, and Stripe has not told of it yet. What is there was paid by somebody else at that moment.
    await paid(999, 9 - near, 4_900); await shop([order(727, 9, "49.00")]); const both = ["woocommerce s:wc:727 49 wc_26", "stripe st:pi_999 49 cus_999"];
    expect(await rows()).toEqual(both); expect(await words("s:wc:727")).toMatchObject({ charge: "pi_727" }); expect(await words("s:wc:727")).not.toHaveProperty("guess"); await paid(727, 9, 4_900); expect(await rows()).toEqual(both);
    // Ten minutes apart they are two sales, whichever of them is told first.
    await paid(801, 8 + 10 * minute, 4_900); await shopify(sale(1, [move(11, "SALE", 8, "49.0")])); await paid(802, 8 - 10 * minute, 4_900); expect([await here("sh:11"), await here("pi_801"), await here("pi_802")].map(found => found.length)).toEqual([1, 1, 1]); expect(await words("sh:11")).toMatchObject({ charge: "stripe" });
    // This one was for an invoice, which comes a little later. The order has a payment of its own.
    await paid(803, 7, 4_900, { invoice: "in_803" }); await shopify(sale(3, [move(31, "SALE", 7, "49.0")], 7003)); await recordStripe(site, event("invoice.paid", { id: "in_803", object: "invoice", amount_paid: 4_900, created: ago(7).getTime() / 1000, currency: "eur", customer: "cus_803", status_transitions: { paid_at: ago(7).getTime() / 1000 } }, ago(7)));
    await paid(804, 7 - near, 4_900); expect([await here("sh:31"), await here("in_803"), await here("pi_80").then(found => found.filter(row => /pi_80[34]/.test(row)))]).toEqual([["shopify sh:31 49 shopify_7003"], ["stripe st:in_803 49 cus_803"], []]); expect(await words("sh:31")).toMatchObject({ charge: "pi_804", guess: true });
    // Two orders that are told in one go share no payment. The second one waits for its own.
    await paid(805, 6, 4_900); await shopify(sale(5, [move(51, "SALE", 6, "49.0")], 7005), sale(6, [move(61, "SALE", 6 - near, "49.0")], 7006)); expect([await words("sh:51"), await words("sh:61")].map(props => props?.charge).sort()).toEqual(["pi_805", "stripe"]);
    await paid(806, 6 - near, 4_900); expect([await words("sh:51"), await words("sh:61")].map(props => props?.charge).sort()).toEqual(["pi_805", "pi_806"]); expect([...await here("sh:51"), ...await here("sh:61"), ...await here("pi_805"), ...await here("pi_806")]).toHaveLength(2);
  });
  it("counts each of two that are alike once, and a sale beside them as well, in whatever order all of it comes", async () => {
    let n = 0; const expected: string[] = [];
    for (const way of orders(["A", "B", "a", "b", "c"])) {
      const days = 200 - n, id = 10_000 + 10 * n++, minute = 1 / 1_440, does: Record<string, () => Promise<unknown>> = { A: () => shopify(sale(id, [move(id, "SALE", days, "49.0")])), B: () => shopify(sale(id + 1, [move(id + 1, "SALE", days - minute, "49.0")])), a: () => paid(id, days - .1 * minute, 4_900), b: () => paid(id + 1, days - 1.1 * minute, 4_900), c: () => paid(id + 2, days - .5 * minute, 4_900) };
      for (const step of way) await does[step](); expected.push(way.join(""));
    }
    const found = await sql<{ line: string }>("select string_agg(source, ' ' order by source) as line from frondsight.events where revenue = 49 group by ts::date order by ts::date"); expect(found.map((row, i) => `${expected[i]} ${row.line}`)).toEqual(expected.map(way => `${way} shopify shopify stripe`));
  }, 240_000);
  it("changes its mind when the shop says the number after all", async () => {
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at, again_at) values ('s1', '', '', now(), null)"); const near = 1 / 14_400;
    await paid(999, 9 - near, 4_900); await paid(727, 9 - 5 * near, 4_900); await shop([order(727, 9, "49.00", { transaction_id: "", meta_data: [] })]); expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26", "stripe st:pi_727 49 cus_727"]);
    await shop([order(727, 9, "49.00")]); expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26"]); expect(await words("s:wc:727")).toMatchObject({ charge: "pi_727" }); expect(await words("s:wc:727")).not.toHaveProperty("guess");
    // The other sale was taken for this one, so Stripe is asked for it.
    expect((await sql("select again_at is not null as again from frondsight.stripe_connections"))[0].again).toBe(true); await paid(999, 9 - near, 4_900); expect(await rows()).toHaveLength(2);
  });
});

describe("what Dodo takes through a Stripe account of the shop", () => {
  const dodo = (id: string, days: number, amount: number, more: Partial<Payment> = {}, options: Keeping = {}) => save(site, "dodo", { ...nothing(), payments: [{ id, at: ago(days), amount, currency: "EUR", reason: null, subscription: null, products: [], through: "stripe", customer: "cus_d1", account: null, user: null, external: null, hints: [], visit: null, datafast: null, test: false, ...more } as Payment] }, { sure: true, ...options });
  it("counts at Dodo as long as Stripe only sends messages, and at Stripe once everything is read there", async () => {
    await dodo("pay_1", 9, 49); await paid(727, 9, 4_900); await paid(728, 8, 1_950); await dodo("pay_2", 8, 19.5); expect(await rows()).toEqual(["dodo dodo:pay_1 49 dodo:cus_d1", "dodo dodo:pay_2 19.5 dodo:cus_d1"]);
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at, again_at) values ('s1', '', '', now(), null)");
    // With a key Stripe tells all of it, and Dodo leaves out what went through there.
    await paid(727, 9, 4_900); expect(await dodo("pay_1", 9, 49)).toMatchObject({ through: 1, payments: 0 }); await dodo("pay_2", 8, 19.5); await paid(728, 8, 1_950); expect((await rows()).map(row => row.split(" ").slice(0, 3).join(" "))).toEqual(["stripe st:pi_727 49", "stripe st:pi_728 19.5"]);
  });
});
