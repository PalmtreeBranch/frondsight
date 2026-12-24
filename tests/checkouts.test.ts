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
const owners = async () => (await sql("select account_id from frondsight.events where revenue is not null order by ts, id")).map(row => row.account_id), kept = () => sql("select key, visit, customer_id, user_id from frondsight.checkouts");
const links = async () => Object.fromEntries((await sql("select customer_id, account_id from frondsight.stripe_customers order by 1")).map(row => [row.customer_id, row.account_id]));
const bySource = async (until = 60) => Object.fromEntries((await sourceReport(site, resolveRange({ range: "30d" }, site.timezone, at(until)))).rows.map(row => [row.value, { signups: row.signups, customers: row.customers, revenue: row.revenue }]));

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
  it.each(["payment", "page"])("bring nobody back who was erased, when the %s is first", async first => {
    await recordServerEvents(site, [{ event: "signup", accountId: "org_7", userId: "u7" }, { event: "signup", accountId: "org_8", userId: "u8" }], at(0)); await sql("update frondsight.sites set own_accounts = true"); await eraseAccount("s1", "org_7"); await eraseUser("s1", "u8"); await written();
    // They buy again as another customer. Of the second one only the user was erased, and the account pays.
    for (const [number, more] of [[NUMBER, { customer: "cus_7", metadata: { account_id: "org_7" } }], [NUMBER.replace("a1", "b2"), { customer: "cus_8", payment_intent: "pi_2", metadata: { account_id: "org_8", user_id: "u8" } }]] as const) for (const step of first === "page" ? ["page", "payment"] : ["payment", "page"]) await (step === "page" ? look(3, { co: number }, more.customer === "cus_7" ? "7.7.7.7" : "8.8.8.8") : buys(2, { id: number, ...more }));
    expect((await accounts()).map(({ id }) => id)).toEqual(["org_8"]); expect(await links()).toEqual({ cus_8: "org_8" }); expect(await owners()).toEqual(["org_8"]); expect((await kept()).map(({ customer_id, user_id }) => [customer_id, user_id]).sort()).toEqual(first === "page" ? [["cus_8", null]] : [[null, null], ["cus_8", null]]);
    expect(await sql("select account_id, user_id from frondsight.sessions order by account_id nulls last")).toEqual([{ account_id: "org_8", user_id: null }, { account_id: null, user_id: null }]);
  });
  it("go with the user whom the payment named, as long as nobody came back", async () => {
    await buys(1, { customer: "cus_1", metadata: { account_id: "org_1", user_id: "u1" } }); expect(await kept()).toMatchObject([{ visit: null, customer_id: "cus_1", user_id: "u1" }]); await eraseUser("s1", "u1"); expect(await kept()).toEqual([]); await written();
  });
  /** What was erased by a person stays counted, so the meter begins anew. */
  const written = async () => (await import("./recount.ts")).asItIs(workspace);
});

