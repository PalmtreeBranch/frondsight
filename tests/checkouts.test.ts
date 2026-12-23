import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tidy } from "../lib/chores/tidy.ts";
import { tx } from "../lib/core/db.ts";
import type { Site } from "../lib/core/sites.ts";
import { eraseAccount, eraseUser } from "../lib/ingest/erase.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents, type BrowserHit } from "../lib/ingest/record.ts";
import { checkoutNumber } from "../lib/payments/checkouts.ts";
import { save } from "../lib/payments/keep.ts";
import { HEARSAY, tieCustomer } from "../lib/payments/owner.ts";
import type { Payment, Person, Subscribed, Told } from "../lib/payments/types.ts";
import { sourceReport } from "../lib/query/attribution.ts";
import { resolveRange } from "../lib/query/range.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe } from "../lib/stripe/connect.ts";
import { linkCustomers } from "../lib/stripe/owner.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { storing } from "../lib/usage/meter.ts";
import { customer, event, FakeStripe, invoice, price, session, subscription } from "./fake-stripe.ts";
import { from, hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/*
 * The page that buyers come back to has the number of the checkout in its address. Whichever is here first, the payment or
 * the page view, they find each other. And many sign up on that page: then everything they paid and what brought them is theirs.
 */

const NOW = new Date("2026-12-22T12:00:00Z"), KEY = "rk_live_working1234567890", MINUTE = 60_000, DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY), iso = (days: number) => ago(days).toISOString(), at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
const quick = (key: string) => stripeClient(key, async () => {});
let shop: FakeStripe, site: Site, workspace: string, off: () => void;
beforeEach(async () => {
  await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); off = hostedOn(); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
  workspace = await workspaceIn("active", { created_at: ago(400), trial_ends_at: ago(386) }); site = await makeSite("s1", { currency: "USD", workspace_id: workspace });
});
afterEach(async () => { await expectCounted(workspace); vi.useRealTimers(); await shop.stop(); off(); delete process.env.STRIPE_API_URL; });
afterAll(stop);

const AD = { us: "google", um: "cpc" }, NUMBER = "cs_live_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0", POLAR = "1dbfc517-0bbf-4301-9ba8-555ca42b9737", PADDLE = "txn_01hv8wptq8987qeep44cyrewp9";
/** A message of the script, so many minutes from now. Every page view has a name, as the script gives it. */
const look = async (minutes: number, more: BrowserHit = {}, ip = "9.9.9.9") => { const k = more.k ?? randomUUID(); vi.setSystemTime(at(minutes)); await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/thanks", ...more, k }, from(ip), at(minutes)); return k; };
const buys = (minutes: number, more: any = {}, type = "checkout.session.completed") => { vi.setSystemTime(at(minutes)); return recordStripe(site, event(type, session(at(minutes).toISOString(), { id: NUMBER, amount_total: 4900, currency: "usd", payment_intent: "pi_1", ...more }), at(minutes))); };
const accounts = () => sql("select id, created_at, channel from frondsight.accounts order by id"), visits = async () => (await sql("select account_id from frondsight.sessions order by started_at, id")).map(row => row.account_id);
const owners = async () => (await sql("select account_id from frondsight.events where revenue is not null order by ts, id")).map(row => row.account_id), kept = () => sql("select key, visit, customer_id from frondsight.checkouts");
const links = async () => Object.fromEntries((await sql("select customer_id, account_id from frondsight.stripe_customers order by 1")).map(row => [row.customer_id, row.account_id]));
const bySource = async () => Object.fromEntries((await sourceReport(site, resolveRange({ range: "30d" }, site.timezone, at(60)))).rows.map(row => [row.value, { signups: row.signups, customers: row.customers, revenue: row.revenue }]));

const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null }, told = (more: Partial<Told>): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], ...more });
const paid = (more: Partial<Payment>): Payment => ({ ...nobody, id: "one", at: at(2), amount: 49, currency: "USD", reason: null, subscription: null, products: [], checkout: null, test: false, ...more });

