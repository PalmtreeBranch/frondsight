import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brokenIn, charge, customer, event, FakeStripe, invoice, price, refund, seconds, session, subscription } from "./fake-stripe.ts";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { recount } from "./recount.ts";
import { POST } from "../app/api/stripe/[site]/route.ts";
import { pool, tx } from "../lib/core/db.ts";
import { withLease } from "../lib/core/lease.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { touchUser } from "../lib/ingest/identity.ts";
import { hide, RIGHTS, stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readDueStripe } from "../lib/stripe/due.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { askStripeSoon, readStripe, readStripeSoon, type TurnOptions } from "../lib/stripe/run.ts";
import { refusal, storing, written } from "../lib/usage/meter.ts";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";

/* The Stripe accounts of customers on a hosted install. What a payment means is told in stripe.test.ts, and all of it goes for both. */

/** What a route leaves for after its answer, which only a test that is done with the answer runs. */
const afterwards: (() => Promise<unknown>)[] = [];
vi.mock("next/server", async original => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => { afterwards.push(work); } }));

const KEY = "rk_live_working1234567890", OTHER = "rk_live_another1234567890", NOW = new Date("2026-12-22T12:00:00Z"), MINUTE = 60_000, DAY = 86_400_000;
const quick = (key: string, until?: number) => stripeClient(key, async () => {}, until);
const read = (options: TurnOptions = {}, site = "s1") => readStripe(site, { client: quick, ...options });
const connect = async (key = KEY, site = "s1") => { await connectStripe(site, key, quick); shop.asked = []; };
const product = (id: string, name: string) => shop.add("/v1/products", { id, object: "product", name, created: seconds("2025-01-01") });
const ago = (ms: number) => new Date(Date.now() - ms);

let shop: FakeStripe, off: () => void, workspace: string, others: Map<string, number>, said: string[];
/** The process forgets what it knew of rooms and standings. By a clock that stands still it would never ask again. */
const forget = () => { (globalThis as any).__frondsightMeter.seen.clear(); (globalThis as any).__frondsightStandings.clear(); };
beforeEach(async () => {
  await written(true); await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); others = new Map(); said = [];
  off = hostedOn(); forget(); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
  for (const way of ["error", "warn", "log", "info"] as const) vi.spyOn(console, way).mockImplementation((...given) => { said.push(given.map(item => (item instanceof Error ? item.stack : String(item))).join(" ")); });
  workspace = await workspaceIn("active", { created_at: new Date("2026-11-12T00:00:00Z"), trial_ends_at: new Date("2026-11-26T00:00:00Z") });
  await makeSite("s1", { workspace_id: workspace });
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); await shop.stop(); off(); delete process.env.STRIPE_API_URL;
  // Whatever a test was about: only reading, only from there, and never a word of a key.
  expect([...shop.ways].every(way => /^GET 127\.0\.0\.1:\d+$/.test(way))).toBe(true);
  expect(said.join("\n")).not.toMatch(/working|another|12345/);
});
afterAll(stop);

/** Another site of the workspace has brought so much on that day already. */
async function fill(day: string, events = 1e9) {
  await written(true); others.set(day, (others.get(day) ?? 0) + events);
  await sql("insert into frondsight.usage as u (workspace_id, day, events) values ($1, $2, $3) on conflict (workspace_id, day) do update set events = u.events + excluded.events", [workspace, day, events]); forget();
}
const makeRoom = async () => { for (const [day, events] of others) await fill(day, -events); };
const refused = async () => (await written(true), Object.fromEntries((await sql("select to_char(day, 'YYYY-MM-DD') as day, refused from frondsight.usage where workspace_id = $1 and refused <> 0 order by day", [workspace])).map(row => [row.day, row.refused])));
/** The one rule about counting: what `usage` says is what is there, in all and on each day. */
async function counted(now = true) {
  if (now) await written(true);
  const [found] = await sql("select coalesce(sum(events), 0) as events, coalesce(sum(browser), 0) as browser, coalesce(sum(bytes), 0) as bytes from frondsight.usage where workspace_id = $1", [workspace]), there = await recount(workspace);
  expect({ ...found, events: found.events - [...others.values()].reduce((sum, events) => sum + events, 0) }).toEqual(there);
  const days = await sql("select to_char(day, 'YYYY-MM-DD') as day, events from frondsight.usage where workspace_id = $1 order by 1", [workspace]);
  expect(days.map(row => [row.day, row.events - (others.get(row.day) ?? 0)]).filter(([, events]) => events)).toEqual((await sql("select to_char(e.ts at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as events from frondsight.events e join frondsight.sites s on s.id = e.site_id where s.workspace_id = $1 group by 1 order by 1", [workspace])).map(row => [row.day, row.events]));
  return there.events;
}
/** Everything that came from Stripe. */
const stored = async () => ({
  events: await sql("select name, ts, revenue, currency, account_id, props, dedupe_key from frondsight.events where site_id = 's1' and source = 'stripe' order by dedupe_key"),
  subscriptions: await sql("select id, account_id, customer_id, plan, status, monthly, started_at, ended_at, props from frondsight.subscriptions where site_id = 's1' order by id"),
  changes: await sql("select subscription_id, at, monthly, plan, how from frondsight.subscription_changes where site_id = 's1' order by subscription_id, at"),
  customers: await sql("select customer_id, account_id from frondsight.stripe_customers where site_id = 's1' order by customer_id"),
});
/** As if nothing had ever been read, and nothing were known of anybody. */
async function startAnew() {
  await disconnectStripe("s1"); await written(true);
  for (const table of ["events", "accounts", "users", "stripe_customers"]) await sql(`delete from frondsight.${table} where site_id = 's1'`);
  await sql("delete from frondsight.usage"); others = new Map(); forget();
}
const link = async () => (await sql("select * from frondsight.stripe_connections where site_id = 's1'"))[0];
/** Turn after turn until there is nothing more to read, and after each of them the count is right. */
async function through(options: TurnOptions = {}) {
  for (let turn = 1; turn < 300; turn++) { const round = await read(options); await counted(); if (!round.more) return { round, turns: turn }; }
  throw new Error("It never ends");
}

/** A shop with something of everything: plans with a year of bills, single sales, payments through a form of its own, and refunds. */
function shopWith({ months = 11, sales = 90 } = {}) {
  product("prod_pro", "Pro"); product("prod_team", "Team");
  const plans = [price(10_000, { product: "prod_pro" }), price(25_000, { product: "prod_team" })]; shop.add("/v1/prices", ...plans);
  const buyers = [customer("2026-01-02", { account_id: "acme" }), customer("2026-01-03", { account_id: "globex" }), customer("2026-01-04")]; shop.add("/v1/customers", ...buyers);
  for (const [index, buyer] of buyers.slice(0, 2).entries()) {
    const sub = shop.add("/v1/subscriptions", subscription(buyer, [[plans[index]]], "2026-01-05"));
    for (let month = 0; month < months; month++) {
      const from = new Date(Date.UTC(2026, month, 5)), to = new Date(Date.UTC(2026, month + 1, 5)), bill = shop.add("/v1/invoices", invoice(sub, [{ amount: plans[index].unit_amount, from: from.toISOString(), to: to.toISOString(), price: plans[index] }], { billing_reason: month ? "subscription_cycle" : "subscription_create" }));
      shop.add("/v1/charges", charge(plans[index].unit_amount, from.toISOString(), { customer: buyer.id, payment_intent: bill.payments.data[0].payment.payment_intent }));
    }
  }
  const sale = shop.add("/v1/charges", charge(49_900, "2026-10-01T10:00:00Z")); shop.add("/v1/checkout/sessions", session("2026-10-01T09:58:00Z", { amount_total: 49_900, client_reference_id: "initech", payment_intent: sale.payment_intent }));
  for (let index = 0; index < sales; index++) shop.add("/v1/charges", charge(1_000 + index, new Date(Date.UTC(2026, 1, 1) + index * 2.4 * DAY).toISOString(), { customer: index % 3 ? buyers[2].id : null }));
  shop.add("/v1/refunds", refund(sale, 9_900, "2026-10-09"), ...shop.lists.get("/v1/charges")!.slice(30, 34).map(paid => refund(paid, 500, "2026-12-10")));
}

