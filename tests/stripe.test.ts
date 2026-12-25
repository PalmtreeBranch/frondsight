import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, makeSite, reset, sql, stop } from "./helpers.ts";
import { charge, customer, event, FakeStripe, invoice, price, refund, seconds, session, subscription } from "./fake-stripe.ts";
import { countMatches } from "../lib/alerts/rules.ts";
import { dropOldData } from "../lib/core/scheduler.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { recordBrowserHit, recordIdentify } from "../lib/ingest/record.ts";
import { stripeClient, StripeProblem } from "../lib/stripe/client.ts";
import { connectStripe, disconnectStripe, stripeState } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { accountDetail, productTotals } from "../lib/query/accounts.ts";
import { retention } from "../lib/query/retention.ts";
import { readStripe, stripeDue } from "../lib/stripe/run.ts";

const KEY = "rk_live_working1234567890", NOW = new Date("2026-12-22T12:00:00Z"), MINUTE = 60_000, DAY = 86_400_000;
const quick = (key: string) => stripeClient(key, async () => {});
const read = (options: { forMs?: number } = {}) => readStripe("s1", { client: quick, ...options });
const ago = (ms: number) => new Date(Date.now() - ms);
const money = async () => (await sql("select name, to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day, revenue, account_id as who, props ->> 'payment' as payment from frondsight.events where source = 'stripe' and revenue is not null order by ts, name, revenue")).map(row => `${row.day} ${row.name} ${row.revenue} ${row.who}`);
const told = async (id: string) => (await sql("select name, to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day, props - 'customer' as props from frondsight.events where starts_with(dedupe_key, $1) order by ts, name", [`st:${id}@`])).map(row => `${row.day} ${row.name} ${JSON.stringify(row.props)}`);
const worth = async (id: string) => (await sql("select to_char(at at time zone 'UTC', 'YYYY-MM-DD') as day, monthly, plan, how from frondsight.subscription_changes where subscription_id = $1 order by at", [`st:${id}`])).map(row => `${row.day} ${row.monthly} ${row.plan} ${row.how}`);

let shop: FakeStripe;
beforeEach(async () => { await reset(); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start(); });
afterEach(async () => { vi.useRealTimers(); await shop.stop(); delete process.env.STRIPE_API_URL; });
afterAll(stop);
const connect = async (key = KEY) => { await connectStripe("s1", key, quick); shop.asked = []; };
const product = (id: string, name: string) => shop.add("/v1/products", { id, object: "product", name, created: seconds("2025-01-01") });

/** Monthly bills of one subscription, from the first day given up to now. */
function bills(sub: any, start: string, amount: (month: Date) => number, more: (month: Date) => any = () => ({})) {
  const list: any[] = [];
  for (const month = new Date(start); month < NOW && !(sub.ended_at && month.getTime() / 1000 >= sub.ended_at); month.setUTCMonth(month.getUTCMonth() + 1)) {
    const end = new Date(month); end.setUTCMonth(end.getUTCMonth() + 1);
    list.push(invoice(sub, [{ amount: amount(month), from: month.toISOString(), to: end.toISOString(), price: sub.items.data[0].price, ...more(month).line }], { billing_reason: list.length ? "subscription_cycle" : "subscription_create", ...more(month).invoice }));
  }
  shop.add("/v1/invoices", ...list);
  return list;
}

describe("connecting", () => {
  it("takes a key that can only read, and says in words what is wrong with any other", async () => {
    await makeSite();
    const refused = (key: string) => connectStripe("s1", key, quick).then(() => "", error => (error as Error).message);
    expect(await refused("sk_live_abcdefghijklmnop")).toMatch(/do anything in your Stripe account/);
    expect(await refused("pk_live_abcdefghijklmnop")).toMatch(/publishable/);
    expect(await refused("whsec_abcdefghijklmnop")).toMatch(/webhook/);
    expect(await refused("rk_live_12")).toMatch(/not complete/);
    expect(await refused("hello")).toMatch(/not a key from Stripe/);
    expect(await refused("rk_live_unknown1234567890")).toBe("Stripe does not know this key. Check that you copied all of it.");
    expect(shop.asked.length).toBeLessThanOrEqual(9);
    shop.denied.add("invoice_read").add("plan_read");
    expect(await refused(KEY)).toBe("The key may not read Invoices and Prices yet. Open it in Stripe, set those to Read, and connect again with the same key.");
    expect(await stripeState("s1")).toBeUndefined();
    shop.denied.clear();
    await connectStripe("s1", ` ${KEY}\n`, quick);
    const [row] = await sql("select * from frondsight.stripe_connections");
    expect(row).toMatchObject({ key_end: "7890", test: false, without: [], stage: "customers" });
    expect(JSON.stringify(row)).not.toContain("working");
  });

  it("works without the customers, and only then leaves them out", async () => {
    await makeSite(); shop.denied.add("customer_read"); product("prod_pro", "Pro");
    const buyer = shop.add("/v1/customers", customer("2026-11-01", { account_id: "org_a" })), plan = price(29900, { product: "prod_pro" });
    shop.add("/v1/subscriptions", subscription(buyer, [[plan]], "2026-11-01", { metadata: { account_id: "org_a" } }));
    await connect();
    expect(await read()).toEqual({ more: false });
    expect(await stripeState("s1")).toMatchObject({ without: ["customer_read"], subscriptions: 1, error: null, stage: null });
    expect(shop.asked.filter(path => path.startsWith("/v1/customers") || path.includes("customer.discount"))).toEqual([]);
  });

  it("keeps tests and real payments apart", async () => {
    await makeSite(); shop.keys.add("rk_test_working1234567890");
    shop.add("/v1/charges", charge(5000, "2026-12-01"));
    await connect("rk_test_working1234567890"); await read();
    expect(await money()).toEqual(["2026-12-01 payment_received 50 null"]);
    shop.lists.set("/v1/charges", [charge(7000, "2026-12-02")]);
    await connect(); await read();
    expect(await money()).toEqual(["2026-12-02 payment_received 70 null"]);
    await expect(connectStripe("s1", "rk_test_working1234567890", quick)).rejects.toThrow(/sandbox/);
  });
});