describe("the number in the address", () => {
  it.each([NUMBER, NUMBER.replace("live", "test"), POLAR, PADDLE])("%s is one", number => expect(checkoutNumber(number)).toBe(number));
  it("is the same however a provider writes it", () => expect(checkoutNumber(POLAR.toUpperCase())).toBe(POLAR));
  it.each(["abc", "123", "", "cs_live_", "cs_live_a b", "cs_other_a1B2c3D4e5F6", `${NUMBER}'; drop`, `cs_live_${"a".repeat(300)}`, "txn_1", POLAR.slice(1), `${POLAR}\n`, "ann@example.com", null, undefined, 7, {}, [NUMBER]])("%j is something of the page's own", value => expect(checkoutNumber(value)).toBeNull());
  it("leaves nothing here when it is none, and never stands anywhere as it was", async () => {
    for (const co of ["abc", 123, { a: 1 }, null]) await look(0, { co }); expect(await kept()).toEqual([]);
    await look(1, { co: NUMBER }); expect((await kept())[0].key).toMatch(/^[0-9a-f]{64}$/); expect(JSON.stringify([await sql("select * from frondsight.events"), await sql("select * from frondsight.sessions"), await kept()])).not.toContain(NUMBER.slice(8));
  });
  it("is only taken from a page that was stored", async () => {
    site = { ...site, left_out: { paths: ["/thanks"] } }; await look(0, { co: NUMBER }); await recordBrowserHit(site, { n: "bought", u: "https://shop.example/", co: NUMBER, k: randomUUID() }, from(), at(1)); expect(await kept()).toEqual([]);
    await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", co: NUMBER, k: randomUUID() }, from("9.9.9.9", "Googlebot/2.1"), at(1)); expect(await kept()).toEqual([]); await look(2, { co: NUMBER, u: "https://shop.example/" }); expect(await kept()).toHaveLength(1);
  });
});