describe("connecting on a hosted install", () => {
  it("keeps the key encrypted, and never gives it back", async () => {
    await connectStripe("s1", KEY, quick);
    expect(JSON.stringify(await sql("select row_to_json(c) from frondsight.stripe_connections c"))).not.toMatch(/working|rk_live/);
    const state = await stripeState("s1"); expect(state).toMatchObject({ key: "7890", stage: "customers", waiting: true, stopped: false, left: 0, error: null, counts: {} }); expect(JSON.stringify(state)).not.toMatch(/working|rk_live/);
  });
  it("asks Stripe nothing for a workspace that takes nothing in, and says why. A full month may connect", async () => {
    await sql("update frondsight.workspaces set suspended_at = now()"); forget();
    const why = (await refusal((await siteById("s1"))!, "payments"))!.text; expect(why).toMatch(/suspended/); await expect(connectStripe("s1", KEY, quick)).rejects.toThrow(why);
    await sql("update frondsight.workspaces set suspended_at = null, ended_at = $1", [ago(20 * DAY)]); await sql("update frondsight.billing set status = 'canceled'"); forget();
    await expect(connectStripe("s1", KEY, quick)).rejects.toThrow(/has ended/); await expect(askStripeSoon("s1")).rejects.toThrow(/has ended/);
    expect(shop.asked).toEqual([]);
    await sql("update frondsight.workspaces set ended_at = null"); await sql("update frondsight.billing set status = 'active'"); await fill("2026-12-20");
    await connectStripe("s1", KEY, quick); expect(await stripeState("s1")).toMatchObject({ stopped: true, stage: "customers" });
  });
  it("lets a workspace try only so many keys, and no other one pays for it", async () => {
    const guess = () => connectStripe("s1", "rk_live_unknown1234567890", quick).then(() => "", error => (error as Error).message);
    for (let i = 0; i < 20; i++) expect(await guess()).toBe("Stripe does not know this key. Check that you copied all of it.");
    shop.asked = []; expect(await guess()).toBe("Too many tries. Wait a minute and try again."); expect(shop.asked).toEqual([]);
    // What is no key at all costs no try, and says what is wrong with it.
    await expect(connectStripe("s1", "sk_live_abcdefghijklmnop", quick)).rejects.toThrow(/do anything in your Stripe account/);
    await makeSite("s2"); await connectStripe("s2", OTHER, quick); expect(await stripeState("s2")).toBeDefined();
  });
  it("lets one change it at a time, and whoever comes second waits for nothing", async () => {
    let go = () => {}; const open = new Promise<void>(resolve => { go = resolve; }); shop.before = () => open;
    const first = connectStripe("s1", KEY, quick); await vi.waitFor(() => expect(shop.asked.length).toBeGreaterThan(0));
    const late = await Promise.allSettled([...Array.from({ length: 12 }, () => connectStripe("s1", OTHER, quick)), disconnectStripe("s1")]);
    for (const click of late) expect(click).toMatchObject({ status: "rejected", reason: { message: "This connection to Stripe is being changed right now. Try again in a moment." } });
    expect(pool().waitingCount).toBe(0); go(); await first; expect(await stripeState("s1")).toMatchObject({ key: "7890" });
    shop.before = undefined; await disconnectStripe("s1"); expect(await stripeState("s1")).toBeUndefined();
  });
  it("does not wait for a Stripe that does not answer, and says what to do", async () => {
    shop.before = () => new Promise(resolve => setTimeout(resolve, 20_000).unref());
    const began = performance.now(); await expect(connectStripe("s1", KEY, key => stripeClient(key, undefined, performance.now() + 200))).rejects.toThrow("Stripe took too long to answer. Try again in a moment.");
    expect(performance.now() - began).toBeLessThan(10_000); shop.before = undefined;
    // It asks to wait for longer than anybody would.
    shop.trouble.push(...Array.from({ length: 8 }, () => ({ status: 429, after: 60, message: "Too many requests hit the API too quickly." })));
    await expect(connectStripe("s1", KEY, key => stripeClient(key, undefined, performance.now() + 5_000))).rejects.toThrow("Too many requests hit the API too quickly. Try again in a moment."); expect(performance.now() - began).toBeLessThan(20_000);
    expect(await stripeState("s1")).toBeUndefined();
  });
  it("says nothing of our own network, and names the address that a key has to let in", async () => {
    const address = process.env.STRIPE_API_URL; process.env.STRIPE_API_URL = "http://127.0.0.1:4189";
    await expect(connectStripe("s1", KEY, quick)).rejects.toThrow(/^Stripe could not be reached\. Try again in a moment\.$/); expect(said.join()).toMatch(/could not be reached: .*127\.0\.0\.1:4189/);
    process.env.STRIPE_API_URL = address; off(); off = hostedOn({ OUTGOING_IP: "203.0.113.7" });
    shop.trouble.push(...Array.from({ length: 8 }, () => ({ status: 403, message: "The IP address 203.0.113.7 is not allowed for this API key." })));
    await expect(connectStripe("s1", KEY, quick)).rejects.toThrow("The IP address 203.0.113.7 is not allowed for this API key. This service calls from 203.0.113.7.");
  });
  it("shows nothing of a key, however Stripe repeats it", async () => {
    const talks = [KEY, "rk_live_*****************7890", "rk_live_...7890", "rk_live_\u20267890", `${KEY.slice(0, 20)}`, "whsec_working12345", "sk_test_working12345", `x${KEY}x`];
    expect(hide(talks.join(" "))).not.toMatch(/working|7890|12345/);
    // Not even the part that a cut leaves over, and nothing that could rewrite the screen of whoever reads the log.
    expect(hide(`${"a".repeat(290)} ${KEY}`)).not.toContain("rk_"); expect(hide(`one\u001b[2J\ntwo\u202e ${KEY}`)).toBe("one [2J two  the key");
    for (const status of [400, 402, 403, 404]) {
      shop.trouble.push(...Array.from({ length: 8 }, () => ({ status, message: `No such thing for the key ${KEY} here` })));
      const error = await connectStripe("s1", KEY, quick).then(() => "", error => (error as Error).message); expect(error).toContain("No such thing for the key the key here"); expect(error).not.toContain("working");
    }
  });
});