describe("the past", () => {
  it("reads payments, refunds and subscriptions, and tells what each was worth over time", async () => {
    await makeSite(); product("prod_basic", "Basic"); product("prod_pro", "Pro");
    const basic = price(29900, { product: "prod_basic" }), pro = price(59900, { product: "prod_pro" }), yearly = price(1200000, { product: "prod_pro", recurring: { interval: "year" } });
    const [a, b, c, d] = ["org_a", "org_b", "org_c", "org_d"].map((id, index) => shop.add("/v1/customers", customer(`2026-0${index + 3}-10`, { account_id: id })));

    // Went from Basic to Pro on the 20th of July. The rest of that month came on the next bill.
    const first = shop.add("/v1/subscriptions", subscription(a, [[pro]], "2026-03-10"));
    bills(first, "2026-03-10", month => (month < new Date("2026-08-01") ? 29900 : 59900), month => ({ line: { price: month < new Date("2026-08-01") ? basic : pro } }));
    const august = shop.lists.get("/v1/invoices")!.find(item => item.created === seconds("2026-08-10"));
    august.lines.data.unshift(...invoice(first, [{ amount: -19933, from: "2026-07-20", to: "2026-08-10", price: basic, proration: true }, { amount: 39933, from: "2026-07-20", to: "2026-08-10", price: pro, proration: true }]).lines.data);
    august.amount_paid += 20000;

    // Pays for a year at once, with tax on top.
    const second = shop.add("/v1/subscriptions", subscription(b, [[yearly]], "2026-04-10"));
    shop.add("/v1/invoices", invoice(second, [{ amount: 1200000, from: "2026-04-10", to: "2027-04-10", price: yearly, taxes: [{ amount: 300000, tax_behavior: "exclusive", type: "tax_rate_details" }] }], { billing_reason: "subscription_create" }));

    // Left in September, after a trial of two weeks.
    const third = shop.add("/v1/subscriptions", subscription(c, [[basic]], "2026-05-10", { status: "canceled", trial_start: seconds("2026-05-10"), trial_end: seconds("2026-05-24"), canceled_at: seconds("2026-09-02"), ended_at: seconds("2026-09-24") }));
    shop.add("/v1/invoices", invoice(third, [{ amount: 0, from: "2026-05-10", to: "2026-05-24", price: basic }], { billing_reason: "subscription_create" }));
    bills(third, "2026-05-24", () => 29900);

    // Still on trial, and a checkout that never went through.
    const fourth = shop.add("/v1/subscriptions", subscription(d, [[pro]], "2026-12-15", { status: "trialing", trial_start: seconds("2026-12-15"), trial_end: seconds("2026-12-29") }), subscription(d, [[pro]], "2026-12-14", { status: "incomplete_expired" }));

    // A purchase in a checkout, one through a form of their own, and half of that one given back.
    const bought = charge(49900, "2026-10-03T08:00:00Z"), own = charge(20000, "2026-10-05", { customer: a.id });
    shop.add("/v1/charges", bought, own, charge(100, "2026-10-06", { status: "failed", paid: false }), ...shop.lists.get("/v1/invoices")!.filter(item => item.payments.data[0]).map(item => charge(item.amount_paid, new Date(item.created * 1000).toISOString(), { customer: item.customer, payment_intent: item.payments.data[0].payment.payment_intent })));
    shop.add("/v1/checkout/sessions", session("2026-10-03T07:30:00Z", { amount_total: 49900, payment_intent: bought.payment_intent, metadata: { account_id: "org_z" } }), session("2026-10-04", { status: "expired", payment_status: "unpaid" }));
    shop.add("/v1/refunds", refund(own, 10000, "2026-10-08"), refund(own, 500, "2026-10-09", { status: "failed" }));

    await connect();
    expect(await read()).toEqual({ more: false });
    expect(await money()).toEqual([
      "2026-03-10 invoice_paid 299 org_a", "2026-04-10 invoice_paid 299 org_a", "2026-04-10 invoice_paid 15000 org_b", "2026-05-10 invoice_paid 299 org_a", "2026-05-24 invoice_paid 299 org_c", "2026-06-10 invoice_paid 299 org_a", "2026-06-24 invoice_paid 299 org_c", "2026-07-10 invoice_paid 299 org_a", "2026-07-24 invoice_paid 299 org_c",
      "2026-08-10 invoice_paid 799 org_a", "2026-08-24 invoice_paid 299 org_c", "2026-09-10 invoice_paid 599 org_a", "2026-10-03 checkout_paid 499 org_z", "2026-10-05 payment_received 200 org_a", "2026-10-08 refund -100 org_a", "2026-10-10 invoice_paid 599 org_a", "2026-11-10 invoice_paid 599 org_a", "2026-12-10 invoice_paid 599 org_a",
    ]);
    expect((await sql("select ts from frondsight.events where name = 'checkout_paid'"))[0].ts).toEqual(new Date("2026-10-03T08:00:00Z"));

    expect(await worth(first.id)).toEqual(["2026-03-10 299 Basic bill", "2026-07-20 599 Pro bill"]);
    expect(await worth(second.id)).toEqual(["2026-04-10 1000 Pro bill"]);
    expect(await worth(third.id)).toEqual(["2026-05-10 0 Basic bill", "2026-05-24 299 Basic bill", "2026-09-24 0 Basic seen"]);
    expect(await worth(fourth.id)).toEqual(["2026-12-15 0 Pro start"]);
    expect(await told(first.id)).toEqual([`2026-03-10 subscription_started {"plan":"Basic","monthly":299,"interval":"month"}`, `2026-07-20 subscription_upgraded {"plan":"Pro","before":299,"monthly":599,"interval":"month"}`]);
    expect(await told(third.id)).toEqual([`2026-05-10 trial_started {"plan":"Basic","interval":"month"}`, `2026-05-24 subscription_started {"plan":"Basic","trial":true,"monthly":299,"interval":"month"}`, `2026-09-02 subscription_canceled {"plan":"Basic"}`, `2026-09-24 subscription_ended {"plan":"Basic","before":299}`]);
    expect(await sql("select id, status, account_id, plan, monthly from frondsight.subscriptions order by started_at")).toEqual([
      { id: `st:${first.id}`, status: "active", account_id: "org_a", plan: "Pro", monthly: 599 }, { id: `st:${second.id}`, status: "active", account_id: "org_b", plan: "Pro", monthly: 1000 },
      { id: `st:${third.id}`, status: "ended", account_id: "org_c", plan: "Basic", monthly: 299 }, { id: `st:${fourth.id}`, status: "trial", account_id: "org_d", plan: "Pro", monthly: 599 }]);
    expect(await stripeState("s1")).toMatchObject({ stage: null, error: null, payments: 17, subscriptions: 3, currencies: ["SEK"], counts: { customers: 4, subscriptions: 5, checkouts: 1, charges: 18, refunds: 2 } });

    // Nothing about a person is kept, and reading it all again changes nothing.
    const all = async () => JSON.stringify([await sql("select ts, name, account_id, props, revenue, dedupe_key from frondsight.events order by dedupe_key"), await sql("select * from frondsight.subscriptions order by id"), await sql("select * from frondsight.subscription_changes order by subscription_id, at"), await sql("select id, props from frondsight.accounts order by id")]), before = await all();
    expect(before + JSON.stringify(await sql("select * from frondsight.stripe_connections"))).not.toMatch(/anna|svensson/i);
    await sql("update frondsight.stripe_connections set stage = 'customers', counts = '{}'");
    await read();
    expect(await all()).toBe(before);
  });

  it("finds a first payment after a trial that was for a part of a month", async () => {
    await makeSite(); product("prod_basic", "Basic"); const plan = price(29900, { product: "prod_basic" }), trial = { trial_start: seconds("2026-11-28"), trial_end: seconds("2026-12-12") };
    const [late, left] = [{ status: "past_due" }, { status: "canceled", canceled_at: seconds("2026-12-18"), ended_at: seconds("2026-12-18") }].map(more => {
      const buyer = shop.add("/v1/customers", customer("2026-11-28")), sub = shop.add("/v1/subscriptions", subscription(buyer, [[plan]], "2026-11-28", { ...trial, ...more }));
      shop.add("/v1/invoices", invoice(sub, [{ amount: 0, from: "2026-11-28", to: "2026-12-12", price: plan }], { billing_reason: "subscription_create" }), invoice(sub, [{ amount: 1200, from: "2026-12-12", to: "2026-12-20", price: plan, proration: true }], { billing_reason: "subscription_update" }));
      return sub;
    });
    await connect(); await read(); const won = [`2026-11-28 trial_started {"plan":"Basic","interval":"month"}`, `2026-12-12 subscription_started {"plan":"Basic","trial":true,"monthly":299,"interval":"month"}`];
    expect(await told(late.id)).toEqual(won); expect(await told(left.id)).toEqual([...won, `2026-12-18 subscription_canceled {"plan":"Basic"}`, `2026-12-18 subscription_ended {"plan":"Basic","before":299}`]);
    // Read once more, none of it is written anew.
    const ids = () => sql("select id, dedupe_key from frondsight.events order by id"), before = await ids(); await sql("update frondsight.stripe_connections set stage = 'customers', counts = '{}'"); await read(); expect(await ids()).toEqual(before);
  });

  it("goes on where it stopped, and starts a list again when its last entry is gone", async () => {
    await makeSite();
    for (let day = 1; day <= 250; day++) shop.add("/v1/charges", charge(1000 + day, new Date(NOW.getTime() - day * DAY).toISOString()));
    await connect();
    shop.trouble.push(500, 429);
    shop.before = path => { if (path === "/v1/charges" && shop.asked.filter(item => item.startsWith("/v1/charges")).length === 2) shop.trouble.push(...Array(5).fill(503)); };
    expect(await read()).toEqual({ error: "Try again later" });
    expect(await stripeState("s1")).toMatchObject({ stage: "charges", counts: { charges: 100 }, error: "Try again later" });
    shop.before = undefined; shop.asked = [];
    expect(await read({ forMs: -1 })).toEqual({ more: true });
    expect(shop.asked).toHaveLength(1);
    expect(shop.asked[0]).toContain("starting_after=ch_");
    // The charge it would go on from no longer exists.
    const { after_id: last } = (await sql("select after_id from frondsight.stripe_connections"))[0];
    shop.lists.set("/v1/charges", shop.lists.get("/v1/charges")!.filter(item => item.id !== last));
    expect(await read()).toEqual({ more: false });
    expect((await sql("select count(*) as n, sum(revenue) as total from frondsight.events"))[0]).toEqual({ n: 250, total: (250 * 1000 + 250 * 251 / 2) / 100 });
  });

  it("goes on after the last thing that has a name, and then tells Postgres how much there is", async () => {
    await makeSite(); await connect(); const looked = async () => (await sql("select analyze_count::int as n from pg_stat_user_tables where schemaname = 'frondsight' and relname = 'stripe_customers'"))[0].n as number, before = await looked(), [one, two] = [customer("2026-01-02"), customer("2026-01-01")]; shop.add("/v1/customers", one, two);
    shop.before = path => { if (path !== "/v1/customers") return; shop.before = undefined; shop.trouble.push({ status: 200, text: JSON.stringify({ object: "list", has_more: true, data: [one, { ...two, id: null }, 7] }) }); }; expect(await read()).toEqual({ more: false });
    expect(shop.asked.slice(0, 3)).toEqual(["/v1/products?limit=100&active=true", "/v1/customers?limit=100", `/v1/customers?limit=100&starting_after=${one.id}`]); await vi.waitFor(async () => expect(await looked()).toBeGreaterThan(before));
  });

  it("counts an invoice that was paid in two parts, and one that was paid outside Stripe", async () => {
    await makeSite(); const buyer = shop.add("/v1/customers", customer("2026-10-01", { account_id: "org_a" })), plan = price(100000), sub = shop.add("/v1/subscriptions", subscription(buyer, [[plan]], "2026-10-01"));
    const parts = invoice(sub, [{ amount: 100000, from: "2026-10-01", to: "2026-11-01", price: plan }], { payment: "pi_part1", paid_at: "2026-10-20" }), [one] = parts.payments.data;
    one.amount_paid = 40000; one.status_transitions.paid_at = seconds("2026-10-05");
    parts.payments.data.unshift({ ...one, id: "inpay_2", amount_paid: 60000, payment: { type: "payment_intent", payment_intent: "pi_part2" }, status_transitions: { canceled_at: null, paid_at: seconds("2026-10-20") } });
    const outside = invoice(sub, [{ amount: 100000, from: "2026-11-01", to: "2026-12-01", price: plan }], { paid_at: "2026-11-15" });
    outside.payments.data[0].payment = { type: "payment_record", payment_record: "pr_1" };
    shop.add("/v1/invoices", parts, outside);
    shop.add("/v1/charges", charge(40000, "2026-10-05", { customer: buyer.id, payment_intent: "pi_part1" }), charge(60000, "2026-10-20", { customer: buyer.id, payment_intent: "pi_part2" }));
    // A webhook told about the first one before, in one sum.
    await recordStripe(await makeSiteAgain(), { ...event("invoice.paid", { ...parts, payments: undefined }, "2026-10-20") });
    await connect(); await read();
    expect(await money()).toEqual(["2026-10-05 invoice_paid 400 org_a", "2026-10-20 invoice_paid 600 org_a", "2026-11-15 invoice_paid 1000 org_a"]);
    expect(await worth(sub.id)).toEqual(["2026-10-01 1000 null bill"]);
  });

  it("counts all of an invoice that names only some of its payments, as Stripe does after the first ten", async () => {
    await makeSite(); const buyer = shop.add("/v1/customers", customer("2026-10-01", { account_id: "org_a" })), plan = price(100000), sub = shop.add("/v1/subscriptions", subscription(buyer, [[plan]], "2026-10-01"));
    const bill = shop.add("/v1/invoices", invoice(sub, [{ amount: 100000, from: "2026-10-01", to: "2026-11-01", price: plan }], { payment: "pi_part1", paid_at: "2026-10-20" })), [one] = bill.payments.data, part = (name: string, amount: number, day: string) => ({ ...one, id: `inpay_${name}`, amount_paid: amount, payment: { type: "payment_intent", payment_intent: `pi_${name}` }, status_transitions: { canceled_at: null, paid_at: seconds(day) } });
    bill.payments.data = [part("part2", 35000, "2026-10-20"), part("part1", 40000, "2026-10-05")]; await connect(); await read();
    // Nobody says when the rest came in, so it stands with the first of them.
    expect(await money()).toEqual(["2026-10-05 invoice_paid 650 org_a", "2026-10-20 invoice_paid 350 org_a"]);
  });
});