describe("a payment at Stripe and the page after it", () => {
  const ORDERS: [string, (buy: () => Promise<unknown>, back: () => Promise<unknown>) => Promise<void>][] = [
    ["the payment is told first", async (buy, back) => { await buy(); await back(); }],
    ["the page is first", async (buy, back) => { await back(); await buy(); }],
    ["both at once", async (buy, back) => { await Promise.all([buy(), back()]); }],
    ["all of it twice", async (buy, back) => { await Promise.all([buy(), back(), buy()]); await back(); await buy(); }],
  ];
  it.each(ORDERS)("find each other for a customer: %s", async (_, run) => {
    await look(0, AD); await run(() => buys(2, { customer: "cus_1" }), () => look(3, { co: NUMBER, r: "https://checkout.stripe.com/" }));
    expect(await accounts()).toEqual([{ id: "cus_1", created_at: null, channel: "Paid search" }]); expect(await owners()).toEqual(["cus_1"]); expect(await visits()).toEqual(["cus_1"]); expect(await bySource()).toEqual({ "Paid search": { signups: 0, customers: 1, revenue: 49 } });
  });
  it.each(ORDERS)("find each other for a guest without a number: %s", async (_, run) => {
    await look(0, AD); await run(() => buys(2), () => look(3, { co: NUMBER }));
    const [one, ...more] = await accounts(); expect(more).toEqual([]); expect(one).toMatchObject({ created_at: null, channel: "Paid search" }); expect(one.id).toMatch(/^buyer_[0-9a-f]{12}$/); expect(await owners()).toEqual([one.id]); expect(await visits()).toEqual([one.id]);
  });
  it.each(ORDERS)("go to the account of whoever is signed in: %s", async (_, run) => {
    await look(0, { ...AD, uid: "u1", aid: "org_1" }); await run(() => buys(2, { customer: "cus_1" }), () => look(3, { co: NUMBER, uid: "u1", aid: "org_1" }));
    expect((await accounts()).map(row => row.id)).toEqual(["org_1"]); expect(await owners()).toEqual(["org_1"]); expect(await links()).toEqual({ cus_1: "org_1" });
  });
  it("give the refunds of a guest along, in any order", async () => {
    await look(0, AD); await buys(2); await recordStripe(site, event("charge.refunded", { id: "ch_1", object: "charge", payment_intent: "pi_1", amount_refunded: 1000, currency: "usd", customer: null, metadata: {} }, at(3))); expect(await owners()).toEqual([null, null]);
    await look(4, { co: NUMBER }); await recordStripe(site, event("charge.refunded", { id: "ch_1", object: "charge", payment_intent: "pi_1", amount_refunded: 1500, currency: "usd", customer: null, metadata: {} }, at(5)));
    const [{ id }] = await accounts(); expect(await owners()).toEqual([id, id, id]); expect(await bySource()).toEqual({ "Paid search": { signups: 0, customers: 1, revenue: 34 } });
  });
  it("find each other for a trial, whose first payment comes weeks later", async () => {
    await look(-20 * 1440, AD); vi.setSystemTime(at(-20 * 1440 + 2)); const buyer = customer(at(-20 * 1440 + 1).toISOString()), month = price(4900, { currency: "usd" }), sub = subscription(buyer, [[month]], at(-20 * 1440 + 1).toISOString(), { currency: "usd" });
    await buys(-20 * 1440 + 2, { customer: buyer.id, mode: "subscription", subscription: sub.id, amount_total: 0, payment_intent: null, payment_status: "no_payment_required" }); await look(-20 * 1440 + 3, { co: NUMBER });
    vi.setSystemTime(NOW); await recordStripe(site, event("invoice.paid", invoice(sub, [{ amount: 4900, from: iso(6), to: iso(-24), price: month }]), iso(6))); expect(await bySource()).toEqual({ "Paid search": { signups: 0, customers: 1, revenue: 49 } });
  });
  it("find each other when the key reads it later on, also among many", async () => {
    await look(-30, AD); await look(-20, { co: NUMBER }); shop.add("/v1/customers", customer(iso(0.02), {}, { id: "cus_1" }));
    for (let i = 0; i < 130; i++) shop.add("/v1/checkout/sessions", session(iso(0.01 + i / 50), { id: i ? `cs_live_${String(i).padStart(20, "0")}` : NUMBER, amount_total: 4900, currency: "usd", payment_intent: `pi_${i}`, customer: i ? null : "cus_1" }));
    vi.setSystemTime(NOW); await connectStripe("s1", KEY, quick); while ((await readStripe("s1", { client: quick })).more); expect(await sql("select account_id from frondsight.events where dedupe_key = $1", [`st:${NUMBER}`])).toEqual([{ account_id: "cus_1" }]);
    expect(await accounts()).toMatchObject([{ id: "cus_1", channel: "Paid search" }]); expect((await owners()).filter(Boolean)).toEqual(["cus_1"]);
    // A year of checkouts leaves no more here than those of the last three days.
    expect((await sql("select count(*)::int as n from frondsight.checkouts"))[0].n).toBe(130); await sql("truncate frondsight.checkouts"); vi.setSystemTime(at(4 * 1440)); await sql("update frondsight.stripe_connections set again_at = now()");
    while ((await readStripe("s1", { client: quick })).more); expect(await kept()).toEqual([]);
  });
  it("leave the visit that a checkout names itself alone", async () => {
    const mine = await look(0, AD); await look(1, { us: "newsletter", um: "email" }, "8.8.8.8"); await look(4, { co: NUMBER }, "8.8.8.8"); await buys(5, { customer: "cus_1", client_reference_id: `fs_visit_${mine}` });
    expect(await accounts()).toMatchObject([{ id: "cus_1", channel: "Paid search" }]); expect(await visits()).toEqual(["cus_1", null]);
  });
  it("use the number when the visit that the checkout names is not here", async () => {
    await look(0, AD); await look(3, { co: NUMBER }); await buys(4, { client_reference_id: `fs_visit_${randomUUID()}` }); expect(await accounts()).toMatchObject([{ channel: "Paid search" }]); expect((await visits())[0]).toMatch(/^buyer_/);
  });
  it("belong to the first who came with it, and not to whoever opens the page after that", async () => {
    await look(0, AD); await look(3, { co: NUMBER }); await look(4, { co: NUMBER, us: "newsletter", um: "email" }, "8.8.8.8"); await buys(5, { customer: "cus_1" }); await look(6, { co: NUMBER }, "7.7.7.7");
    expect(await accounts()).toMatchObject([{ id: "cus_1", channel: "Paid search" }]); expect(await visits()).toEqual(["cus_1", null, null]);
  });
  it("stay apart when it is another payment or another site", async () => {
    const other = await makeSite("s2", { currency: "USD", workspace_id: workspace }); await look(0, { ...AD, co: NUMBER.replace("a1", "b2") }); await buys(2, { customer: "cus_1" }); expect(await accounts()).toMatchObject([{ id: "cus_1", channel: null }]);
    await recordStripe(other, event("checkout.session.completed", session(iso(0), { id: NUMBER.replace("a1", "b2"), amount_total: 4900, currency: "usd", payment_intent: "pi_9", customer: "cus_9" }), at(3))); expect(await sql("select channel from frondsight.accounts where site_id = 's2'")).toEqual([{ channel: null }]);
  });
  it("are forgotten after three days, and with whoever is erased", async () => {
    await look(0, { co: NUMBER }); await buys(1, { customer: "cus_1" }); await look(2, { co: POLAR, uid: "u7", aid: "org_7" }, "8.8.8.8"); await look(2, { co: PADDLE, uid: "u8" }, "7.7.7.7"); expect(await kept()).toHaveLength(3);
    await eraseAccount("s1", "cus_1"); expect(await kept()).toHaveLength(2); await eraseAccount("s1", "org_7"); await eraseUser("s1", "u8"); expect(await kept()).toEqual([]); await written();
    // Whoever was erased does not come back with it.
    await buys(5, { customer: "cus_1" }); expect(await kept()).toEqual([]); expect(await owners()).toEqual([]);
    await look(6, { co: NUMBER }, "6.6.6.6"); await sql("update frondsight.checkouts set at = now() - interval '71 hours'"); await tidy.run(null as never, { signal: AbortSignal.timeout(5000) } as never); expect(await kept()).toHaveLength(1);
    await sql("update frondsight.checkouts set at = now() - interval '73 hours'"); await tidy.run(null as never, { signal: AbortSignal.timeout(5000) } as never); expect(await kept()).toEqual([]);
  });
  /** What was erased by a person stays counted, so the meter begins anew. */
  const written = async () => (await import("./recount.ts")).asItIs(workspace);
});