/** The message of the provider and the page that the buyer comes back to are seconds apart, so nobody knows which is first. */
describe("a payment and its page end the same, whichever is first", () => {
  const SIGNED: [string, BrowserHit][] = [["nobody", {}], ["u1", { uid: "u1" }], ["u1 of org_1", { uid: "u1", aid: "org_1" }]], NAMED = [[null, null], [null, "u1"], [null, "u2"], ["org_1", null], ["org_1", "u1"], ["org_2", null], ["org_2", "u2"]] as const;
  const end = async () => {
    const all = await Promise.all(["select id, channel from frondsight.accounts where site_id = $1 order by 1", "select user_id, account_id from frondsight.sessions where site_id = $1", "select user_id, account_id from frondsight.events where site_id = $1 and revenue is not null", "select customer_id, account_id from frondsight.stripe_customers where site_id = $1"].map(text => sql(text, [site.id])));
    // A guest goes by the visit, and that is another one each time.
    return JSON.parse(JSON.stringify(all).replace(/buyer_[0-9a-f]{12}/g, "a guest"));
  };
  it.each([["stripe", "cus_1", "once"], ["stripe", "cus_1", "for a plan"], ["stripe", null, "once"], ["polar", "c1", "once"], ["paddle", "c1", "once"]] as const)("at %s for the customer %s, %s", async (provider, customer, kind) => {
    let n = 0; const number = { stripe: NUMBER, polar: POLAR, paddle: PADDLE }[provider], plan = kind === "once" ? null : subscription({ id: customer }, [[price(4900)]], iso(0), { currency: "usd" }), bill = plan && invoice(plan, [{ amount: 4900, from: iso(0), to: iso(-30), price: price(4900) }], { paid_at: at(2).toISOString(), billing_reason: "subscription_create" });
    for (const shared of [true, false]) for (const [who, hit] of SIGNED) for (const [account, user] of NAMED) for (const elsewhere of [false, true]) {
      const ends: unknown[] = [];
      for (const first of ["page", "payment"]) {
        site = await makeSite(`${provider}_${n++}`, { currency: "USD", workspace_id: workspace, own_accounts: shared }); await look(0, { ...AD, ...hit });
        // Some name a visit that is not here, such as one that was erased.
        // The money for a plan comes with its bill, which knows neither the account nor the user that the checkout named.
        const visit = elsewhere ? randomUUID() : null, metadata = { ...(account && { account_id: account }), ...(user && { user_id: user }), ...(visit && { frondsight_visit: `fs_visit_${visit}` }) }, back = () => look(3, { ...hit, co: number });
        const pay = async () => { if (provider !== "stripe") return save(site, provider, told({ payments: [paid({ customer, account, user, visit, checkout: number })] }), {}); await buys(2, { customer, metadata, ...(plan && { mode: "subscription", payment_intent: null, subscription: plan.id, invoice: bill.id }) }); if (bill) await recordStripe(site, event("invoice.paid", bill, at(2))); };
        if (first === "page") { await back(); await pay(); } else { await pay(); await back(); } ends.push(await end());
      }
      expect(ends[1], `${shared ? "people share accounts" : "each user is one"}, signed in: ${who}, named: ${account} ${user}${elsewhere ? " and a visit from elsewhere" : ""}`).toEqual(ends[0]);
    }
  }, 120_000);
});