describe("what is new", () => {
  /** One paying customer, read in full. */
  async function begin() {
    const site = await makeSite(); product("prod_basic", "Basic"); product("prod_pro", "Pro");
    const plans = { basic: price(29900, { product: "prod_basic" }), pro: price(59900, { product: "prod_pro" }) }, buyer = shop.add("/v1/customers", customer("2026-11-01", { account_id: "org_a" })), sub = shop.add("/v1/subscriptions", subscription(buyer, [[plans.basic]], "2026-11-01"));
    bills(sub, "2026-11-01", () => 29900);
    await connect(); await read(); shop.asked = [];
    return { site, buyer, sub, plans };
  }
  const later = (minutes: number) => vi.setSystemTime(new Date(Date.now() + minutes * MINUTE));

  it("asks one question when nothing happened, and only when half an hour has passed", async () => {
    await begin();
    expect(await stripeDue("s1")).toBe(false);
    await sql("update frondsight.stripe_connections set asked_at = now() - interval '29 minutes 30 seconds'");
    expect(await stripeDue("s1")).toBe(true);
    later(30);
    expect(await read()).toEqual({ more: false });
    expect(shop.asked).toHaveLength(1);
    expect(shop.asked[0]).toMatch(/^\/v1\/events\?limit=100&types\[\]=/);
  });

  it("follows an upgrade, a renewal, a cancellation and the end, each at its own time", async () => {
    const { sub, plans } = await begin(), was = structuredClone(sub);
    later(20); sub.items.data[0].price = plans.pro;
    shop.add("/v1/events", event("customer.subscription.updated", sub, ago(5 * MINUTE), { items: was.items }), event("customer.subscription.updated", sub, ago(MINUTE), { metadata: { note: "x" } }));
    later(10); await read();
    expect(await told(sub.id)).toEqual([`2026-11-01 subscription_started {"plan":"Basic","monthly":299,"interval":"month"}`, `2026-12-22 subscription_upgraded {"plan":"Pro","before":299,"monthly":599,"interval":"month"}`]);
    expect((await sql("select at from frondsight.subscription_changes order by at desc limit 1"))[0].at).toEqual(new Date("2026-12-22T12:15:00Z"));

    // A renewal changes nothing but dates, so the subscription is not asked for again. Its bill is.
    later(10 * 24 * 60); shop.asked = [];
    const renewed = invoice(sub, [{ amount: 59900, from: "2027-01-01", to: "2027-02-01", price: plans.pro }]);
    shop.add("/v1/invoices", renewed); shop.add("/v1/events", event("customer.subscription.updated", sub, "2027-01-01T00:00:00Z", { items: { data: [{ ...sub.items.data[0], current_period_end: 1 }] }, latest_invoice: "in_x" }), event("invoice.paid", renewed, "2027-01-01T01:00:00Z"));
    shop.add("/v1/events", event("charge.succeeded", charge(59900, "2027-01-01T01:00:00Z", { customer: sub.customer, payment_intent: renewed.payments.data[0].payment.payment_intent }), "2027-01-01T01:00:00Z"));
    await read();
    expect(shop.asked.filter(path => path.startsWith("/v1/subscriptions"))).toEqual([]);
    expect((await money()).slice(-1)).toEqual(["2027-01-01 invoice_paid 599 org_a"]);

    // They say no, change their mind, say no again, and it ends when the month is over.
    const change = (values: any, type = "customer.subscription.updated") => { const before = Object.fromEntries(Object.keys(values).map(key => [key, sub[key]])); Object.assign(sub, values); shop.add("/v1/events", event(type, sub, new Date(), before)); };
    later(60); change({ cancel_at_period_end: true, cancel_at: seconds("2027-02-01"), canceled_at: seconds(new Date()) }); later(30); await read();
    expect((await worth(sub.id)).at(-1)).toBe("2027-02-01 0 Pro planned");
    expect((await told(sub.id)).at(-1)).toBe(`2027-01-01 subscription_canceled {"plan":"Pro"}`);
    later(60); change({ cancel_at_period_end: false, cancel_at: null, canceled_at: null }); later(30); await read();
    expect((await worth(sub.id)).at(-1)).toBe("2026-12-22 599 Pro seen");
    // The day on which they said no stays, and so does the one on which they changed their mind.
    expect((await told(sub.id)).slice(2)).toEqual([`2027-01-01 subscription_canceled {"plan":"Pro"}`, `2027-01-01 subscription_kept {"plan":"Pro"}`]);
    later(60); change({ cancel_at_period_end: true, cancel_at: seconds("2027-02-01"), canceled_at: seconds(new Date()) }); later(30); await read();
    vi.setSystemTime(new Date("2027-02-01T00:20:00Z")); change({ status: "canceled", ended_at: seconds("2027-02-01T00:00:10Z") }, "customer.subscription.deleted"); later(30); await read();
    expect((await told(sub.id)).slice(2).map(line => line.split(" ")[1])).toEqual(["subscription_canceled", "subscription_kept", "subscription_canceled", "subscription_ended"]);
    expect((await told(sub.id)).at(-1)).toBe(`2027-02-01 subscription_ended {"plan":"Pro","before":599}`);
    expect(await sql("select status, ends_at, ended_at from frondsight.subscriptions")).toEqual([{ status: "ended", ends_at: new Date("2027-02-01T00:00:00Z"), ended_at: new Date("2027-02-01T00:00:10Z") }]);
  });

  it("gives free time to somebody who pays, and calls that no trial", async () => {
    const { sub } = await begin(), change = (values: any) => { const before = Object.fromEntries(Object.keys(values).map(key => [key, sub[key]])); Object.assign(sub, values); shop.add("/v1/events", event("customer.subscription.updated", sub, new Date(), before)); };
    const began = `2026-11-01 subscription_started {"plan":"Basic","monthly":299,"interval":"month"}`, stops = `2026-12-22 subscription_ended {"plan":"Basic","before":299}`;
    later(60); change({ status: "trialing", trial_start: seconds(new Date()), trial_end: seconds("2027-01-21") }); later(30); await read();
    expect(await worth(sub.id)).toEqual(["2026-11-01 299 Basic bill", "2026-12-22 0 Basic seen"]);
    expect(await told(sub.id)).toEqual([began, stops]);
    vi.setSystemTime(new Date("2027-01-21T00:10:00Z")); change({ status: "active" }); later(5); await read(); expect(await told(sub.id)).toEqual([began, stops]);
    const paid = invoice(sub, [{ amount: 29900, from: "2027-01-21", to: "2027-02-21", price: sub.items.data[0].price }], { paid_at: "2027-01-21T01:00:00Z" }); shop.add("/v1/invoices", paid); shop.add("/v1/events", event("invoice.paid", paid, "2027-01-21T01:00:00Z"));
    vi.setSystemTime(new Date("2027-01-21T01:30:00Z")); await read(); expect(await told(sub.id)).toEqual([began, stops, `2027-01-21 subscription_resumed {"plan":"Basic","monthly":299,"interval":"month"}`]);
  });

  it("takes no fee that goes back on the last day of a trial for its first payment", async () => {
    const { plans } = await begin(), buyer = customer("2026-12-08", { account_id: "org_t" }), trial = { trial_start: seconds("2026-12-08"), trial_end: seconds("2026-12-22T11:00:00Z") }, sub = subscription(buyer, [[plans.basic]], "2026-12-08", trial);
    const fee = invoice(sub, [{ amount: 1000, from: "2026-12-08", to: "2026-12-08", price: plans.basic, fee: true }], { billing_reason: "subscription_create" }), pays = charge(1000, "2026-12-08", { customer: buyer.id, payment_intent: fee.payments.data[0].payment.payment_intent, amount_refunded: 1000 }), back = refund(pays, 1000, "2026-12-22T09:00:00Z");
    later(30); shop.add("/v1/customers", buyer); shop.add("/v1/subscriptions", sub); shop.add("/v1/invoices", fee); shop.add("/v1/charges", pays); shop.add("/v1/refunds", back);
    shop.add("/v1/events", event("customer.created", buyer, ago(9 * MINUTE)), event("customer.subscription.updated", sub, ago(8 * MINUTE), { status: "trialing" }), event("invoice.paid", fee, ago(7 * MINUTE)), event("charge.refunded", pays, ago(6 * MINUTE), { amount_refunded: 0 }), event("refund.created", back, ago(6 * MINUTE)));
    await read(); expect((await money()).slice(-2)).toEqual(["2026-12-08 invoice_paid 10 org_t", "2026-12-22 refund -10 org_t"]);
    later(60); Object.assign(sub, { status: "past_due" }); shop.add("/v1/events", event("customer.subscription.updated", sub, ago(MINUTE), { status: "active" })); await read();
    expect(await told(sub.id)).toEqual([`2026-12-08 trial_started {"plan":"Basic","interval":"month"}`]);
  });

  it("goes by the last of two things that were said about the same customer or plan", async () => {
    const { buyer, sub, plans } = await begin(), was = structuredClone(sub), between = structuredClone(sub);
    later(20); between.items.data[0].quantity = 3; sub.items.data[0].price = plans.pro; buyer.metadata = { account_id: "org_c" };
    shop.add("/v1/events", event("customer.updated", { ...buyer, metadata: { account_id: "org_b" } }, ago(9 * MINUTE)), event("customer.updated", buyer, ago(8 * MINUTE)), event("customer.subscription.updated", between, ago(7 * MINUTE), { items: was.items }), event("customer.subscription.updated", sub, ago(5 * MINUTE), { items: between.items }));
    await read();
    expect(await money()).toEqual(["2026-11-01 invoice_paid 299 org_c", "2026-12-01 invoice_paid 299 org_c"]);
    expect((await sql("select at, monthly from frondsight.subscription_changes order by at desc limit 1"))[0]).toEqual({ at: new Date("2026-12-22T12:15:00Z"), monthly: 599 });
  });

  it("puts a payment right when its invoice turns up later, and follows refunds", async () => {
    const { buyer, sub, plans } = await begin();
    const paid = invoice(sub, [{ amount: 29900, from: "2026-12-22", to: "2027-01-22", price: plans.basic }], { paid_at: new Date().toISOString() }), pays = charge(29900, new Date().toISOString(), { customer: buyer.id, payment_intent: paid.payments.data[0].payment.payment_intent });
    shop.add("/v1/charges", pays); shop.add("/v1/events", event("charge.succeeded", pays, new Date()));
    later(30); await read();
    expect((await money()).slice(-1)).toEqual(["2026-12-22 payment_received 299 org_a"]);
    shop.add("/v1/invoices", paid); shop.add("/v1/events", event("invoice.paid", paid, new Date()));
    later(30); await read();
    expect((await money()).slice(-1)).toEqual(["2026-12-22 invoice_paid 299 org_a"]);

    const back = shop.add("/v1/refunds", refund(pays, 10000, new Date().toISOString()));
    shop.add("/v1/events", event("charge.refunded", { ...pays, amount_refunded: 10000 }, new Date(), { amount_refunded: 0 }), event("refund.created", back, new Date()));
    later(30); await read();
    expect((await money()).filter(line => line.includes("refund"))).toEqual(["2026-12-22 refund -100 org_a"]);
    back.status = "failed"; shop.add("/v1/events", event("refund.failed", back, new Date()));
    later(30); await read();
    expect((await money()).filter(line => line.includes("refund"))).toEqual([]);
  });

  it("counts nothing twice when a webhook tells the same", async () => {
    const { site, buyer } = await begin(), pays = shop.add("/v1/charges", charge(50000, new Date().toISOString(), { customer: buyer.id }));
    const buys = shop.add("/v1/checkout/sessions", session(new Date().toISOString(), { amount_total: 50000, customer: buyer.id, payment_intent: pays.payment_intent })), completed = event("checkout.session.completed", buys, new Date()), half = { ...pays, amount_refunded: 20000 };
    const refunds = [event("charge.refunded", half, new Date(), { amount_refunded: 0 }), event("charge.refunded", { ...pays, amount_refunded: 30000 }, new Date(), { amount_refunded: 20000 })];
    shop.add("/v1/refunds", refund(pays, 20000, new Date().toISOString()), refund(pays, 10000, new Date().toISOString()));
    shop.add("/v1/events", completed, event("charge.succeeded", pays, new Date()), ...refunds);
    const total = async () => (await sql("select sum(revenue) as total, count(*) as n from frondsight.events where ts > $1 and revenue is not null", [new Date(NOW.getTime() - MINUTE)]))[0];
    // The webhook is first with one half, the key reads everything, and then the webhook sends the rest late and once more.
    await recordStripe(site, completed); await recordStripe(site, refunds[0]);
    expect(await total()).toEqual({ total: 300, n: 2 });
    later(30); await read();
    expect(await total()).toEqual({ total: 200, n: 3 });
    for (const late of [...refunds, completed]) await recordStripe(site, late);
    expect(await total()).toEqual({ total: 200, n: 3 });
  });

  it("changes what all plans are worth when their customer gets a lasting discount", async () => {
    const { buyer, sub } = await begin();
    shop.coupons.set("co_1", { id: "co_1", object: "coupon", duration: "forever", percent_off: 20, amount_off: null, currency: null });
    buyer.discount = { id: "di_1", object: "discount", end: null, source: { type: "coupon", coupon: "co_1" } };
    shop.add("/v1/events", event("customer.updated", buyer, new Date(), { discount: null }));
    later(30); await read();
    expect((await worth(sub.id)).at(-1)).toBe("2026-12-22 239.2 Basic seen");
  });

  it("reads everything again after a long break, because Stripe forgets what happened", async () => {
    const { sub, plans } = await begin(), was = structuredClone(sub);
    // Forty days without a connection to Stripe. The upgrade in that time is too old to be told as an event.
    later(5 * 24 * 60); const day = new Date(); later(35 * 24 * 60);
    sub.items.data[0].price = plans.pro;
    shop.add("/v1/events", event("customer.subscription.updated", sub, day, { items: was.items }));
    shop.add("/v1/invoices", invoice(sub, [{ amount: 59900, from: "2027-01-01", to: "2027-02-01", price: plans.pro }]));
    expect(await read()).toEqual({ more: false });
    expect(shop.asked.some(path => path.startsWith("/v1/invoices?") && path.includes("created[gte]="))).toBe(true);
    expect(await worth(sub.id)).toEqual(["2026-11-01 299 Basic bill", "2027-01-01 599 Pro bill"]);
    // A shorter one is made up for with events, a few hours at a time.
    later(3 * 24 * 60); shop.asked = [];
    const late = charge(1000, ago(60 * MINUTE).toISOString()); shop.add("/v1/events", event("charge.succeeded", late, ago(60 * MINUTE)));
    await read();
    expect(shop.asked).toHaveLength(12);
    expect((await money()).at(-1)).toMatch(/payment_received 10 null/);
  });

  it("goes by Stripe's clock and not by its own", async () => {
    // This server believes that it is two hours later than it is.
    shop.ahead = -120 * MINUTE; await begin(); later(30); await read();
    const real = () => new Date(Date.now() - 120 * MINUTE);
    later(20); const pays = charge(1000, real().toISOString()); shop.add("/v1/events", event("charge.succeeded", pays, real()));
    later(10); await read();
    expect((await money()).filter(line => line.includes("payment_received"))).toHaveLength(1);
    // A few hours end just before now, where something can still turn up late. By its own clock that would be long ago.
    later(365); await read(); const late = new Date(real().getTime() - 7 * MINUTE); shop.add("/v1/events", event("charge.succeeded", charge(2000, late.toISOString()), late));
    later(30); await read();
    expect((await money()).filter(line => line.includes("payment_received"))).toHaveLength(2);
  });

  it("hears of everything up to now, however much it is", async () => {
    await begin(); shop.trouble.push({ status: 200, text: JSON.stringify({ data: [], note: "x".repeat(33e6) }) }); expect(await read()).toEqual({ more: false }); later(30);
    for (let index = 0; index < 620; index++) { const at = ago(index * 500); shop.add("/v1/events", event("charge.succeeded", charge(1000, at.toISOString()), at)); }
    expect(await read()).toEqual({ more: false });
    expect((await money()).filter(line => line.includes("payment_received"))).toHaveLength(620);
  });

  it("finds the account by any id that is known here, and by the visit before a purchase", async () => {
    const site = await begin().then(() => makeSiteAgain()), hit = (k: string, url: string) => recordBrowserHit(site, { n: "$pageview", u: url, k, r: "https://www.google.com" }, from("9.9.9.9"), new Date());
    await recordIdentify(site, { accountId: "8c2f3b1e-workspace", userId: "user-4711-abcdef" });
    const [one, two, three] = [customer("2026-12-22", { workspace: "8c2f3b1e-workspace" }), customer("2026-12-22", { supabase_uuid: "user-4711-abcdef", plan: "pro" }), customer("2026-12-22", { seats: "12", note: "nobody-we-know" })];
    for (const buyer of [one, two, three]) shop.add("/v1/events", event("customer.created", shop.add("/v1/customers", buyer), new Date()));
    await hit("abcdefgh-9", "https://shop.se/pricing");
    const pays = charge(9900, new Date().toISOString());
    shop.add("/v1/events", event("checkout.session.completed", session(new Date().toISOString(), { amount_total: 9900, payment_intent: pays.payment_intent, client_reference_id: "fs_visit_abcdefgh-9" }), new Date()));
    later(30); await read();
    expect(await sql("select customer_id, account_id from frondsight.stripe_customers where account_id <> 'org_a' order by customer_id")).toEqual([{ customer_id: one.id, account_id: "8c2f3b1e-workspace" }, { customer_id: two.id, account_id: "8c2f3b1e-workspace" }]);
    expect((await sql("select a.channel, e.revenue from frondsight.events e join frondsight.accounts a on a.id = e.account_id where e.name = 'checkout_paid'"))).toEqual([{ channel: "Organic search", revenue: 99 }]);
  });
});

