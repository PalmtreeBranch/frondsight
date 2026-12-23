import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { save, type Keeping } from "../lib/payments/keep.ts";
import { nothing, type Other } from "../lib/payments/types.ts";
import { readShopOrder } from "../lib/payments/shopify.ts";
import { readOrder } from "../lib/payments/woocommerce.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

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
const rows = async () => (await sql<{ line: string }>("select concat_ws(' ', source, dedupe_key, revenue::float8, account_id) as line from frondsight.events where revenue is not null order by ts, dedupe_key")).map(row => row.line);

describe("an order that was paid through Stripe", () => {
  it("counts once, as an order of the shop, whichever of the two comes first", async () => {
    await paid(727, 9, 4_900); await shop([order(727, 9, "49.00")]);
    await shop([order(728, 8, "19.50")]); await paid(728, 8, 1_950);
    expect(await rows()).toEqual(["woocommerce s:wc:727 49 wc_26", "woocommerce s:wc:728 19.5 wc_26"]);
  });
});