describe("the past on a hosted install", () => {
  it("counts everything once, wherever it was cut", async () => {
    shopWith(); await connect(); expect((await through()).turns).toBe(1); const whole = await stored(), events = await counted();
    expect(whole.events.length).toBe(events); expect(events).toBeGreaterThan(110); expect(whole.subscriptions.map(row => [row.plan, row.monthly])).toEqual([["Pro", 100], ["Team", 250]]);
    // The same again, one page a turn, and it ends with the same.
    await startAnew();
    await connect(); expect((await through({ forMs: -1 })).turns).toBeGreaterThan(6); expect(await stored()).toEqual(whole); expect(await counted()).toBe(events); expect(await refused()).toEqual({});
    expect((await link())).toMatchObject({ stage: null, error: null, full_at: null }); expect(Object.keys((await link()).counts).sort()).toEqual(["charges", "checkouts", "customers", "disputes", "history", "invoices", "refunds", "subscriptions"]);
  });
  it("ends with the same numbers after the key was taken away and pasted again", async () => {
    shopWith(); await fill("2026-10-02"); await connect(); await through(); const before = [await stored(), await counted(), await refused()];
    expect(Object.keys(before[2]).length).toBeGreaterThan(10);
    await disconnectStripe("s1"); await counted(); expect(await refused()).toEqual({}); expect((await stored()).subscriptions).toEqual([]);
    await connect(); await through({ forMs: -1 }); expect([await stored(), await counted(), await refused()]).toEqual(before);
    // The same with another key for the same account, without taking the first one away.
    await connect(OTHER); await through(); expect([await stored(), await counted(), await refused()]).toEqual(before);
  });
  it("counts a page in the moment in which it is written, so not even a crash comes between the two", async () => {
    shopWith(); await fill("2026-05-01"); await connect(); do { await counted(false); } while ((await read({ forMs: -1 })).more); const left = await refused(); expect(Object.values(left).reduce((sum: number, count) => sum + (count as number), 0)).toBe((await stripeState("s1"))!.left);
    await disconnectStripe("s1"); await counted(false);
  });
  it("moves the count along when a payment turns out to be of another day, or of another account", async () => {
    const paid = shop.add("/v1/charges", charge(5_000, "2026-12-01T00:01:00Z")); shop.add("/v1/checkout/sessions", session("2026-11-30T23:58:00Z", { amount_total: 5_000, payment_intent: paid.payment_intent }));
    await connect(); await through({ forMs: -1 }); expect((await stored()).events.map(row => [row.name, row.ts])).toEqual([["checkout_paid", new Date("2026-12-01T00:01:00Z")]]);
    // Somebody bought straight from a page. Their account is the customer in Stripe, until the customer says whose it is.
    const site = (await siteById("s1", true))!, buyer = customer("2026-12-02"); await recordStripe(site, event("checkout.session.completed", session("2026-12-02", { amount_total: 7_000, customer: buyer.id, client_reference_id: "fs_visit_0b0e0d2c-5f0a-4f51-9d8a-2f3c1f0a9b77", payment_intent: "pi_visit" }), "2026-12-02"));
    await storing(site, db => touchUser(db, "s1", { id: "u1", accountId: buyer.id, first: site.created_at, trusted: true })); await counted(); expect(await sql("select id from frondsight.accounts")).toEqual([{ id: buyer.id }]);
    await recordStripe(site, event("customer.updated", { ...buyer, metadata: { account_id: "a-much-longer-name-of-an-account" } }, "2026-12-03")); await counted(); expect(await sql("select a.id, u.id as user from frondsight.accounts a join frondsight.users u on u.account_id = a.id")).toEqual([{ id: "a-much-longer-name-of-an-account", user: "u1" }]);
  });
  it("lets nobody count a payment that a full month has no room for, not even in the middle of a page", async () => {
    for (let day = 1; day <= 20; day++) shop.add("/v1/charges", charge(1_000 + day, `2026-12-${String(day).padStart(2, "0")}`)); await connect();
    shop.before = async path => { if (path === "/v1/charges") await fill("2026-12-20"); };
    expect(await read()).toMatchObject({ stopped: true }); expect((await stored()).events).toEqual([]); expect(await refused()).toEqual({}); expect(await link()).toMatchObject({ stage: "charges", after_id: null }); shop.before = undefined;
    await makeRoom(); await through(); expect(await counted()).toBe(20);
  });
  it("keeps all parts of an invoice that is there, and only the ones that find room of a new one", async () => {
    const part = (amount: number, at: string, payment: string) => ({ id: `inpay_${payment}`, object: "invoice_payment", amount_paid: amount, status: "paid", payment: { type: "payment_intent", payment_intent: payment }, status_transitions: { paid_at: seconds(at) } });
    const bill = (id: string) => shop.add("/v1/invoices", invoice(null, [{ amount: 9_000, from: "2026-03-01", to: "2026-04-01", price: price(9_000), fee: true }], { id, payments: { object: "list", has_more: false, data: [part(4_000, "2026-03-01", `${id}_a`), part(5_000, "2026-12-03", `${id}_b`)] } }));
    const known = bill("in_known"); await connect(); await through(); expect((await stored()).events.map(row => row.revenue).sort()).toEqual([40, 50]); await fill("2026-03-10");
    known.payments.data.push(part(1_000, "2026-03-05", "in_known_c")); known.amount_paid = 10_000; const fresh = bill("in_fresh"); vi.setSystemTime(NOW.getTime() + 30 * MINUTE); forget();
    shop.add("/v1/events", event("invoice.paid", known, ago(MINUTE)), event("invoice.paid", fresh, ago(MINUTE))); await through(); await counted();
    expect((await stored()).events.map(row => [row.dedupe_key.replace(/\/.*/, ""), row.revenue])).toEqual([["st:in_fresh", 50], ["st:in_known", 40], ["st:in_known", 50], ["st:in_known", 10]]);
  });
  it("counts what a sandbox brings, and takes all of it back when the real key comes", async () => {
    const TEST = "rk_test_working1234567890"; shop.keys.add(TEST); shopWith(); await connectStripe("s1", TEST, quick); await through(); expect(await counted()).toBeGreaterThan(100); expect(await stripeState("s1")).toMatchObject({ test: true });
    await connect(); expect(await counted()).toBe(0); expect((await stored()).customers).toEqual([]); await through(); expect(await counted()).toBeGreaterThan(100);
    await expect(connectStripe("s1", TEST, quick)).rejects.toThrow(/sandbox, and this site already has real payments/); await disconnectStripe("s1"); await expect(connectStripe("s1", TEST, quick)).rejects.toThrow(/sandbox/); await counted();
  });
  it("counts the room that customers take who never pay, or an account full of them would cost nothing", async () => {
    shop.add("/v1/customers", ...Array.from({ length: 120 }, (_, index) => customer("2026-01-02", { account_id: `acc_${index}` }))); const bytes = async () => (await counted(), Number((await sql("select coalesce(sum(bytes), 0) as bytes from frondsight.usage"))[0].bytes));
    await connect(); await through(); const once = await bytes(); expect(once).toBeGreaterThan(120 * 100); await disconnectStripe("s1"); await connect(); await through(); expect(await bytes()).toBe(once);
    const [one] = shop.lists.get("/v1/customers")!; await recordStripe((await siteById("s1", true))!, event("customer.updated", { ...one, metadata: { account_id: "a-much-longer-name-of-an-account" } }, "2026-12-03")); expect(await bytes()).toBeGreaterThan(once);
    // Stripe tells of a new customer several times at the same moment, and each of these is the first to write it down.
    const site = (await siteById("s1", true))!, fresh = customer("2026-12-04", { account_id: "acc_new" }); await Promise.all(Array.from({ length: 6 }, () => recordStripe(site, event("customer.updated", fresh, "2026-12-04")))); await bytes();
  });
  it("puts what a webhook said about refunds right, and counts each of them once", async () => {
    const site = (await siteById("s1", true))!, paid = shop.add("/v1/charges", charge(9_000, "2026-12-01")), told = (id: string, total: number, before: number) => recordStripe(site, { ...event("charge.refunded", { ...paid, amount_refunded: total }, "2026-12-05", { amount_refunded: before }), id });
    await told("evt_back1", 1_000, 0); await told("evt_back2", 3_000, 1_000); await told("evt_back2", 3_000, 1_000); expect(await counted()).toBe(2);
    const [one, two] = [refund(paid, 1_000, "2026-12-04"), refund(paid, 2_000, "2026-12-05")]; shop.add("/v1/refunds", one, two); await connect(); await through(); expect((await stored()).events.map(row => row.revenue).sort()).toEqual([-10, -20, 90]);
    two.status = "failed"; vi.setSystemTime(NOW.getTime() + 30 * MINUTE); forget(); shop.add("/v1/events", event("refund.failed", two, ago(MINUTE))); await through(); expect((await stored()).events.map(row => row.revenue).sort()).toEqual([-10, 90]); await counted();
  });
  it("cannot read a key that was written with another secret, and says what helps", async () => {
    await connect(); await sql("update frondsight.stripe_connections set key_enc = 'v1:broken'"); expect(await read()).toEqual({ error: "The stored key cannot be read any more. Paste it again." }); expect(shop.asked).toEqual([]); await connect(); expect((await through()).round).toEqual({ more: false });
  });
  it("writes a page down with its place or not at all", async () => {
    shopWith(); await connect(); while ((await link()).stage !== "charges") await read({ forMs: -1 });
    await sql("create function frondsight.broken() returns trigger language plpgsql as $$ begin if new.revenue = 10.05 then raise 'broken'; end if; return new; end $$"); await sql("create trigger broken before insert on frondsight.events for each row execute function frondsight.broken()");
    try {
      const before = await counted(), place = (await link()).after_id, round = await read(); await counted();
      expect(round).toEqual({ error: "Something went wrong here while reading from Stripe, and not with your key. If it stays like this, write to support@example.com." }); expect(said.join()).toContain("broken");
      const now = await link(); expect(now.after_id === place ? 0 : now.counts.charges).toBe((await counted()) - before ? 100 : 0);
    } finally { await sql("drop trigger broken on frondsight.events"); await sql("drop function frondsight.broken"); }
    await through(); const all = (await stored()).events.filter(row => row.revenue > 0); expect(new Set(all.map(row => row.props.payment)).size).toBe(new Set(shop.lists.get("/v1/charges")!.map(item => item.payment_intent)).size);
  });
  it("keeps what is ready when the time is over in the middle of a page, and what it has learned", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), sub = shop.add("/v1/subscriptions", subscription(buyer, [[shop.add("/v1/prices", price(10_000))]], "2026-01-05"));
    // Each bill has a price of its own, and the last one has thirty, which is more than one turn has time to ask for.
    const line = (amount: number, from: string) => ({ amount, from, to: "2026-12-05", price: shop.add("/v1/prices", price(amount)) });
    for (let index = 0; index < 20; index++) shop.add("/v1/invoices", invoice(sub, [line(1_000 + index, `2026-0${1 + index % 9}-05`)]));
    shop.add("/v1/invoices", invoice(sub, Array.from({ length: 30 }, (_, index) => line(100 + index, "2026-01-06")), { paid_at: "2026-01-06" }));
    await connect(); while ((await link()).stage !== "subscriptions") await read({ forMs: -1 });
    shop.before = path => (path.startsWith("/v1/prices/") ? new Promise(resolve => setTimeout(resolve, 25)) : undefined); shop.asked = [];
    let turns = 0; while (["subscriptions", "invoices"].includes((await link()).stage)) { expect((await read({ client: key => stripeClient(key, undefined, performance.now() + 250), forMs: 200 })).error).toBeUndefined(); await counted(); expect(++turns).toBeLessThan(200); }
    expect(turns).toBeGreaterThan(3); const asked = shop.asked.filter(path => path.startsWith("/v1/prices/")).map(path => path.split("?")[0]); expect(new Set(asked).size).toBe(50); expect(asked.length).toBeLessThan(50 + turns * 2);
    expect(await sql("select count(*) as n from frondsight.events where name = 'invoice_paid'")).toEqual([{ n: 21 }]);
  });
  it("keeps the first half of a page when Stripe fails in the second", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), sub = shop.add("/v1/subscriptions", subscription(buyer, [[shop.add("/v1/prices", price(10_000))]], "2026-01-05"));
    for (let month = 1; month < 7; month++) shop.add("/v1/invoices", invoice(sub, [{ amount: 1_000 + month, from: `2026-0${month}-05`, to: `2026-0${month + 1}-05`, price: shop.add("/v1/prices", price(1_000 + month)) }]));
    await connect(); while ((await link()).stage !== "subscriptions") await read({ forMs: -1 });
    let prices = 0; shop.before = path => { if (path.startsWith("/v1/prices/") && ++prices > 3) shop.trouble.push(500); }; expect(await read()).toEqual({ error: "Try again later" });
    expect((await link()).counts).toMatchObject({ invoices: 3, failed: 1 }); expect((await stored()).events.filter(row => row.revenue).map(row => row.revenue).sort()).toEqual([10.04, 10.05, 10.06]); await counted();
    // Nothing is asked for a second time.
    shop.before = undefined; shop.trouble.length = 0; shop.asked = []; expect((await through()).round).toEqual({ more: false }); expect(shop.asked.filter(path => path.startsWith("/v1/prices/"))).toHaveLength(3); expect((await stored()).events.filter(row => row.revenue)).toHaveLength(6);
  });
  it("starts a list again whose last entry is gone, and counts nothing twice", async () => {
    shopWith(); await fill("2026-10-02"); await connect(); while ((await link()).counts.charges !== 100) await read({ forMs: -1 });
    const list = shop.lists.get("/v1/charges")!, last = (await link()).after_id; list.splice(list.findIndex(item => item.id === last), 1);
    await through({ forMs: -1 }); const again = [await counted(), await refused()], sum = Object.values(again[1]).reduce((all: number, n) => all + (n as number), 0);
    expect((await link()).counts.charges).toBe(list.length); expect(sum).toBe((await stripeState("s1"))!.left);
    // A list that breaks off again and again does not go on for ever.
    await disconnectStripe("s1"); await connect(); while ((await link()).counts.charges !== 100) await read({ forMs: -1 });
    shop.before = path => { if (path === "/v1/charges" && shop.asked.at(-1)!.includes("starting_after")) shop.trouble.push({ status: 400, code: "resource_missing", message: "No such charge" }); };
    expect(await read()).toEqual({ error: "No such charge" }); await counted();
  });
});