/** Many shops count their companies and their users, so that user 12 is in company 40, and company 12 is somebody else. */
describe("an id that a company and a user can both have", () => {
  const LONG = "7f3c9a12-user", ways: [string, (id: string) => Promise<unknown>][] = [
    ["account_id at Stripe", id => buys(2, { customer: "cus_1", metadata: { account_id: id } })], ["a payment link of Stripe", id => buys(2, { customer: "cus_1", client_reference_id: id })],
    ...([["account_id", { account: "" }], ["user_id", { user: "" }], ["the id beside the customer", { external: "" }], ["the reference of a link", { hints: [""] }]] as const).map(([name, more]): [string, (id: string) => Promise<unknown>] => [`${name} at Polar`, id => save(site, "polar", told({ payments: [paid({ customer: "c1", ...JSON.parse(JSON.stringify(more).replaceAll('""', JSON.stringify(id))) })] }), {})]),
  ];
  // Whose the payment is: when only the user is known here, when the company with that number is known too, and for an id that is no such number.
  const WHOSE: Record<string, [string, string, string]> = {
    "account_id at Stripe": ["12", "12", "40"], "a payment link of Stripe": ["12", "12", "40"], "account_id at Polar": ["12", "12", "40"], "user_id at Polar": ["40", "40", "40"],
    "the id beside the customer at Polar": ["polar:c1", "polar:c1", "40"], "the reference of a link at Polar": ["polar:c1", "12", "40"],
  };
  it.each(ways)("%s", async (name, pay) => {
    await recordServerEvents(site, [{ event: "opened", accountId: "40", userId: "12" }, { event: "opened", accountId: "40", userId: LONG }], at(0)); const before = await accounts(); expect(before.map(({ id }) => id)).toEqual(["40"]);
    const [alone, both, long] = WHOSE[name]; await pay("12"); expect(await owners()).toEqual([alone]);
    for (const [id, whose, company] of [["12", both, true], [LONG, long, false]] as const) {
      site = await makeSite(`${id}_${company}`, { currency: "USD", workspace_id: workspace }); await recordServerEvents(site, [{ event: "opened", accountId: "40", userId: id }, ...(company ? [{ event: "opened", accountId: "12" }] : [])], at(0));
      await pay(id); expect((await sql("select account_id from frondsight.events where site_id = $1 and revenue is not null", [site.id])).map(row => row.account_id)).toEqual([whose]);
    }
  });
  it.each(["account", "user", "external"] as const)("is one customer where nobody shares an account, whatever number they buy under (%s)", async name => {
    for (const customer of ["c1", "c2"]) await save(site, "polar", told({ payments: [paid({ id: `of_${customer}`, customer, [name]: "12" })] }), {});
    expect(await owners()).toEqual(["12", "12"]); expect((await accounts()).map(({ id }) => id)).toEqual(["12"]);
  });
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

describe("whoever pays more than once", () => {
  const second = NUMBER.replace("a1", "z9"), third = NUMBER.replace("a1", "y8"), vid = "a".repeat(20), WEEK = 7 * 1440, mark = (visit: string) => ({ client_reference_id: `fs_visit_${visit}` });
  const whole = async () => ({ accounts: (await accounts()).map(({ id, channel }) => `${id}, ${channel}`), visits: await visits(), owners: await owners(), links: await links() }), said = async () => Object.fromEntries((await sql("select customer_id, made_by from frondsight.stripe_customers")).map(row => [row.customer_id, row.made_by]));
  const again = (minutes: number, more: any = {}) => buys(minutes, { id: second, customer: "cus_2", payment_intent: "pi_2", ...more }), database = async () => (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Own', 'SOURCE_OWN_URL', '{}') returning id"))[0].id as string;
  const knows = (id: string, customer: string, account: string) => storing(site, db => linkCustomers(db, "s1", [[customer, account]], id, async () => [[customer, account]])), one = { accounts: ["org_1, Paid search"], owners: ["org_1", "org_1"] };

  it.each([["as a guest", {}], ["as a new customer", { customer: "cus_1" }]])("is one account from when the shop says who it was: first %s", async (_, first) => {
    const mine = await look(0, AD); await buys(2, { ...first, ...mark(mine) }); await again(6, { ...mark(mine), metadata: { account_id: "org_1" } }); expect(await whole()).toMatchObject({ ...one, visits: ["org_1"] }); expect(await bySource()).toEqual({ "Paid search": { signups: 0, customers: 1, revenue: 98 } });
    // Nobody has said it of the first number itself, so whoever does is believed.
    if ("customer" in first) { expect(await said()).toEqual({ cus_1: HEARSAY, cus_2: null }); await buys(9, { id: third, customer: "cus_1", payment_intent: "pi_3", metadata: { account_id: "org_7" } }); expect(await links()).toEqual({ cus_1: "org_7", cus_2: "org_1" }); }
  });
  it("is one also when only the page that they come back to knows the visit", async () => {
    await look(0, AD); await buys(2); await look(3, { co: NUMBER }); await again(6, { metadata: { account_id: "org_1" } }); await look(7, { co: second }); expect(await whole()).toMatchObject({ ...one, visits: ["org_1"] });
  });
  it("is one at another provider, together or one by one, and stays that when it is read again", async () => {
    const mine = await look(0, AD), first = paid({ id: "one", customer: null, visit: mine }), later = paid({ id: "two", at: at(6), customer: "c2", account: "org_1", visit: mine }), number = paid({ id: "three", at: at(4), customer: "c3", visit: mine });
    vi.setSystemTime(at(8)); await save(site, "polar", told({ payments: [first, number, later] }), { sure: true }); expect(await whole()).toMatchObject({ accounts: one.accounts, owners: ["org_1", "org_1", "org_1"], visits: ["org_1"], links: { "polar:c2": "org_1", "polar:c3": "org_1" } }); expect(await said()).toEqual({ "polar:c2": null, "polar:c3": HEARSAY });
    const before = await whole(); await save(site, "polar", told({ payments: [first, number, later] }), { sure: true, past: true }); expect(await whole()).toEqual(before);
    const other = await look(20, AD, "8.8.8.8"); await save(site, "polar", told({ payments: [{ ...first, id: "four", at: at(22), visit: other }] }), { sure: true }); expect((await accounts()).map(row => row.id)).toEqual([expect.stringMatching(/^buyer_/), "org_1"]);
    await save(site, "polar", told({ payments: [{ ...later, id: "five", at: at(25), visit: other, customer: "c5", account: "org_5" }] }), { sure: true }); expect(await accounts()).toMatchObject([{ id: "org_1" }, { id: "org_5", channel: "Paid search" }]); expect(await owners()).toEqual(["org_1", "org_1", "org_1", "org_5", "org_5"]);
  });
  it("is known weeks later by an id that the visitor agreed to keep", async () => {
    await look(0, { ...AD, vid, uid: "u1", aid: "org_1" }); await again(WEEK + 2, mark(await look(WEEK, { vid }))); expect(await whole()).toMatchObject({ accounts: one.accounts, visits: ["org_1", "org_1"], owners: ["org_1"], links: { cus_2: "org_1" } });
  });
  it.each([["guests", {}, null, "buyer_"], ["customers", { customer: "cus_1" }, "cus_2", "cus_1"]])("so are %s of whom nobody knows more", async (_, first, customer, account) => {
    await buys(2, { ...first, ...mark(await look(0, { ...AD, vid })) }); await again(WEEK + 2, { customer, ...mark(await look(WEEK, { vid })) }); const { accounts: all, owners: whose } = await whole(); expect(all).toEqual([expect.stringMatching(new RegExp(`^${account}.*, Paid search$`))]); expect(new Set(whose).size).toBe(1);
    await buys(2 * WEEK, { id: third, customer, payment_intent: "pi_3", metadata: { account_id: "org_1" }, ...mark(await look(2 * WEEK - 1, { vid })) }); expect(await whole()).toMatchObject({ accounts: one.accounts, owners: ["org_1", "org_1", "org_1"] });
  });
  it("is nobody that we know when the browser belongs to two accounts, or when they did not agree", async () => {
    await look(0, { vid, uid: "u1", aid: "org_1" }); await look(100, { vid, uid: "u2", aid: "org_2" }); await again(WEEK + 2, mark(await look(WEEK, { vid }))); expect(await links()).toEqual({ cus_2: "cus_2" });
    await look(0, { uid: "u1", aid: "org_1" }, "8.8.8.8"); await buys(102, { id: third, customer: "cus_3", payment_intent: "pi_3", ...mark(await look(100, {}, "8.8.8.8")) }); expect(await links()).toMatchObject({ cus_3: "cus_3" });
  });
  it.each([["a guest", {}], ["a new customer", { customer: "cus_1" }]])("is put right with all of it when the shop's own database, or Stripe, says it of the second number: first %s", async (_, first) => {
    const mine = await look(0, AD); await buys(2, { ...first, ...mark(mine) }); await again(6, mark(mine)); expect(await said()).toMatchObject({ cus_2: HEARSAY });
    if ("customer" in first) await buys(9000, { id: third, customer: "cus_2", payment_intent: "pi_3", metadata: { account_id: "org_1" } }); else expect(await knows(await database(), "cus_2", "org_1")).toBe(0);
    expect(await whole()).toMatchObject({ accounts: one.accounts, visits: ["org_1"] }); expect(new Set(await owners())).toEqual(new Set(["org_1"]));
  });
  it.each([["a guest", {}], ["a new customer", { customer: "cus_1" }]])("goes on when they renew and nobody names a visit: first %s", async (_, first) => {
    const mine = await look(0, AD); await buys(2, { ...first, ...mark(mine) }); await again(6, mark(mine)); await again(30 * 1440, { id: third, payment_intent: "pi_3" }); const { accounts: all, owners: whose } = await whole(); expect(all).toHaveLength(1); expect(whose).toHaveLength(3); expect(new Set(whose).size).toBe(1);
    expect(await bySource(30 * 1440 + 60)).toEqual({ "Paid search": { signups: 0, customers: 0, revenue: 49 } });
    // Later on they sign in in another visit, and the payment names that one.
    const later = await look(31 * 1440, { uid: "u1", aid: "org_1" }, "8.8.8.8"); await again(31 * 1440 + 2, { id: NUMBER.replace("a1", "x7"), payment_intent: "pi_4", ...mark(later) }); expect(await whole()).toMatchObject({ accounts: one.accounts, owners: Array(4).fill("org_1"), visits: ["org_1", "org_1"] });
  });
  it("the same at another provider, and for a customer who has paid in the visits of two others", async () => {
    const mine = await look(0, AD), number = paid({ id: "two", at: at(6), customer: "c2", visit: mine }); vi.setSystemTime(at(8)); await save(site, "polar", told({ payments: [paid({ id: "one", customer: null, visit: mine }), number] }), {}); vi.setSystemTime(at(30 * 1440)); await save(site, "polar", told({ payments: [{ ...number, id: "three", at: at(30 * 1440), visit: null }] }), {});
    const [{ id }] = await accounts(); expect(id).toMatch(/^buyer_/); expect(await owners()).toEqual([id, id, id]);
    await buys(31 * 1440, { customer: "cus_9", ...mark(await look(31 * 1440 - 1, {}, "8.8.8.8")) }); const other = await look(31 * 1440 + 1, {}, "8.8.8.8"), before = await links();
    for (const [name, visit] of [["four", other], ["five", mine], ["six", other]]) { vi.setSystemTime(at(32 * 1440)); await save(site, "polar", told({ payments: [{ ...number, id: name, at: at(32 * 1440), visit }] }), {}); expect(await links()).toEqual(before); }
  });
  it("goes to whom the database names, when only a page had said something else. What Stripe says itself stays", async () => {
    await buys(2, { customer: "cus_1", ...mark(await look(0, { ...AD, uid: "u1", aid: "wrong" })) }); expect(await links()).toEqual({ cus_1: "wrong" }); const id = await database(); expect(await knows(id, "cus_1", "org_1")).toBe(0); expect(await links()).toEqual({ cus_1: "org_1" }); expect(await owners()).toEqual(["org_1"]);
    await again(60, mark(await look(50, { uid: "u2", aid: "org_2" }, "8.8.8.8"))); expect(await said()).toMatchObject({ cus_2: HEARSAY }); await buys(70, { id: third, customer: "cus_2", payment_intent: "pi_3", metadata: { account_id: "org_2" } }); expect(await said()).toMatchObject({ cus_2: null }); expect(await knows(id, "cus_2", "org_9")).toBe(1); expect(await links()).toMatchObject({ cus_2: "org_2" });
  });
});

/** Numbers that are the same at every run. */
function dice(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/**
 * Three visits, some of them signed in, and six payments of guests and three customers, some of which name an account or a
 * visit, and a database that knows one of the customers. A provider can tell of them in one message each or all on one page,
 * and does so again at every full reading. Whose everything is has to be the same.
 */
describe("whose a payment is does not depend on how it was told", () => {
  /** What anybody can see. An account that only stands in goes by what it has, because its number depends on the visit. */
  const seen = async (visitOf: Map<string, string>) => {
    const id = [site.id], visits = await sql("select s.account_id, min(e.dedupe_key) as key from frondsight.sessions s join frondsight.events e on e.site_id = s.site_id and e.session_id = s.id where s.site_id = $1 and e.name = '$pageview' group by s.id order by min(e.ts)", id), ties = await sql("select customer_id, account_id, made_by from frondsight.stripe_customers where site_id = $1 order by 1", id);
    const money = await sql("select dedupe_key, account_id from frondsight.events where site_id = $1 and revenue is not null order by 1", id), all = [...ties.map(row => [row.customer_id, row.account_id]), ...visits.map(row => [visitOf.get(row.key.slice(2)), row.account_id]), ...money.map(row => [row.dedupe_key, row.account_id])];
    const call = (account: string | null) => (account && !account.startsWith("org_") ? `<${all.filter(([, whose]) => whose === account).map(([name]) => name).join(" ")}>` : account);
    return { all: all.map(([name, account]) => `${name}: ${call(account)}`), heard: ties.filter(row => row.made_by === HEARSAY).map(row => row.customer_id), accounts: (await sql("select id, channel from frondsight.accounts where site_id = $1", id)).map(row => `${call(row.id)}, ${row.channel}`).sort() };
  };
  it("leaves the number of a guest alone when a customer pays in their visit who is new on the same page", async () => {
    const results: unknown[] = [];
    for (const together of [false, true]) {
      site = await makeSite(`page_${together}`, { currency: "USD", workspace_id: workspace }); const one = await look(0, AD, "9.9.9.1"), two = await look(100, AD, "9.9.9.2"), visitOf = new Map([[one, "one"], [two, "two"]]);
      const payments = [paid({ id: "p0", at: at(300), visit: two }), paid({ id: "p1", at: at(301), customer: "c1", visit: one }), paid({ id: "p2", at: at(302), customer: "c2", visit: one }), paid({ id: "p3", at: at(303), customer: "c2", visit: two })]; vi.setSystemTime(at(400));
      for (const part of together ? [payments] : payments.map(payment => [payment])) await save(site, "polar", told({ payments: part }), {}); results.push(await seen(visitOf));
    }
    expect(results[0]).toMatchObject({ all: ["polar:c1: <polar:c1 polar:c2 one po:p1 po:p2 po:p3>", "polar:c2: <polar:c1 polar:c2 one po:p1 po:p2 po:p3>", "one: <polar:c1 polar:c2 one po:p1 po:p2 po:p3>", "two: <two po:p0>", "po:p0: <two po:p0>", ...["p1", "p2", "p3"].map(id => `po:${id}: <polar:c1 polar:c2 one po:p1 po:p2 po:p3>`)] }); expect(results[1]).toEqual(results[0]);
  });
  it.each(Array.from({ length: 30 }, (_, i) => i + 1))("shop %i", async seed => {
    const results: Awaited<ReturnType<typeof seen>>[] = [];
    for (const together of [false, true]) {
      site = await makeSite(`shop_${together}`, { currency: "USD", workspace_id: workspace }); const next = dice(seed), pick = <T,>(list: T[]): T => list[Math.floor(next() * list.length)], visitOf = new Map<string, string>(), vid = next() < 0.4 ? "a".repeat(20) : undefined;
      for (let n = 0; n < 3; n++) for (const page of next() < 0.3 ? [0, 1] : [0]) visitOf.set(await look(n * 100 + page, { ...(page ? {} : AD), ...(vid ? { vid } : {}), ...(page || next() < 0.75 ? {} : { uid: `u${n}`, aid: pick(["org_1", "org_2"]) }) }, `9.9.9.${n + 1}`), `visit ${n}`);
      const payments = Array.from({ length: 6 }, (_, i) => paid({ id: `p${i}`, at: at(300 + i * 10), customer: pick([null, "c1", "c1", "c2", "c2", "c3"]), visit: pick([null, ...visitOf.keys()]), account: next() < 0.3 ? pick(["org_1", "org_2"]) : null }));
      const [customer, account, when] = [`polar:${pick(["c1", "c2", "c3"])}`, pick(["org_1", "org_3"]), pick(["never", "before", "after"])]; vi.setSystemTime(at(400));
      const database = async () => { const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ($1, 'Own', 'SOURCE_OWN_URL', '{}') returning id", [site.id]); await storing(site, db => linkCustomers(db, site.id, [[customer, account]], id, async () => [[customer, account]])); };
      if (when === "before") await database(); for (const part of together ? [payments] : payments.map(payment => [payment])) await save(site, "polar", told({ payments: part }), {}); if (when === "after") await database(); results.push(await seen(visitOf));
      await save(site, "polar", told({ payments }), { sure: true, past: true }); const { accounts: _, ...again } = await seen(visitOf), { accounts: __, ...before } = results.at(-1)!; expect(again).toEqual(before);
    }
    expect(results[1]).toEqual(results[0]);
  });
});