describe("a payment at Polar and at Paddle", () => {
  it.each([["polar", POLAR], ["paddle", PADDLE]] as const)("%s finds the page with its number, whichever is first", async (provider, number) => {
    await look(0, AD); await look(3, { co: number.toUpperCase().toLowerCase() }); await save(site, provider, told({ payments: [paid({ customer: "c1", checkout: number })] }), {}); expect(await accounts()).toMatchObject([{ id: `${provider}:c1`, channel: "Paid search" }]);
    const second = provider === "polar" ? number.replace(/^1/, "2") : number.replace(/9$/, "8"); await save(site, provider, told({ payments: [paid({ id: "two", customer: "c2", checkout: second })] }), { sure: true });
    await look(4, { us: "newsletter", um: "email" }, "8.8.8.8"); await look(5, { co: second }, "8.8.8.8"); expect(await accounts()).toMatchObject([{ id: `${provider}:c1`, channel: "Paid search" }, { id: `${provider}:c2`, channel: "Email" }]);
  });
  it("counts for a trial and for something that cost nothing, too", async () => {
    const plan: Subscribed = { ...nobody, customer: "c1", id: "sub", at: at(2), status: "trial", products: [{ id: "p", name: "Pro" }], currency: "USD", monthly: 49, interval: "month", quantity: 1, startedAt: at(2), trialEndsAt: at(20_000), canceledAt: null, endsAt: null, endedAt: null, pausedAt: null, why: null, lasting: [], before: null, checkout: POLAR, test: false };
    const person: Person = { ...nobody, customer: "c2", at: at(2), checkout: PADDLE }; await look(0, AD); await look(3, { co: POLAR }); await save(site, "polar", told({ subscriptions: [plan] }), {}); expect(await accounts()).toMatchObject([{ id: "polar:c1", channel: "Paid search" }]);
    await look(1, { us: "newsletter", um: "email" }, "8.8.8.8"); await save(site, "paddle", told({ people: [person] }), {}); await look(4, { co: PADDLE }, "8.8.8.8"); expect(await links()).toMatchObject({ "paddle:c2": "paddle:c2" }); expect(await accounts()).toMatchObject([{ id: "paddle:c2", channel: "Email" }, { id: "polar:c1" }]);
  });
});