describe("a workspace without room", () => {
  it("stops before a page, keeps its place, and goes on when there is room", async () => {
    shopWith(); await connect(); while ((await link()).counts.charges !== 100) await read({ forMs: -1 });
    const { after_id, counts, ok_at } = await link(), events = await counted(); await fill("2026-12-20"); shop.asked = [];
    const why = (await refusal((await siteById("s1"))!, "payments"))!.text; expect(await read()).toEqual({ error: why, stopped: true }); expect(await read({ forMs: -1 })).toEqual({ error: why, stopped: true });
    expect(shop.asked).toEqual([]); expect(await link()).toMatchObject({ after_id, counts, ok_at, stage: "charges", error: why }); expect(await counted()).toBe(events); expect(await stripeState("s1")).toMatchObject({ stopped: true, error: why, left: 0 });
    await makeRoom(); expect(await stripeState("s1")).toMatchObject({ stopped: false, error: null }); expect((await through()).round).toEqual({ more: false }); expect(await refused()).toEqual({}); expect(await stripeState("s1")).toMatchObject({ error: null, stage: null, stopped: false });
  });
  it("stops in the middle of a turn, also when it was suspended or its plan ended", async () => {
    shopWith(); await connect(); let pages = 0;
    shop.before = async path => { if (path === "/v1/charges" && ++pages === 1) { await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Test'"); forget(); } };
    expect(await read()).toMatchObject({ stopped: true, error: expect.stringMatching(/suspended/) }); expect(pages).toBe(1); await counted();
    await sql("update frondsight.workspaces set suspended_at = null, ended_at = $1", [ago(20 * DAY)]); await sql("update frondsight.billing set status = 'canceled'"); forget(); shop.asked = [];
    expect(await read()).toMatchObject({ stopped: true, error: expect.stringMatching(/has ended/) }); expect(shop.asked).toEqual([]);
    await sql("update frondsight.workspaces set ended_at = null"); await sql("update frondsight.billing set status = 'active'"); forget(); expect((await through()).round).toEqual({ more: false });
  });
  it("leaves out payments of a time that has no room, counts them by day, and never a subscription", async () => {
    shopWith(); await connect(); await through(); const whole = await stored(), all = await counted();
    await startAnew();
    // The workspace was made on the 12th of November. Everything before that shares one room, and November has its own.
    await fill("2026-05-01"); await connect(); await through({ forMs: -1 }); const rest = await stored(), lost = whole.events.filter(row => row.ts < new Date("2026-11-12") && row.revenue !== null);
    expect(rest.subscriptions).toEqual(whole.subscriptions); expect(rest.changes).toEqual(whole.changes); expect(rest.customers).toEqual(whole.customers);
    expect(rest.events).toEqual(whole.events.filter(row => !lost.includes(row))); expect(await counted()).toBe(all - lost.length);
    const days: Record<string, number> = {}; for (const row of lost) { const day = row.ts.toISOString().slice(0, 10); days[day] = (days[day] ?? 0) + 1; }
    expect(await refused()).toEqual(days); expect(await stripeState("s1")).toMatchObject({ left: lost.length, error: null, stopped: false, stage: null }); expect((await link()).full_at).toBe(12_000_000);
    // Asking what is new does not count them again.
    await through(); await through(); expect(await refused()).toEqual(days);
  });
  it("starts over once when there is more room than there was", async () => {
    shopWith(); await fill("2026-05-01"); await connect(); await through(); const left = (await stripeState("s1"))!.left; expect(left).toBeGreaterThan(100);
    await makeRoom(); shop.asked = []; await through(); expect(shop.asked.length).toBe(1); expect((await stripeState("s1"))!.left).toBe(left);
    // Room alone is not enough, because it would have to look again every time. A larger plan is.
    await sql("update frondsight.billing set events = 2000000, plan = 'scale'"); forget(); shop.asked = []; const { turns } = await through({ forMs: -1 }); expect(turns).toBeGreaterThan(6);
    expect(await refused()).toEqual({}); expect(await stripeState("s1")).toMatchObject({ left: 0, stage: null }); expect((await link()).full_at).toBeNull(); const whole = await stored();
    shop.asked = []; await through(); expect(shop.asked.length).toBe(1);
    await startAnew(); await connect(); await through(); expect(await stored()).toEqual(whole);
  });
  it("still puts right what is there already", async () => {
    const paid = shop.add("/v1/charges", charge(5_000, "2026-03-01")), other = shop.add("/v1/charges", charge(3_000, "2026-03-02")); shop.add("/v1/refunds", refund(other, 1_000, "2026-03-03")); await connect(); await through(); await fill("2026-03-02");
    // Now the invoice for it turns up, and it takes the place of the payment. Another payment of that time finds no room.
    shop.add("/v1/invoices", invoice(null, [{ amount: 5_000, from: "2026-03-01", to: "2026-04-01", price: price(5_000), fee: true }], { payment: paid.payment_intent, billing_reason: "manual" })); shop.add("/v1/charges", charge(7_000, "2026-03-02"));
    await disconnectStripe("s1"); await connect(); await through(); expect((await stored()).events.map(row => [row.name, row.revenue]).sort()).toEqual([["invoice_paid", 50], ["payment_received", 30], ["refund", -10]]); expect(await refused()).toEqual({ "2026-03-02": 1 });
  });
  it("goes on in the next month after a full one, and then leaves out what is still missing of the old one", async () => {
    shop.add("/v1/charges", charge(1_000, "2026-12-03"), charge(2_000, "2026-12-04"), charge(3_000, "2026-11-20")); await connect(); await fill("2026-12-01");
    expect(await read()).toMatchObject({ stopped: true }); expect((await stored()).events).toEqual([]);
    vi.setSystemTime(new Date("2027-01-01T00:00:10Z")); forget(); expect((await through()).round).toEqual({ more: false });
    expect((await stored()).events.map(row => row.revenue)).toEqual([30]); expect(await refused()).toEqual({ "2026-12-03": 1, "2026-12-04": 1 });
  });
  it("stops when the site is closed, and reads on when it is opened again", async () => {
    shopWith(); await connect(); let pages = 0; shop.before = async path => { if (path === "/v1/charges" && ++pages === 2) await closeSite("s1"); };
    expect(await read()).toEqual({ skipped: true }); expect(await read()).toEqual({ skipped: true }); await counted(); const place = (await link()).counts.charges; expect(place).toBe(100);
    await reopenSite("s1"); expect((await through()).round).toEqual({ more: false });
  });
});

describe("what is new on a hosted install", () => {
  /** Everything from before today is here, and this is what happens from now on. */
  const settled = async () => { await connect(); await through(); shop.asked = []; };
  const paid = (amount: number, at: Date, more: any = {}) => { const one = shop.add("/v1/charges", charge(amount, at.toISOString(), more)); shop.add("/v1/events", event("charge.succeeded", one, at)); return one; };
  const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); forget(); };

  it("counts a payment, a refund and each thing that is told of a subscription once", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), plan = shop.add("/v1/prices", price(10_000)); await settled(); const before = await counted(); later(30 * MINUTE);
    const sub = shop.add("/v1/subscriptions", subscription(buyer, [[plan]], ago(3 * MINUTE).toISOString())), one = paid(5_000, ago(2 * MINUTE), { customer: buyer.id }); shop.add("/v1/events", event("customer.subscription.created", sub, ago(3 * MINUTE)));
    const back = shop.add("/v1/refunds", refund(one, 1_000, ago(MINUTE).toISOString())); shop.add("/v1/events", event("charge.refunded", { ...one, amount_refunded: 1_000 }, ago(MINUTE)), event("refund.created", back, ago(MINUTE)), event("refund.updated", back, ago(MINUTE)));
    await through(); expect((await stored()).events.map(row => row.name).sort()).toEqual(["payment_received", "refund", "subscription_started"]); expect(await counted()).toBe(before + 3); shop.asked = []; await through(); expect(shop.asked).toHaveLength(1); expect(await counted()).toBe(before + 3);
  });
  it("reads a busy day in shorter stretches, a handful at a time, and goes on where it was cut", async () => {
    // More in the first six hours than it takes at once, so that the oldest would be missing, and a few in the evening.
    await settled(); const start = Date.now(), many = 720; later(DAY); for (let index = 0; index < many; index++) paid(1_000 + index, new Date(start + index * (index < 660 ? 32_000 : 60_000)));
    await sql("update frondsight.stripe_connections set asked_at = now()"); let turns = 0;
    // Every turn has time for one handful only.
    for (; turns < 200; turns++) { const round = await read({ forMs: -1 }), now = await link(); expect(round.error).toBeUndefined(); if (turns % 10 === 0) await counted(); if (!round.more) break; expect(now).toMatchObject({ stage: null, error: null, counts: { more: true } }); expect(now.heard.length).toBeLessThan(600); }
    expect(turns).toBeGreaterThan(24); expect(await counted()).toBe(many); expect((await sql("select count(distinct props ->> 'payment') as n, sum(revenue) as sum from frondsight.events"))[0]).toEqual({ n: many, sum: (many * 1_000 + (many * (many - 1)) / 2) / 100 });
    expect((await link()).counts).not.toHaveProperty("more"); shop.asked = []; await through(); expect(shop.asked).toHaveLength(1);
  }, 120_000);
  it("reads a minute with more events than it likes as a whole", async () => {
    await settled(); const start = Date.now() + 5 * MINUTE; later(20 * MINUTE); for (let index = 0; index < 510; index++) paid(1_000, new Date(start + (index % 50) * 1_000));
    expect((await through()).round).toEqual({ more: false }); expect(await counted()).toBe(510);
  }, 120_000);
  it("gets through an hour in which everybody pays, because it asks for nothing again that is complete", async () => {
    await settled(); const start = Date.now() + 20 * MINUTE; later(3 * 60 * MINUTE); for (let index = 0; index < 600; index++) paid(1_000, new Date(start + index * 300)); shop.asked = [];
    // Two hundred in a minute. With the ten minutes before each stretch, and with a stretch that has to be found each time, it would be ten pages in a turn.
    let turns = 1; while ((await read({ forMs: -1 })).more) turns++;
    expect(await counted()).toBe(600); expect(turns).toBeGreaterThanOrEqual(600 / 25); expect(shop.asked.length / turns).toBeLessThan(6);
  }, 120_000);
  it("hears of a rush in the last minutes the next time, and then once of all of it, also of what turns up late", async () => {
    await settled(); later(30 * MINUTE); for (let index = 0; index < 520; index++) paid(1_000, ago((index % 480) * 1_000)); shop.asked = [];
    for (let time = 0; time < 2; time++) { expect((await through()).round).toEqual({ more: false }); expect(await counted()).toBe(0); expect(await stripeState("s1")).toMatchObject({ error: null, ok_at: expect.any(Date) }); }
    expect(shop.asked.length).toBeLessThan(40); paid(2_000, ago(9 * MINUTE)); later(30 * MINUTE); await through(); expect(await counted()).toBe(521); shop.asked = []; await through(); expect(await counted()).toBe(521); expect(shop.asked).toHaveLength(1);
  }, 120_000);
  it("tells nothing twice when a stretch gets shorter that it has begun with", async () => {
    vi.setSystemTime(new Date("2026-12-31T23:00:00Z")); forget(); await settled(); await fill("2026-12-20");
    for (let index = 0; index < 450; index++) paid(1_000, new Date(Date.UTC(2026, 11, 31, 23, 5, index * 6))); const at = "2026-12-31T23:58:00Z", bill = shop.add("/v1/invoices", invoice(null, [{ amount: 7_000, from: at, to: at, price: price(7_000), fee: true }], { payments: { data: [] } })); shop.add("/v1/events", event("invoice.paid", bill, at));
    // The invoice comes first, although it is the last thing that happened, and no payment of it is told of. Then January brings more than it takes at once.
    vi.setSystemTime(new Date("2027-01-01T00:20:00Z")); forget(); expect(await read({ forMs: -1 })).toEqual({ more: true }); expect(await refused()).toEqual({ "2026-12-31": 25 });
    for (let index = 0; index < 100; index++) paid(1_000, new Date(Date.UTC(2027, 0, 1, 0, 21, index * 5))); vi.setSystemTime(new Date("2027-01-01T00:30:00Z")); forget(); await through();
    expect(await refused()).toEqual({ "2026-12-31": 451 }); expect(await counted()).toBe(100);
  }, 120_000);
  it("reads all plans of a customer again whose discount has changed", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), plan = shop.add("/v1/prices", price(10_000)); for (let index = 0; index < 3; index++) shop.add("/v1/subscriptions", subscription(buyer, [[plan]], "2026-06-01")); await settled(); later(30 * MINUTE);
    buyer.discount = { id: "di_1", object: "discount", end: null, source: { type: "coupon", coupon: "half" } }; shop.coupons.set("half", { id: "half", object: "coupon", duration: "forever", percent_off: 50, amount_off: null, currency: null });
    shop.add("/v1/events", event("customer.updated", buyer, ago(MINUTE), { discount: null })); await through(); expect((await stored()).subscriptions.map(row => row.monthly)).toEqual([50, 50, 50]);
  });
  it("leaves out what belongs to a full month that is over, once, also when more is told of it", async () => {
    await settled(); vi.setSystemTime(new Date("2026-12-31T23:50:00Z")); forget(); await through(); await fill("2026-12-20");
    const last = paid(5_000, new Date("2026-12-31T23:58:00Z")); vi.setSystemTime(new Date("2027-01-01T00:20:00Z")); forget(); paid(6_000, new Date("2027-01-01T00:01:00Z"));
    await through(); expect((await stored()).events.map(row => row.revenue)).toEqual([60]); expect(await refused()).toEqual({ "2026-12-31": 1 });
    // The refund was made in January, so it is there although its payment is not.
    const back = shop.add("/v1/refunds", refund(last, 1_000, "2027-01-01T00:30:00Z")); shop.add("/v1/events", event("charge.refunded", last, "2027-01-01T00:30:00Z"), event("refund.created", back, "2027-01-01T00:30:00Z")); vi.setSystemTime(new Date("2027-01-01T00:40:00Z")); forget(); await through();
    shop.add("/v1/events", event("refund.updated", back, "2027-01-01T00:50:00Z")); vi.setSystemTime(new Date("2027-01-01T01:00:00Z")); forget(); await through();
    expect((await stored()).events.map(row => row.revenue).sort()).toEqual([-10, 60]); expect(await refused()).toEqual({ "2026-12-31": 1 }); expect((await stripeState("s1"))!.left).toBe(1);
  });
  it("says once that something was left out, although the past and the news both tell of it, and the news more than once", async () => {
    const paid = shop.add("/v1/charges", charge(9_000, "2026-12-10")); vi.setSystemTime(new Date("2026-12-31T23:50:00Z")); forget(); await connect(); await fill("2026-12-20");
    // Both were made after the key was connected, in a month that was full and over by the time they were read.
    const late = shop.add("/v1/charges", charge(5_000, "2026-12-31T23:58:00Z")), back = shop.add("/v1/refunds", refund(paid, 1_000, "2026-12-31T23:59:00Z")); shop.add("/v1/events", event("charge.succeeded", late, "2026-12-31T23:58:00Z"), event("refund.created", back, "2026-12-31T23:59:00Z"));
    vi.setSystemTime(new Date("2027-01-01T00:10:00Z")); forget(); await through({ forMs: -1 }); expect(await refused()).toEqual({ "2026-12-10": 1, "2026-12-31": 2 });
    shop.add("/v1/events", event("refund.updated", back, "2027-01-01T00:20:00Z"), event("charge.refunded", paid, "2027-01-01T00:20:00Z")); vi.setSystemTime(new Date("2027-01-01T00:40:00Z")); forget(); await through();
    expect(await refused()).toEqual({ "2026-12-10": 1, "2026-12-31": 2 }); expect((await stripeState("s1"))!.left).toBe(3); expect((await stored()).events).toEqual([]);
  });
  it("reads everything again after a stop that was longer than the memory of Stripe, also in the middle of the past", async () => {
    shopWith({ sales: 210 }); await connect(); while ((await link()).counts.charges !== 100) await read({ forMs: -1 }); await fill("2026-12-20"); expect(await read()).toMatchObject({ stopped: true });
    // Five weeks later nobody can say any more what happened in between, and so all lists are read a second time, from a while back. This one begins again before that, because its place is gone.
    vi.setSystemTime(NOW.getTime() + 35 * DAY); forget(); const list = shop.lists.get("/v1/charges")!, last = (await link()).after_id; list.splice(list.findIndex(item => item.id === last), 1); shop.add("/v1/charges", charge(77_700, ago(33 * DAY).toISOString()), charge(88_800, ago(32 * DAY).toISOString()));
    await makeRoom(); shop.asked = []; await through(); expect(await sql("select count(*) as n from frondsight.events where revenue in (777, 888)")).toEqual([{ n: 2 }]); expect((await link()).stage).toBeNull(); expect((await link()).heard_at.getTime()).toBeGreaterThan(Date.now() - 2 * DAY);
    const asked = shop.asked.filter(path => path.startsWith("/v1/charges?")); expect(asked[0]).toContain(`starting_after=${last}`); expect(asked[1]).not.toContain("created"); expect(asked.at(-1)).toContain(`created[gte]=${seconds(new Date(NOW.getTime() - 120 * DAY))}`);
  });
  it("finds all of what was left out again after such a stop, however old it is", async () => {
    shopWith(); await fill("2026-05-01"); await connect(); await through(); const before = [await refused(), (await stripeState("s1"))!.left, await stored()]; expect(before[1]).toBeGreaterThan(50);
    vi.setSystemTime(NOW.getTime() + 35 * DAY); forget(); shop.asked = []; await through(); expect(shop.asked.some(path => path.startsWith("/v1/charges?"))).toBe(true); expect([await refused(), (await stripeState("s1"))!.left, await stored()]).toEqual(before);
  });
});