it("is about money, so a customer who only pays still counts as quiet", async () => {
  vi.setSystemTime(Date.now()); vi.useRealTimers();
  const site = await makeSite(), past = (days: number) => ago(days * DAY).toISOString(), buyer = shop.add("/v1/customers", customer(past(400), { account_id: "org_a" })), plan = price(10000), sub = shop.add("/v1/subscriptions", subscription(buyer, [[plan]], past(400)));
  shop.add("/v1/invoices", ...[400, 31, 1].map(days => invoice(sub, [{ amount: 10000, from: past(days), to: past(days - 30), price: plan }])));
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id) values ('s1', $1, 'call', 'server', 'org_a')", [past(20)]);
  await connect(); await read();
  expect(await countMatches("s1", { kind: "quiet", config: { event: "any", days: 7 } })).toBe(1);
  expect(await countMatches("s1", { kind: "quiet", config: { event: "any", days: 25 } })).toBe(0);
  expect((await productTotals(site, ago(7 * DAY), new Date())).active).toBe(0);
  expect((await accountDetail(site, "org_a"))!.account).toMatchObject({ events: 1, activeDays: 1, revenue: 300 });
  expect((await retention(site, { entity: "account", period: "month", cohorts: 3, start: "first", back: "any", mode: "on" })).total).toBe(1);
  // What is kept for a year only is about people. The history of the money stays.
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id) values ('s1', $1, 'call', 'server', 'org_a')", [past(390)]);
  expect(await dropOldData({ id: "s1", retention_months: 12 })).toBe(1);
  expect((await sql("select count(*) as n from frondsight.events where name in ('subscription_started', 'invoice_paid')"))[0].n).toBe(4);
});