describe("whoever pays first and signs up after that", () => {
  const signs = (minutes: number, account = "org_1", more: BrowserHit = {}, ip?: string) => look(minutes, { n: "signup", uid: `u_${account}`, aid: account, ...more }, ip);
  beforeEach(async () => { await sql("update frondsight.sites set signup_event = 'signup'"); site = { ...site, signup_event: "signup" }; });
  const one = { id: "org_1", channel: "Paid search" };

  it.each([["with a number at Stripe", { customer: "cus_1" }], ["as a guest", {}]])("is one account, with the payment and the ad: %s", async (_, more) => {
    await look(0, AD); await buys(2, more); await look(3, { co: NUMBER }); await signs(6); expect(await accounts()).toMatchObject([{ ...one, created_at: at(6) }]); expect(await owners()).toEqual(["org_1"]); expect(await visits()).toEqual(["org_1"]);
    expect(await bySource()).toEqual({ "Paid search": { signups: 1, customers: 1, revenue: 49 } }); if ("customer" in more) { expect(await links()).toEqual({ cus_1: "org_1" }); await buys(9, { ...more, id: NUMBER.replace("a1", "z9"), payment_intent: "pi_2" }); expect(await owners()).toEqual(["org_1", "org_1"]); }
  });
  it("also when the payment names the visit itself, and when the server says who it was", async () => {
    const mine = await look(0, AD); await buys(2, { customer: "cus_1", client_reference_id: `fs_visit_${mine}` }); expect(await accounts()).toMatchObject([{ id: "cus_1" }]);
    await recordIdentify(site, { accountId: "org_1", userId: "u1", accountCreatedAt: at(5).toISOString(), visit: `fs_visit_${mine}` }, at(5)); expect(await accounts()).toMatchObject([one]); expect(await links()).toEqual({ cus_1: "org_1" }); expect(await owners()).toEqual(["org_1"]); expect(await sql("select made_by from frondsight.stripe_customers")).toEqual([{ made_by: null }]);
  });
  it("weeks later, for an id that the visitor agreed to keep, and only then", async () => {
    const vid = "a".repeat(20); await look(0, { ...AD, vid }); await buys(2, { customer: "cus_1" }); await look(3, { co: NUMBER, vid }); await look(5, { co: NUMBER.replace("a1", "c3") }, "8.8.8.8"); await buys(6, { id: NUMBER.replace("a1", "c3"), customer: "cus_2", payment_intent: "pi_2" });
    await signs(20 * 1440, "org_1", { vid }); await signs(20 * 1440, "org_2", {}, "8.8.8.8"); expect((await accounts()).map(row => row.id)).toEqual(["cus_2", "org_1", "org_2"]); expect(await links()).toEqual({ cus_1: "org_1", cus_2: "cus_2" }); expect((await visits()).sort()).toEqual(["cus_2", "org_1", "org_1", "org_2"]);
  });
  it("is put right when a page said it wrong and the provider, the server or the database knows better", async () => {
    await look(0, AD); await buys(2, { customer: "cus_1" }); await look(3, { co: NUMBER }); await signs(5, "wrong"); expect(await links()).toEqual({ cus_1: "wrong" }); expect(await sql("select made_by from frondsight.stripe_customers")).toEqual([{ made_by: HEARSAY }]);
    await storing(site, db => tieCustomer(db, "s1", "cus_1", "org_1")); expect(await links()).toEqual({ cus_1: "org_1" }); expect(await owners()).toEqual(["org_1"]);
  });
  it("is put right by a database of the shop, and by a payment that names somebody else", async () => {
    for (const [who, right] of [["cus_1", "org_1"], ["cus_2", "org_2"]] as const) { const ip = `9.9.9.${who.at(-1)}`, number = NUMBER.replace("a1", who.slice(-1).repeat(2)); await look(0, AD, ip); await look(3, { co: number }, ip); await buys(4, { id: number, customer: who, payment_intent: `pi_${who}` }); await signs(5, `wrong_${right}`, {}, ip); }
    const [source] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Own', 'SOURCE_OWN_URL', '{}') returning id");
    expect(await storing(site, db => linkCustomers(db, "s1", [["cus_1", "org_1"]], source.id, async () => []))).toBe(0); await buys(8, { id: NUMBER.replace("a1", "q7"), customer: "cus_2", payment_intent: "pi_7", metadata: { account_id: "org_2" } });
    expect(await links()).toEqual({ cus_1: "org_1", cus_2: "org_2" }); expect(await owners()).toEqual(["org_1", "org_2", "org_2"]);
  });
  it("stays apart from a real account, and where accounts go by the number of the customer", async () => {
    await look(0, { uid: "u1", aid: "org_1" }); await buys(1, { customer: "cus_1", metadata: { account_id: "org_1" } }); await signs(3, "org_2"); expect((await accounts()).map(row => row.id)).toEqual(["org_1", "org_2"]); expect(await owners()).toEqual(["org_1"]);
    await look(5, {}, "8.8.8.8"); await look(6, { co: NUMBER.replace("a1", "d4") }, "8.8.8.8"); await buys(7, { id: NUMBER.replace("a1", "d4"), customer: "cus_8", payment_intent: "pi_8" }); await buys(7, { id: NUMBER.replace("a1", "e5"), customer: "cus_9", payment_intent: "pi_9" });
    await signs(8, "cus_9", {}, "8.8.8.8"); expect(await links()).toMatchObject({ cus_8: "cus_8", cus_9: "cus_9" });
  });
  it("keeps what it had when the account was there long before", async () => {
    await recordServerEvents(site, [{ event: "opened", accountId: "org_1", timestamp: iso(100) }]); await recordIdentify(site, { accountId: "org_1", accountCreatedAt: iso(100) }); await look(0, AD); await buys(2, { customer: "cus_1" }); await look(3, { co: NUMBER }); await look(5, { uid: "u1", aid: "org_1" });
    expect(await accounts()).toMatchObject([{ id: "org_1", created_at: ago(100), channel: null }]); expect(await owners()).toEqual(["org_1"]);
  });
  it("leaves nothing behind when Stripe is disconnected with all it told", async () => {
    shop.keys.add("rk_test_working1234567890"); await connectStripe("s1", "rk_test_working1234567890", quick); await look(0, AD); await buys(2, { customer: "cus_1" }); await look(3, { co: NUMBER }); await signs(5); expect(await links()).toEqual({ cus_1: "org_1" }); await disconnectStripe("s1"); expect(await links()).toEqual({}); expect(await owners()).toEqual([]); expect(await accounts()).toMatchObject([{ id: "org_1" }]);
  });
  it("holds when both are written down at the same moment, again and again", async () => {
    for (let i = 10; i < 30; i++) {
      const ip = `10.0.0.${i}`, number = NUMBER.replace("a1", String(i)); await look(0, AD, ip);
      await Promise.all([buys(2, { id: number, customer: `cus_${i}`, payment_intent: `pi_${i}` }), look(2, { co: number }, ip), signs(2, `org_${i}`, {}, ip), buys(2, { id: number, customer: `cus_${i}`, payment_intent: `pi_${i}` })]);
      await signs(3, `org_${i}`, {}, ip); expect(await links()).toMatchObject({ [`cus_${i}`]: `org_${i}` });
    }
    expect(new Set(await owners())).toEqual(new Set(Array.from({ length: 20 }, (_, i) => `org_${i + 10}`))); expect(await accounts()).toHaveLength(20); expect(await bySource()).toEqual({ "Paid search": { signups: 20, customers: 20, revenue: 980 } });
  });
  it("a transaction that breaks off leaves everything as it was", async () => {
    await look(0, AD); await buys(2, { customer: "cus_1" }); await look(3, { co: NUMBER }); const { comeForward } = await import("../lib/payments/owner.ts"), before = await accounts();
    await expect(tx(async db => { await comeForward(db, "s1", { accountId: "cus_1", visitorId: "x" }, "org_1"); throw new Error("away"); })).rejects.toThrow("away"); expect(await accounts()).toEqual(before);
  });
});