describe("a webhook on a hosted install", () => {
  const site = async () => (await siteById("s1", true))!;
  const sale = (amount: number, at: string, id = "in_hook1") => event("invoice.paid", { id, object: "invoice", amount_paid: amount, currency: "sek", customer: "cus_hook1", created: seconds(at), metadata: { account_id: "acme" }, status_transitions: { paid_at: seconds(at) } }, at);

  it("counts what it stores, and what Stripe sends twice only once", async () => {
    const paid = sale(5_000, "2026-12-20"); expect(await recordStripe(await site(), paid)).toBe("recorded"); expect(await counted()).toBe(1); expect(await recordStripe(await site(), paid)).toBe("recorded"); expect(await counted()).toBe(1);
    const back = event("charge.refunded", { id: "ch_hook1", object: "charge", amount_refunded: 1_500, currency: "sek", customer: "cus_hook1", payment_intent: "pi_hook1" }, "2026-12-21"); await recordStripe(await site(), back); await recordStripe(await site(), back); expect(await counted()).toBe(2); expect(await refused()).toEqual({});
  });
  it("stores nothing for a workspace that has stopped, says so in what is refused, and never in what is only told", async () => {
    await sql("update frondsight.workspaces set ended_at = $1", [ago(20 * DAY)]); await sql("update frondsight.billing set status = 'canceled'"); forget();
    expect(await recordStripe(await site(), sale(5_000, "2026-12-20"))).toBe("refused"); expect(await recordStripe(await site(), event("customer.updated", { id: "cus_hook1", metadata: { account_id: "acme" } }, "2026-12-20"))).toBe("refused");
    expect(await recordStripe(await site(), { ...sale(5_000, "2026-12-20"), livemode: false })).toBe("refused"); expect(await recordStripe(await site(), undefined)).toBe("refused");
    expect(await counted()).toBe(0); expect(await refused()).toEqual({ "2026-12-20": 1 }); expect(await sql("select 1 from frondsight.stripe_customers union all select 1 from frondsight.signals")).toEqual([]);
  });
  it("leaves out only what is new in a full month, and still learns whose it is", async () => {
    await fill("2026-11-20"); expect(await recordStripe(await site(), sale(5_000, "2026-11-25", "in_hook2"))).toBe("refused"); expect(await recordStripe(await site(), sale(6_000, "2026-12-01", "in_hook3"))).toBe("recorded");
    expect((await stored()).events.map(row => row.revenue)).toEqual([60]); expect(await refused()).toEqual({ "2026-11-25": 1 }); expect((await stored()).customers).toEqual([{ customer_id: "cus_hook1", account_id: "acme" }]); await counted();
    // The running month is full as well. What is there is put right, and who a customer is has nothing to do with it.
    await fill("2026-12-20"); expect(await recordStripe(await site(), sale(7_000, "2026-12-21", "in_hook4"))).toBe("refused"); expect(await recordStripe(await site(), event("customer.updated", { id: "cus_hook9", object: "customer", metadata: { account_id: "globex" } }, "2026-12-21"))).toBe("linked");
    expect(await recordStripe(await site(), sale(6_000, "2026-12-01", "in_hook3"))).toBe("recorded"); expect((await stored()).customers).toHaveLength(2); expect((await stored()).events).toHaveLength(1); expect(await refused()).toEqual({ "2026-11-25": 1, "2026-12-21": 1 }); await counted();
    // Where a key is connected, the read says what is left out, and nobody says it twice.
    await connectStripe("s1", KEY, quick, "keep"); expect(await recordStripe(await site(), sale(5_000, "2026-11-26", "in_hook5"))).toBe("refused"); expect(await recordStripe(await site(), sale(5_000, "2026-12-21", "in_hook6"))).toBe("refused"); expect(await refused()).toEqual({ "2026-11-25": 1, "2026-12-21": 1 });
  });
  it("takes a hundred parts of a payment at most from somebody who signs their own, and the sum is right", async () => {
    const paid = sale(9_000, "2026-12-20"); paid.data.object.payments = { data: Array.from({ length: 5_000 }, (_, index) => ({ status: "paid", amount_paid: 1, status_transitions: { paid_at: seconds("2026-12-19") - index * 90 * 60 }, payment: { payment_intent: `pi_part${index}` } })) };
    expect(await recordStripe(await site(), paid)).toBe("recorded"); expect(await counted()).toBe(100); expect((await stored()).events.reduce((sum, row) => sum + row.revenue, 0)).toBeCloseTo(90);
  });
  it("and a read with the key count the same payment once, whoever is faster", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), plan = price(5_000), bills: any[] = [];
    for (let index = 0; index < 40; index++) { const paid = shop.add("/v1/charges", charge(5_000, new Date(Date.UTC(2026, 11, 1, index)).toISOString(), { customer: buyer.id })); bills.push(shop.add("/v1/invoices", invoice(null, [{ amount: 5_000, from: new Date(Date.UTC(2026, 11, 1, index)).toISOString(), to: "2026-12-31", price: plan, fee: true }], { customer: buyer.id, payment: paid.payment_intent }))); }
    await connect();
    await Promise.all([through(), ...bills.map(async (bill, index) => { await new Promise(resolve => setTimeout(resolve, index * 8)); const { payments: _, ...told } = bill; await recordStripe(await site(), event("invoice.paid", told, "2026-12-02")); })]);
    await through(); expect(await counted()).toBe(40); expect((await stored()).events.every(row => row.name === "invoice_paid")).toBe(true);
  });
  it("waits for a page that is being written, and not with every connection there is", async () => {
    await connect(); let go = () => {}, held = false; const open = new Promise<void>(resolve => { go = resolve; }), hold = tx(async db => { await db.query("select 1 from frondsight.stripe_connections where site_id = 's1' for update"); held = true; await open; });
    await vi.waitFor(() => expect(held).toBe(true)); const waiting = recordStripe(await site(), sale(5_000, "2026-12-20")); await new Promise(resolve => setTimeout(resolve, 150)); expect((await stored()).events).toEqual([]);
    go(); await hold; expect(await waiting).toBe("recorded"); expect(await counted()).toBe(1);
  });
});