describe("the key", () => {
  it("stops being used the moment it is taken away, and payments stay", async () => {
    await makeSite(); const buyer = shop.add("/v1/customers", customer("2026-01-01", { account_id: "org_a" })), plan = price(10000);
    for (let index = 0; index < 5; index++) shop.add("/v1/subscriptions", subscription(buyer, [[plan]], `2026-02-0${index + 1}`));
    bills(shop.lists.get("/v1/subscriptions")![0], "2026-10-01", () => 10000);
    await connect(); await read();
    expect(await sql("select count(*) as n from frondsight.subscriptions")).toEqual([{ n: 5 }]);
    await disconnectStripe("s1");
    expect(await stripeState("s1")).toBeUndefined();
    expect(await sql("select count(*) as n from frondsight.subscriptions")).toEqual([{ n: 0 }]);
    expect(await sql("select name, count(*) as n from frondsight.events group by name")).toEqual([{ name: "invoice_paid", n: 3 }]);
    expect(await read()).toEqual({ skipped: true });

    // Taken away while the subscriptions are being read.
    await connect(); shop.before = path => (path === "/v1/checkout/sessions" ? disconnectStripe("s1") : undefined);
    expect(await read()).toEqual({ skipped: true });
    expect(await sql("select count(*) as n from frondsight.subscriptions")).toEqual([{ n: 0 }]);
  });

  it("goes on with a new key for the same account, and starts anew with another one", async () => {
    await makeSite(); const buyer = shop.add("/v1/customers", customer("2026-01-01", { account_id: "org_a" })); bills(shop.add("/v1/subscriptions", subscription(buyer, [[price(10000)]], "2026-10-01")), "2026-10-01", () => 10000);
    await connect(); await read();
    await connect("rk_live_another1234567890");
    expect(await stripeState("s1")).toMatchObject({ stage: null });
    await read(); expect(shop.asked).toHaveLength(1);
    shop.lists.set("/v1/invoices", []);
    expect(await connectStripe("s1", KEY, quick)).toEqual({ others: 3, mixes: false }); expect(await stripeState("s1")).toMatchObject({ stage: null });
    await connectStripe("s1", KEY, quick, "keep");
    expect(await stripeState("s1")).toMatchObject({ stage: "customers", counts: {}, payments: 3 });
  });

  it("says what is wrong, never repeats the key, and works again by itself", async () => {
    await makeSite(); await connect(); await read();
    shop.keys.delete(KEY);
    expect((await read()).error).toMatch(/does not know this key any more/);
    shop.keys.add(KEY); shop.denied.add("event_read");
    expect(await read()).toEqual({ error: "The key may not read Events. Set that to Read in Stripe, on the page of the key." });
    expect(await stripeState("s1")).toMatchObject({ error: "The key may not read Events. Set that to Read in Stripe, on the page of the key." });
    shop.denied.clear();
    expect(await read()).toEqual({ more: false });
    expect(await stripeState("s1")).toMatchObject({ error: null });
    process.env.STRIPE_API_URL = "http://127.0.0.1:9";
    expect((await read()).error).toMatch(/could not be reached/);
    const mirror = stripeClient(KEY, async () => {});
    await expect(mirror.get("/v1/nothing")).rejects.toBeInstanceOf(StripeProblem);
  });

  it("does not bring back a customer who was erased", async () => {
    await makeSite(); const buyer = shop.add("/v1/customers", customer("2026-01-01", { account_id: "org_a" })), sub = shop.add("/v1/subscriptions", subscription(buyer, [[price(10000)]], "2026-10-01")); bills(sub, "2026-10-01", () => 10000);
    await connect(); await read();
    expect((await eraseAccount("s1", "org_a")).found).toBe(true);
    for (const table of ["events", "accounts", "subscriptions", "subscription_changes", "stripe_customers"]) expect((await sql(`select count(*) as n from frondsight.${table}`))[0].n, table).toBe(0);
    await sql("update frondsight.stripe_connections set stage = 'customers'"); await read();
    for (const table of ["events", "accounts", "subscriptions", "subscription_changes", "stripe_customers"]) expect((await sql(`select count(*) as n from frondsight.${table}`))[0].n, table).toBe(0);
  });
});
const makeSiteAgain = async () => (await import("../lib/core/sites.ts")).siteById("s1", true).then(site => site!);
