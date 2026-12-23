import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { charge, customer, event, FakeStripe, invoice, price, refund, seconds, session, subscription } from "./fake-stripe.ts";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { recount } from "./recount.ts";
import { pool, tx } from "../lib/core/db.ts";
import { withLease } from "../lib/core/lease.ts";
import { siteById } from "../lib/core/sites.ts";
import { hide, RIGHTS, stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readDueStripe } from "../lib/stripe/due.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { askStripeSoon, readStripe, readStripeSoon, type TurnOptions } from "../lib/stripe/run.ts";
import { refusal, written } from "../lib/usage/meter.ts";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";

/* The Stripe accounts of customers on a hosted install. What a payment means is told in stripe.test.ts, and all of it goes for both. */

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
/** The one rule about counting: what `usage` says is what is there. */
async function counted() {
  await written(true);
  const [found] = await sql("select coalesce(sum(events), 0) as events, coalesce(sum(browser), 0) as browser, coalesce(sum(bytes), 0) as bytes from frondsight.usage where workspace_id = $1", [workspace]), there = await recount(workspace);
  expect({ ...found, events: found.events - [...others.values()].reduce((sum, events) => sum + events, 0) }).toEqual(there);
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
function shopWith({ months = 11, sales = 130 } = {}) {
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
    shop.before = () => new Promise(resolve => setTimeout(resolve, 1_500));
    const began = performance.now(); await expect(connectStripe("s1", KEY, key => stripeClient(key, undefined, performance.now() + 200))).rejects.toThrow("Stripe took too long to answer. Try again in a moment.");
    expect(performance.now() - began).toBeLessThan(1_200); shop.before = undefined;
    // It asks to wait for longer than anybody would.
    shop.trouble.push(...Array.from({ length: 8 }, () => ({ status: 429, after: 60, message: "Too many requests hit the API too quickly." })));
    await expect(connectStripe("s1", KEY, key => stripeClient(key, undefined, performance.now() + 5_000))).rejects.toThrow("Too many requests hit the API too quickly. Try again in a moment."); expect(performance.now() - began).toBeLessThan(3_000);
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
    expect(whole.events.length).toBe(events); expect(events).toBeGreaterThan(150); expect(whole.subscriptions.map(row => [row.plan, row.monthly])).toEqual([["Pro", 100], ["Team", 250]]);
    // The same again, one page a turn, and it ends with the same.
    await startAnew();
    await connect(); expect((await through({ forMs: -1 })).turns).toBeGreaterThan(6); expect(await stored()).toEqual(whole); expect(await counted()).toBe(events); expect(await refused()).toEqual({});
    expect((await link())).toMatchObject({ stage: null, error: null, full_at: null }); expect(Object.keys((await link()).counts).sort()).toEqual(["charges", "checkouts", "customers", "history", "invoices", "refunds", "subscriptions"]);
  });
  it("ends with the same numbers after the key was taken away and pasted again", async () => {
    shopWith(); await fill("2026-10-02"); await connect(); await through(); const before = [await stored(), await counted(), await refused()];
    expect(Object.keys(before[2]).length).toBeGreaterThan(10);
    await disconnectStripe("s1"); await counted(); expect(await refused()).toEqual({}); expect((await stored()).subscriptions).toEqual([]);
    await connect(); await through({ forMs: -1 }); expect([await stored(), await counted(), await refused()]).toEqual(before);
    // The same with another key for the same account, without taking the first one away.
    await connect(OTHER); await through(); expect([await stored(), await counted(), await refused()]).toEqual(before);
  });
  it("writes a page down with its place or not at all", async () => {
    shopWith(); await connect(); while ((await link()).stage !== "charges") await read({ forMs: -1 });
    await sql("create function frondsight.broken() returns trigger language plpgsql as $$ begin if new.revenue = 10.10 then raise 'broken'; end if; return new; end $$"); await sql("create trigger broken before insert on frondsight.events for each row execute function frondsight.broken()");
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
    let turns = 0; while (["subscriptions", "invoices"].includes((await link()).stage)) { expect((await read({ client: key => stripeClient(key, undefined, performance.now() + 250), forMs: 200 })).error).toBeUndefined(); await counted(); expect(++turns).toBeLessThan(40); }
    expect(turns).toBeGreaterThan(3); const asked = shop.asked.filter(path => path.startsWith("/v1/prices/")).map(path => path.split("?")[0]); expect(new Set(asked).size).toBe(50); expect(asked.length).toBeLessThan(50 + turns * 2);
    expect(await sql("select count(*) as n from frondsight.events where name = 'invoice_paid'")).toEqual([{ n: 21 }]);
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
    const paid = shop.add("/v1/charges", charge(5_000, "2026-03-01")); await connect(); await through(); await fill("2026-03-02");
    // Now the invoice for it turns up, and it takes the place of the payment. Another payment of that time finds no room.
    shop.add("/v1/invoices", invoice(null, [{ amount: 5_000, from: "2026-03-01", to: "2026-04-01", price: price(5_000), fee: true }], { payment: paid.payment_intent, billing_reason: "manual" })); shop.add("/v1/charges", charge(7_000, "2026-03-02"));
    await disconnectStripe("s1"); await connect(); await through(); expect((await stored()).events.map(row => [row.name, row.revenue])).toEqual([["invoice_paid", 50]]); expect(await refused()).toEqual({ "2026-03-02": 1 });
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
    await settled(); const start = Date.now(); later(DAY); for (let index = 0; index < 1_700; index++) paid(1_000 + index, new Date(start + index * 40_000));
    await sql("update frondsight.stripe_connections set asked_at = now()"); let turns = 0;
    // Every turn has time for one handful only.
    for (; turns < 200; turns++) { const round = await read({ forMs: -1 }), now = await link(); expect(round.error).toBeUndefined(); if (turns % 10 === 0) await counted(); if (!round.more) break; expect(now).toMatchObject({ stage: null, error: null, counts: { more: true } }); expect(now.heard.length).toBeLessThan(800); }
    expect(turns).toBeGreaterThan(60); expect(await counted()).toBe(1_700); expect((await sql("select count(distinct props ->> 'payment') as n, sum(revenue) as sum from frondsight.events"))[0]).toEqual({ n: 1_700, sum: Array.from({ length: 1_700 }, (_, index) => 1_000 + index).reduce((sum, one) => sum + one, 0) / 100 });
    expect((await link()).counts).not.toHaveProperty("more"); shop.asked = []; await through(); expect(shop.asked).toHaveLength(1);
  }, 60_000);
  it("reads a minute with more events than it likes as a whole", async () => {
    await settled(); const start = Date.now() + 5 * MINUTE; later(20 * MINUTE); for (let index = 0; index < 620; index++) paid(1_000, new Date(start + (index % 50) * 1_000));
    expect((await through()).round).toEqual({ more: false }); expect(await counted()).toBe(620);
  }, 30_000);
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
  it("reads everything again after a stop that was longer than the memory of Stripe, also in the middle of the past", async () => {
    shopWith({ sales: 210 }); await connect(); while ((await link()).counts.charges !== 100) await read({ forMs: -1 }); await fill("2026-12-20"); expect(await read()).toMatchObject({ stopped: true });
    // Five weeks later nobody can say any more what happened in between, and so all lists are read a second time, from a while back.
    vi.setSystemTime(NOW.getTime() + 35 * DAY); forget(); shop.add("/v1/charges", charge(77_700, ago(33 * DAY).toISOString())); await makeRoom(); await through({ forMs: -1 });
    expect(await sql("select count(*) as n from frondsight.events where revenue = 777")).toEqual([{ n: 1 }]); expect((await link()).stage).toBeNull(); expect((await link()).heard_at.getTime()).toBeGreaterThan(Date.now() - 2 * DAY);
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
  it("leaves out what belongs to a full month, and still learns whose it is", async () => {
    await fill("2026-11-20"); expect(await recordStripe(await site(), sale(5_000, "2026-11-25", "in_hook2"))).toBe("recorded"); expect(await recordStripe(await site(), sale(6_000, "2026-12-01", "in_hook3"))).toBe("recorded");
    expect((await stored()).events.map(row => row.revenue)).toEqual([60]); expect(await refused()).toEqual({ "2026-11-25": 1 }); expect((await stored()).customers).toEqual([{ customer_id: "cus_hook1", account_id: "acme" }]); await counted();
    // Where a key is connected, the read says it, and nobody says it twice.
    await connect(); await recordStripe(await site(), sale(5_000, "2026-11-26", "in_hook4")); await fill("2026-12-20"); await recordStripe(await site(), sale(5_000, "2026-12-21", "in_hook5")); expect(await refused()).toEqual({ "2026-11-25": 1 });
  });
  it("and a read with the key count the same payment once, whoever is faster", async () => {
    const buyer = shop.add("/v1/customers", customer("2026-01-02", { account_id: "acme" })), plan = price(5_000), bills: any[] = [];
    for (let index = 0; index < 40; index++) { const paid = shop.add("/v1/charges", charge(5_000, new Date(Date.UTC(2026, 11, 1, index)).toISOString(), { customer: buyer.id })); bills.push(shop.add("/v1/invoices", invoice(null, [{ amount: 5_000, from: new Date(Date.UTC(2026, 11, 1, index)).toISOString(), to: "2026-12-31", price: plan, fee: true }], { customer: buyer.id, payment: paid.payment_intent }))); }
    const { payments: _, ...bare } = bills[0]; void bare; await connect();
    await Promise.all([through(), ...bills.map(async (bill, index) => { await new Promise(resolve => setTimeout(resolve, index * 8)); const { payments: _, ...told } = bill; await recordStripe(await site(), event("invoice.paid", told, "2026-12-02")); })]);
    await through(); expect(await counted()).toBe(40); expect((await stored()).events.every(row => row.name === "invoice_paid")).toBe(true);
  });
  it("waits for a page that is being written, and not with every connection there is", async () => {
    await connect(); let go = () => {}; const hold = tx(async db => { await db.query("select 1 from frondsight.stripe_connections where site_id = 's1' for update"); await new Promise<void>(resolve => { go = resolve; }); });
    await vi.waitFor(() => expect(go).not.toBe(undefined)); const waiting = recordStripe(await site(), sale(5_000, "2026-12-20")); await new Promise(resolve => setTimeout(resolve, 150)); expect((await stored()).events).toEqual([]);
    go(); await hold; expect(await waiting).toBe("recorded"); expect(await counted()).toBe(1);
  });
});