describe("the address for webhooks on a hosted install", () => {
  const SECRET = "whsec_shop1234567890", sale = (id: string) => ({ id: `evt_${id}`, object: "event", type: "invoice.paid", created: seconds("2026-12-20"), livemode: true, data: { object: { id, object: "invoice", amount_paid: 5_000, currency: "sek", customer: "cus_1", created: seconds("2026-12-20"), metadata: { account_id: "acme" } } } });
  const send = (body: string, { site = "s1", secret = SECRET, ip = "192.0.2.1" } = {}) => {
    const time = Math.floor(Date.now() / 1000), sign = createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
    return POST(new Request(`http://localhost/api/stripe/${site}`, { method: "POST", body, headers: { "stripe-signature": `t=${time},v1=${sign}`, "x-forwarded-for": ip } }), { params: Promise.resolve({ site }) });
  };
  const said = async (response: Response) => [response.status, response.headers.get("retry-after"), await response.json()];
  beforeEach(async () => { afterwards.length = 0; await sql("update frondsight.sites set stripe_secret_enc = $1 where id = 's1'", [encrypt(SECRET)]); await siteById("s1", true); });

  it("takes what Stripe has signed, and counts it after the answer", async () => {
    expect(await said(await send(JSON.stringify(sale("in_1"))))).toEqual([200, null, { result: "recorded" }]); expect(afterwards).toHaveLength(1); await afterwards[0]();
    expect(await sql("select events from frondsight.usage where day = '2026-12-20'")).toEqual([{ events: 1 }]); expect(await counted()).toBe(1);
    expect(await said(await send("{", {}))).toEqual([200, null, { result: "ignored" }]); expect(await said(await send(JSON.stringify({ id: "evt_1", object: "v2.core.event" })))).toEqual([400, null, { error: expect.stringContaining("Snapshot") }]);
    expect((await send(JSON.stringify(sale("in_1")), { site: "s9" })).status).toBe(400); expect((await send("x".repeat(1_000_001))).status).toBe(413); expect(await counted()).toBe(1);
  });
  it("answers 200 and stores nothing for a workspace that has stopped", async () => {
    await sql("update frondsight.workspaces set suspended_at = now()"); forget(); expect(await said(await send(JSON.stringify(sale("in_1"))))).toEqual([200, null, { result: "refused" }]); await afterwards[0](); expect(await refused()).toEqual({ "2026-12-20": 1 }); expect(await counted()).toBe(0);
  });
  it("lets a stranger with a wrong signature use up their own tries, and never those of the shop", async () => {
    const wrong = (ip: string) => send("{}", { secret: "whsec_guess", ip }); for (let i = 0; i < 120; i++) expect((await wrong("198.51.100.7")).status).toBe(400);
    expect(await said(await wrong("198.51.100.7"))).toEqual([429, "60", { error: "Too many tries with a wrong signature." }]); expect((await wrong("198.51.100.200")).status).toBe(400); expect(afterwards).toEqual([]);
    // The few addresses of Stripe send for every shop, also for one that has pasted a wrong secret. What is signed goes through all the same.
    expect((await send(JSON.stringify(sale("in_1")), { ip: "198.51.100.7" })).status).toBe(200);
    for (let i = 0; i < 1_199; i++) expect((await send("{}")).status).toBe(200); expect(await said(await send("{}"))).toEqual([429, "30", { error: "Too many requests." }]);
  });
  it("tells Stripe to come again when a workspace sends more than its line holds, and serves the others", async () => {
    await makeSite("s2", { stripe_secret_enc: encrypt(SECRET) }); await connect(); let go = () => {}; const open = new Promise<void>(resolve => { go = resolve; });
    let held = false; const hold = tx(async db => { await db.query("select 1 from frondsight.stripe_connections where site_id = 's1' for update"); held = true; await open; }); await vi.waitFor(() => expect(held).toBe(true));
    const all = Array.from({ length: 110 }, (_, index) => send(JSON.stringify(sale(`in_${index}`)))), first = await Promise.race(all); expect(await said(first)).toEqual([503, "5", { error: expect.any(String) }]);
    expect((await send(JSON.stringify(sale("in_1")), { site: "s2" })).status).toBe(200); go(); await hold; const states = (await Promise.all(all)).map(response => response.status), taken = states.filter(status => status === 200).length;
    expect(states.filter(status => status === 503).length).toBe(110 - taken); expect(taken).toBeGreaterThanOrEqual(3); expect(taken).toBeLessThanOrEqual(103); expect(await counted()).toBe(taken);
  });
});

describe("whose turn it is", () => {
  const now = NOW, before = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);
  /** A site with a connection in a workspace of its own. */
  const waiting = async (id: string, more: Record<string, unknown> = {}, given?: string) => { const own = given ?? await workspaceIn("active", { created_at: before(60 * 24 * 40), trial_ends_at: before(60 * 24 * 26) }); await makeSite(id, { workspace_id: own }); await insert("stripe_connections", { site_id: id, key_enc: encrypt(KEY), key_end: "7890", connected_at: before(600), heard_at: before(20), asked_at: before(1), ok_at: before(1), ...more }); return own; };
  /** Who is read, in the order in which they are. */
  const turns = async (at = now) => { const order: string[] = []; await readDueStripe(at, async id => { order.push(id); }); return order; };

  it("comes when nobody has asked yet, while the past is read, and after half an hour. After failures it takes longer each time", async () => {
    await waiting("never", { asked_at: null, ok_at: null }); await waiting("past", { stage: "charges" }); await waiting("more", { counts: { more: true } }); await waiting("fresh", { asked_at: before(29) }); await waiting("due", { asked_at: before(31) });
    await waiting("failed", { asked_at: before(29), stage: "charges", error: "No", counts: { failed: 1 } }); await waiting("stopped", { asked_at: before(31), stage: "charges", error: "Full" });
    for (const [failed, minutes] of [[1, 30], [2, 60], [3, 120], [4, 240], [5, 480], [6, 960], [7, 1440], [50, 1440]]) { await waiting(`f${failed}`, { asked_at: before(minutes), error: "No", counts: { failed } }); await waiting(`not${failed}`, { asked_at: before(minutes - 1), error: "No", counts: { failed } }); }
    expect((await turns()).sort()).toEqual(["due", "f1", "f2", "f3", "f4", "f5", "f50", "f6", "f7", "more", "never", "past", "stopped"].sort());
  });
  it("never comes for a workspace that takes nothing in, or for a site that is closed", async () => {
    const never = { asked_at: null, ok_at: null }; await waiting("open", never); await waiting("closed", never); await closeSite("closed");
    for (const [id, change] of Object.entries({ gone: "closed_at = now(), delete_after = now()", held: "suspended_at = now()", over: `ended_at = '${before(15 * 24 * 60).toISOString()}'`, last: `ended_at = '${before(13 * 24 * 60).toISOString()}'` })) {
      const own = await waiting(id, never); await sql(`update frondsight.workspaces set ${change} where id = $1`, [own]); if (id === "over" || id === "last") await sql("update frondsight.billing set status = 'canceled' where workspace_id = $1", [own]);
    }
    forget(); expect((await turns()).sort()).toEqual(["last", "open"]);
    // Nor does anybody look at the others each time, or a thousand workspaces that are over would hold up everyone else.
    expect((globalThis as any).__frondsightStandings.size).toBe(2);
  });
  it("goes to whoever has waited longest, and nobody gets ahead by asking often", async () => {
    await waiting("b", { asked_at: before(40) }); await waiting("a", { asked_at: before(90) }); await waiting("new", { asked_at: null, ok_at: null }); await waiting("eager", { asked_at: before(35), ok_at: before(35) }); await askStripeSoon("eager");
    expect(await turns()).toEqual(["new", "a", "b", "eager"]);
  });
  it("reads four at once, two of them the past, and one of each workspace", async () => {
    const own = await waiting("a1", { asked_at: before(100) }); await waiting("a2", { asked_at: before(99) }, own); for (const [index, id] of ["p1", "p2", "p3"].entries()) await waiting(id, { stage: "charges", asked_at: before(90 - index) }); for (const [index, id] of ["n1", "n2", "n3"].entries()) await waiting(id, { asked_at: before(80 - index) });
    const open = new Map<string, () => void>(), order: string[] = [], round = readDueStripe(now, id => { order.push(id); return new Promise<void>(resolve => { open.set(id, resolve); }); });
    await vi.waitFor(() => expect(order).toEqual(["a1", "p1", "p2", "n1"])); open.get("n1")!(); await vi.waitFor(() => expect(order.at(-1)).toBe("n2")); open.get("a1")!(); await vi.waitFor(() => expect(order.at(-1)).toBe("a2")); open.get("p2")!(); await vi.waitFor(() => expect(order.at(-1)).toBe("p3"));
    // It comes back while some are still being read. They go on, and nobody begins the same one twice.
    await round; order.length = 0; open.get("a2")!(); const second = readDueStripe(now, async id => { order.push(id); }); await vi.waitFor(() => expect(order).toContain("n3")); expect(order.filter(id => ["p1", "p3", "n2"].includes(id))).toEqual([]);
    for (const finish of open.values()) finish(); await second;
  }, 15_000);
  it("goes on with the others when our own database fails for one, and writes no key to the log", async () => {
    await waiting("a", { asked_at: before(100) }); await waiting("b", { asked_at: before(90) }); const order: string[] = [];
    await readDueStripe(now, async id => { order.push(id); if (id === "a") throw new Error(`no connection for ${KEY}`); }); expect(order).toEqual(["a", "b"]); expect(said.join()).toContain("Stripe could not be read: no connection for the key");
  });
  it("is nobody's on an install of one's own", async () => { await waiting("a", { asked_at: null }); off(); try { expect(await turns()).toEqual([]); } finally { off = hostedOn(); } });
  it("brings a whole account in, turn after turn, and remembers how often it failed", async () => {
    shopWith(); await connect(); const one = (site: string) => read({ forMs: -1 }, site); let rounds = 0;
    while ((await link()).stage && rounds++ < 40) { await readDueStripe(new Date(), one); await counted(); } expect(rounds).toBeLessThan(40); await readDueStripe(new Date(), one); expect((await stripeState("s1"))!).toMatchObject({ stage: null, error: null, waiting: false });
    const again = async () => { await sql("update frondsight.stripe_connections set asked_at = null"); await readDueStripe(new Date(), one); const { error, counts, ok_at } = await link(); return [error, counts.failed, ok_at.getTime()]; };
    const worked = (await link()).ok_at.getTime(); shop.keys.delete(KEY); const gone = "Stripe does not know this key any more. It was deleted or replaced over there. Make a new one and paste it here.";
    expect(await again()).toEqual([gone, 1, worked]); expect(await again()).toEqual([gone, 2, worked]); expect(await stripeState("s1")).toMatchObject({ error: gone, stopped: false });
    // A workspace without room has not failed, and once it has room again, neither has the key.
    await fill("2026-12-20"); expect((await again()).slice(1)).toEqual([undefined, worked]); await makeRoom(); expect(await stripeState("s1")).toMatchObject({ error: null }); shop.keys.add(KEY); expect((await again()).slice(0, 2)).toEqual([null, undefined]);
    // Nor has it once it works again, or once somebody has pasted it again.
    for (const helps of [again, connect]) { shop.keys.delete(KEY); expect((await again())[1]).toBe(1); shop.keys.add(KEY); await helps(); expect(await link()).toMatchObject({ stage: null, error: null }); expect((await link()).counts).not.toHaveProperty("failed"); }
  });
  it("says so when somebody asks for a round after it was disconnected", async () => { await connect(); await disconnectStripe("s1"); await expect(askStripeSoon("s1")).rejects.toThrow("Stripe is not connected any more."); });
  it("leaves the reading to the scheduler", async () => { await connect(); await readStripeSoon("s1"); expect(shop.asked).toEqual([]); await read(); await askStripeSoon("s1"); expect((await link()).asked_at).toBeNull(); expect((await stripeState("s1"))!.waiting).toBe(true); });
});

describe("a Stripe that is not at its best", () => {
  /** What stands in the tables has a sensible shape, whatever was sent. */
  const sane = async () => {
    const { events, subscriptions, changes } = await stored(), long = JSON.stringify([events, subscriptions, changes]); expect(long).not.toMatch(/\\u0000|x{2000}/);
    for (const row of events) if (row.revenue !== null) { expect(row.currency).toMatch(/^[A-Z]{3}$/); expect(Math.abs(row.revenue)).toBeLessThan(1e12); expect(row.revenue).not.toBe(0); }
    for (const row of [...subscriptions, ...changes]) if (row.monthly !== null) { expect(row.monthly).toBeGreaterThanOrEqual(0); expect(row.monthly).toBeLessThanOrEqual(1e11); }
    return counted();
  };
  /** One of everything, each with all it can hold. */
  const samples = () => {
    const tiers = [{ up_to: 10, unit_amount: 100, unit_amount_decimal: "100", flat_amount: 5, flat_amount_decimal: "5" }, { up_to: null, unit_amount: 50, unit_amount_decimal: "50", flat_amount: null, flat_amount_decimal: null }];
    const coupon = { id: "half", object: "coupon", duration: "forever", percent_off: 10, amount_off: null, currency: null }, discount = { id: "di_1", object: "discount", end: null, source: { type: "coupon", coupon } };
    const buyer = customer("2026-01-02", { account_id: "acme" }, { discount }), plan = price(10_000, { product: product("prod_pro", "Pro").id }), other = price(null, { billing_scheme: "tiered", tiers_mode: "graduated", tiers, transform_quantity: { divide_by: 2, round: "up" } });
    const sub = subscription(buyer, [[plan, 2, { discounts: [discount] }], [other, 12, { current_trial: { end_date: 1 } }]], "2026-01-05", { discounts: [discount], cancel_at: seconds("2027-01-01"), trial_end: seconds("2026-01-20"), canceled_at: seconds("2026-11-01") });
    const bill = invoice(sub, [{ amount: 20_000, from: "2026-02-05", to: "2026-03-05", price: plan, taxes: [{ amount: 4_000, tax_behavior: "inclusive" }], discounts: [{ amount: 2_000, discount: "di_1" }] }, { amount: 500, from: "2026-02-10", to: "2026-03-05", price: plan, proration: true }]);
    bill.payments.data.push({ ...bill.payments.data[0], id: "inpay_2", amount_paid: 300, payment: { type: "charge", charge: "ch_part2" } });
    const paid = charge(5_000, "2026-03-01", { customer: buyer.id, metadata: { account_id: "acme" } }), back = refund(paid, 1_000, "2026-03-05"), form = session("2026-04-01", { amount_total: 7_000, customer: buyer.id, client_reference_id: "acme", payment_intent: "pi_form" });
    return { buyer, plan, other, sub, bill, paid, back, form };
  };

  it("reads an account whose objects are broken in every place, and counts what is left of it", async () => {
    const { buyer, plan, other, sub, bill, paid, back, form } = samples(); shop.add("/v1/prices", plan, other);
    for (const [path, whole] of [["/v1/customers", buyer], ["/v1/subscriptions", sub], ["/v1/checkout/sessions", form], ["/v1/invoices", bill], ["/v1/charges", paid], ["/v1/refunds", back]] as const) shop.add(path, ...brokenIn(whole), whole);
    await connect(); const { round } = await through(); expect(said).toEqual([]); expect(round).toEqual({ more: false }); expect(await sane()).toBeGreaterThan(100); expect(await refused()).toEqual({});
  }, 60_000);
  it("hears broken news, and reads on", async () => {
    const { buyer, sub, bill, paid, back, form } = samples(), at = ago(-5 * MINUTE); await connect(); await through();
    for (const [path, type, whole, before] of [["/v1/customers", "customer.updated", buyer, { discount: null }], ["/v1/subscriptions", "customer.subscription.updated", sub, { items: { data: [{ price: { id: "price_x" }, quantity: 1 }] } }], ["/v1/checkout/sessions", "checkout.session.completed", form], ["/v1/invoices", "invoice.paid", bill], ["/v1/charges", "charge.succeeded", paid], ["/v1/refunds", "refund.created", back]] as const) {
      shop.add(path, whole); shop.add("/v1/events", ...brokenIn(event(type, { id: whole.id, object: whole.object, metadata: { account_id: "acme" }, created: whole.created }, at, before)), event(type, whole, at, before));
    }
    vi.setSystemTime(NOW.getTime() + 30 * MINUTE); forget(); const { round } = await through(); expect(said).toEqual([]); expect(round).toEqual({ more: false }); expect(await sane()).toBeGreaterThan(5);
  }, 60_000);
  it("takes a broken webhook without falling over", async () => {
    const { buyer, bill, paid, form } = samples(), site = (await siteById("s1", true))!;
    for (const broken of [undefined, null, 7, "text", [], {}, { type: "invoice.paid" }]) expect(["ignored", "thin"]).toContain(await recordStripe(site, broken));
    const all = [["customer.updated", buyer], ["invoice.paid", bill], ["charge.refunded", { ...paid, amount_refunded: 1_000 }], ["checkout.session.completed", form]].flatMap(([type, whole]) => brokenIn(event(type as string, whole, "2026-12-20", { amount_refunded: 0 })));
    expect(all.length).toBeGreaterThan(150); for (const broken of all) await recordStripe(site, broken); expect(said).toEqual([]); await sane();
  }, 60_000);
  it("tries a page again after a pause, an error and an answer that is no JSON", async () => {
    shopWith({ sales: 210 }); const waits: number[] = [], patient = (key: string, until: number) => stripeClient(key, async ms => { waits.push(ms); }, until), met = new Set<string>(); await connect();
    shop.before = path => { const page = shop.asked.at(-1)!; if (path !== "/v1/charges" || met.has(page)) return; met.add(page); shop.trouble.push({ status: 429, after: 3, message: "Too many requests" }, 500, { status: 502, text: "<html>Bad gateway</html>" }, { status: 409, code: "lock_timeout" }); };
    expect((await through({ client: patient })).round).toEqual({ more: false }); expect(met.size).toBe(3); expect(waits).toHaveLength(12); expect(waits.filter(ms => ms === 3_000)).toHaveLength(3); expect(Math.max(...waits)).toBeLessThanOrEqual(20_000); shop.before = undefined; const calm = await stored();
    await startAnew(); await connect(); await through(); expect(await stored()).toEqual(calm);
  });
  it("keeps its place when Stripe fails in the middle of a list, and says what it said", async () => {
    shopWith({ sales: 210 }); await connect(); let pages = 0; shop.before = path => { if (path === "/v1/charges" && ++pages > 1) shop.trouble.push({ status: 500, message: `It broke for ${KEY}` }); };
    expect(await read()).toEqual({ error: "It broke for the key" }); await counted(); expect(await link()).toMatchObject({ stage: "charges", error: "It broke for the key", counts: { charges: 100, failed: 1 } }); expect(pages).toBe(6);
    shop.before = undefined; expect((await through()).round).toEqual({ more: false }); expect((await link()).counts.charges).toBe(shop.lists.get("/v1/charges")!.length);
  });
  it("says so when the key is taken back halfway, or may read less than before", async () => {
    shopWith({ sales: 210 }); await connect(); let pages = 0; shop.before = path => { if (path === "/v1/charges" && ++pages > 1) shop.keys.delete(KEY); };
    expect(await read()).toEqual({ error: "Stripe does not know this key any more. It was deleted or replaced over there. Make a new one and paste it here." }); await counted(); shop.before = undefined; shop.keys.add(KEY);
    shop.denied.add("charge_read"); expect(await read()).toEqual({ error: "The key may not read Charges and refunds. Set that to Read in Stripe, on the page of the key." }); expect((await link()).counts).toMatchObject({ charges: 100 }); shop.denied.clear(); expect((await through()).round).toEqual({ more: false });
  });
  it("never follows Stripe to another place, where the key would go along", async () => {
    const other = new FakeStripe(), elsewhere = await other.start(); try { await connect(); shop.trouble.push(...Array.from({ length: 5 }, () => ({ status: 302, to: `${elsewhere}/v1/customers`, text: "" }))); expect(await read()).toEqual({ error: "Stripe could not be reached." }); expect(other.asked).toEqual([]); } finally { await other.stop(); }
  });
  it("ends after half a minute at most, and before that when the time is over", async () => {
    await connect(); shop.before = () => new Promise(resolve => setTimeout(resolve, 20_000).unref()); let given = 0;
    const began = performance.now(), round = await read({ client: (key, until) => { given = until - performance.now(); return stripeClient(key, undefined, performance.now() + 250); } }); expect(round).toEqual({ error: "Stripe took too long to answer." }); expect(given).toBeGreaterThan(20_000); expect(given).toBeLessThanOrEqual(28_000); expect(performance.now() - began).toBeLessThan(10_000);
  });
  it("ends as well when an answer never does, and when there was enough for one turn", async () => {
    await connect(); shop.trouble.push({ status: 200, endless: true }); expect(await read({ client: key => stripeClient(key, undefined, performance.now() + 250) })).toEqual({ error: "Stripe took too long to answer." });
    const most = (bytes: number): TurnOptions => ({ client: (key, until) => stripeClient(key, async () => {}, until, bytes) }); shopWith({ sales: 210 }); await startAnew(); await connect(); await through(); const calm = await stored(); await startAnew(); await connect();
    const { turns } = await through(most(50_000)); expect(turns).toBeGreaterThan(2); expect(await stored()).toEqual(calm);
    // What is more than a turn all by itself would come again and again. That is a failure, and those take longer each time.
    await startAnew(); await connect(); shop.trouble.push({ status: 200, text: JSON.stringify({ data: [], note: "x".repeat(33e6) }) }); expect(await read()).toEqual({ error: "Stripe sent more at once than can be read here. Write to support@example.com." });
    await startAnew(); await connect(); for (const failed of [1, 2]) { expect(await read(most(300))).toEqual({ error: "Stripe sent more at once than can be read here. Write to support@example.com." }); expect((await link()).counts).toEqual({ failed }); }
  });
  it("does not go round in circles with a list that does not go on", async () => {
    await connect(); const one = customer("2026-01-02"); shop.trouble.push(...Array.from({ length: 2 }, () => ({ status: 200, text: JSON.stringify({ object: "list", has_more: true, data: [one] }) }))); expect(await read()).toEqual({ error: "Stripe sent a list that does not go on." });
    for (const text of ["null", "7", "[]", "{}", '{"data":{"id":"x"}}', '{"data":[null],"has_more":true}']) { shop.trouble.push({ status: 200, text }); expect((await through()).round).toEqual({ more: false }); }
  });
  it("only answers for what the shop calls things, wherever that leads", async () => {
    const strange = ["gold/../../v1/customers?limit=1#x", "100 % 'Bäst' \ud83d\ude80", "../account", "a&expand[]=x"], buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" }));
    for (const id of strange) { product(`p ${id}`, `Plan ${strange.indexOf(id)}`); shop.add("/v1/subscriptions", subscription(buyer, [[shop.add("/v1/prices", price(null, { id, product: `p ${id}`, billing_scheme: "tiered", tiers_mode: "volume", tiers: [{ up_to: null, unit_amount: 700, flat_amount: null }] }))]], "2026-06-01")); }
    await connect(); expect((await through()).round).toEqual({ more: false }); expect((await stored()).subscriptions.map(row => [row.plan, row.monthly])).toEqual(strange.map((_, index) => [`Plan ${index}`, 7]));
  });
});
