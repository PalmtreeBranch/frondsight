import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { from, insert, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { Browser } from "./signed-in.ts";
import { charge, customer, event, FakeStripe, refund, session } from "./fake-stripe.ts";
import { DELETE, POST } from "../app/api/v1/payments/route.ts";
import { DELETE as dropSub, POST as sendSubs } from "../app/api/v1/subscriptions/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { POST as sendEvents } from "../app/api/v1/events/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { siteById } from "../lib/core/sites.ts";
import { eraseAccount } from "../lib/ingest/erase.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { removalOf, removeSome } from "../lib/ingest/remove.ts";
import { countAgain, dropPayment, ignoredOf } from "../lib/payments/drop.ts";
import { save } from "../lib/payments/keep.ts";
import { recordPayments } from "../lib/payments/server.ts";
import type { Payment, Told } from "../lib/payments/types.ts";
import { countBoth, countOnce, lookTwice } from "../lib/payments/twice.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { moneyTotals } from "../lib/query/attribution.ts";
import { resolveRange } from "../lib/query/range.ts";

/* Payments and subscriptions from somebody's own server, in our words and in those of DataFast, and taking payments out again. */
afterAll(stop);
let key = "", browser: Browser;
beforeEach(async () => { await reset(); await makeSite("s1", { currency: "USD" }); browser = new Browser(); key = (await createKey("s1", "server", "write")); await sql("update frondsight.api_keys set rights = '{send,delete}'"); });

const ask = async (route: (request: Request, more?: any) => Promise<Response>, method: string, body?: unknown, query = "", more?: unknown) => {
  const answer = await browser.run(() => route(new Request(`http://localhost/api${query}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }), more));
  return { status: answer.status, ...await answer.json() } as Record<string, any>;
};
const pay = (body: unknown) => ask(POST, "POST", body), subs = (body: unknown) => ask(sendSubs, "POST", body), drop = (query: string) => ask(DELETE, "DELETE", undefined, `?${query}`);
const rows = () => sql<Record<string, any>>("select dedupe_key as key, name, account_id as account, coalesce(was, revenue)::float8 as amount, coalesce(was_currency, currency) as currency, revenue::float8 as counts, props from frondsight.events where source <> 'browser' order by id");
const total = async () => (await sql<{ sum: number }>("select coalesce(sum(revenue), 0)::float8 as sum from frondsight.events"))[0].sum;
const site = async () => (await siteById("s1", true))!, signal = new AbortController().signal;
const visit = async (id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee") => { await recordBrowserHit(await site(), { n: "$pageview", u: "https://example.com/pricing", us: "news", r: "", k: id } as any, from("5.6.7.8", UA)); return `fs_visit_${id}`; };

describe("a payment", () => {
  it("counts as DataFast's callers send it, once, and without who bought", async () => {
    const theirs = { amount: 29.99, currency: "USD", transaction_id: "payment_456", datafast_visitor_id: "3cffadf0-23f8-4ed1-856c-ff8a5a5e59bb", email: "jo@example.com", name: "Jo Doe", customer_id: "customer_1", renewal: false, refunded: false, timestamp: "2026-05-04T10:00:00Z" };
    expect(await pay(theirs)).toMatchObject({ status: 200, accepted: 1, duplicates: 0, ignored: ["email", "name", "datafast_visitor_id"], errors: [], hint: "Send frondsight.visit as visit, and this payment has a source." });
    expect(await pay(theirs)).toMatchObject({ status: 200, accepted: 0, duplicates: 1 });
    expect(await rows()).toMatchObject([{ key: "s:payment_456", name: "payment_received", account: "customer_customer_1", amount: 29.99 }]);
    // The same call with refunded: true is the refund of it.
    expect(await pay({ ...theirs, refunded: true })).toMatchObject({ accepted: 1 }); expect(await pay({ ...theirs, refunded: true })).toMatchObject({ duplicates: 1 }); expect(await total()).toBe(0);
    expect(JSON.stringify(await sql("select * from frondsight.events")) + JSON.stringify(await sql("select * from frondsight.accounts"))).not.toMatch(/jo@|Jo Doe|3cffadf0/);
  });
  it("needs nobody, and belongs to the visit when there is one", async () => {
    const id = await visit();
    expect(await pay({ payments: [{ id: 1, amount: "49.00" }, { id: 2, amount: 10, visit: id }, { id: 3, amount: 5, visit: "fs_visit_00000000-0000-4000-8000-000000000000" }, { id: 4, amount: 7, accountId: "acme", userId: "u1", customer: "77", renewal: true, plan: "Pro" }] })).toMatchObject({ status: 200, accepted: 4, unknownVisits: 1 });
    const [nobody, guest, stranger, known] = await rows();
    expect(nobody.account).toBeNull(); expect(guest.account).toBe("buyer_aaaaaaaabbbb"); expect(stranger.account).toMatch(/^buyer_/); expect(known).toMatchObject({ account: "acme", props: { reason: "renewal", plan: "Pro", customer: "customer_77" } });
    expect((await sql("select utm_source from frondsight.accounts where id = 'buyer_aaaaaaaabbbb'"))[0].utm_source).toBe("news");
    // From here on the number stands for the account.
    await pay({ id: 5, amount: 7, customer: 77 }); expect((await rows())[4].account).toBe("acme");
    expect(await moneyTotals(await site(), resolveRange({ days: "all" } as never, "UTC"))).toMatchObject({ revenue: 78 });
  });
  it("says for each one what is wrong, and takes the others", async () => {
    const many = Array.from({ length: 100 }, (_, i): Record<string, unknown> => ({ id: `p${i}`, amount: 1 }));
    Object.assign(many[3], { amount: "29,90" }); Object.assign(many[50], { accountId: "jo@example.com" }); Object.assign(many[99], { currency: "EURO" });
    const first = await pay(many); expect(first).toMatchObject({ status: 200, accepted: 97 });
    expect(first.errors).toEqual([{ index: 3, field: "amount", message: "amount is not a number. Send 29.9 or \"29.90\", with a point and without a currency." }, { index: 50, field: "accountId", message: expect.stringContaining("looks like an email address. Send an id of your own.") }, { index: 99, field: "currency", message: "currency must be a three letter code, such as EUR." }]);
    expect(await pay(many)).toMatchObject({ accepted: 0, duplicates: 97 });
    for (const [body, field] of [[{ amount: 1 }, "id"], [{ id: "a" }, "amount"], [{ id: "a", amount: 1, timestamp: "1999-05-01" }, "timestamp"], [{ id: "a", amount: 1, timestamp: "2099-05-01" }, "timestamp"], [{ id: "a", amount: 1, refunded: "maybe" }, "refunded"], [{ id: "a", amount: 1, of: "b" }, "of"], [{ id: "x".repeat(201), amount: 1 }, "id"], [{ id: "a", amount: 1e12 }, "amount"], [null, ""], [{ id: "a", amount: 1, props: [1] }, "props"]] as const)
      expect(await pay([body]), JSON.stringify(body)).toMatchObject({ status: 400, errors: [{ index: 0, field }], error: expect.any(String) });
    expect(await pay([...many, {}])).toMatchObject({ status: 400 }); expect(await pay("{")).toMatchObject({ status: 400 }); expect(await pay([])).toMatchObject({ status: 400 }); expect(await pay(`{"id":"a","amount":1,"props":{"x":"${"y".repeat(1_000_000)}"}}`)).toMatchObject({ status: 413 });
    await sql("update frondsight.api_keys set rights = '{erase}'"); expect((await pay({ id: "z", amount: 1 })).status).toBe(401);
  });
  it("counts once when two calls arrive together, and shares its id with an event", async () => {
    const both = await Promise.all([pay({ id: "t", amount: 5, customer: "c" }), pay({ id: "t", amount: 5, customer: "c" })]);
    expect(both.map(({ accepted }) => accepted).sort()).toEqual([0, 1]);
    expect(await ask(sendEvents, "POST", { event: "paid", id: "t", revenue: 5, accountId: "acme" })).toMatchObject({ duplicates: 1 }); expect(await total()).toBe(5);
  });
  it("is not taken for somebody who was erased", async () => {
    await pay({ id: 1, amount: 5, accountId: "acme", customer: "c" }); await eraseAccount("s1", "acme");
    expect(await pay([{ id: 2, amount: 5, accountId: "acme" }, { id: 3, amount: 5, customer: "c" }])).toMatchObject({ accepted: 0, erased: 2 }); expect(await total()).toBe(0);
  });
});

describe("a refund", () => {
  it("takes what its payment has, all that is left or a part, and never more", async () => {
    await pay({ id: "1042", amount: 50, currency: "EUR", accountId: "acme", plan: "Pro", renewal: true });
    expect(await pay({ id: "r1", refunded: true, of: 1042, amount: 30 })).toMatchObject({ accepted: 1 });
    expect((await pay({ id: "r2", refunded: true, of: "1042", amount: 30 })).error).toBe("Only 20.00 of payment 1042 are left.");
    expect((await pay({ id: "r2", refunded: true, of: "1042", amount: 3, currency: "USD" })).error).toBe("Payment 1042 was in EUR. Send the refund in the same currency.");
    // Two at the same time cannot give back more than there is.
    const both = await Promise.all(["r3", "r4"].map(id => pay({ id, refunded: true, of: "1042", amount: 15 }))); expect(both.map(({ accepted }) => accepted).sort()).toEqual([0, 1]);
    expect(await pay({ id: "r5", refunded: true, of: "1042" })).toMatchObject({ accepted: 1 }); expect((await pay({ id: "r6", refunded: true, of: "1042" })).error).toBe("Nothing of payment 1042 is left.");
    const back = (await rows()).filter(({ name }) => name === "refund"); expect(back.map(({ amount }) => amount)).toEqual([-30, -15, -5]);
    for (const line of back) expect(line).toMatchObject({ account: "acme", currency: "EUR", props: { reason: "renewal", plan: "Pro", payment: "s:1042" } });
  });
  it("can arrive before its payment, and follows it then", async () => {
    expect((await pay({ id: "r0", refunded: true, of: "late" })).error).toBe("Payment late is not here yet, so amount is needed.");
    expect(await pay([{ id: "r1", refunded: true, of: "late", amount: 10 }, { id: "x", refunded: true, amount: 4 }])).toMatchObject({ accepted: 2 }); expect(await total()).toBe(-14);
    await pay([{ id: "late", amount: 10, accountId: "acme", plan: "Pro" }, { id: "x", amount: -4 }]);
    expect((await rows()).find(({ key }) => key === "s:r1")).toMatchObject({ account: "acme", props: { plan: "Pro" } }); expect(await total()).toBe(-4);
    expect(await pay({ id: "x", amount: 4 })).toMatchObject({ accepted: 1 }); expect(await total()).toBe(0);
  });
  it("in one list with its payment, whichever stands first", async () => {
    expect(await pay([{ id: "r", refunded: true, of: "p" }, { id: "p", amount: 12 }])).toMatchObject({ accepted: 2, errors: [] }); expect(await total()).toBe(0);
  });
  it("as an event has to say minus, and a renewal there is one", async () => {
    const send = (more: object) => ask(sendEvents, "POST", { event: "paid", revenue: 40, accountId: "acme", ...more });
    expect((await send({ refunded: true })).errors[0].message).toBe("Send revenue as -40, or send the refund to /api/v1/payments."); expect((await send({ props: { refunded: true } })).status).toBe(400);
    expect(await send({ revenue: -40, refunded: true })).toMatchObject({ accepted: 1 }); await send({ renewal: true }); expect((await rows())[1].props.reason).toBe("renewal");
  });
});

describe("a trial and a subscription", () => {
  it("is no payment when it is free", async () => {
    expect(await pay([{ id: 1, amount: 0, customer: "c" }, { transaction_id: "t2", is_free_trial: true, accountId: "acme" }])).toMatchObject({ accepted: 2, hint: "To see it under Trials, send it to /api/v1/subscriptions." });
    expect(await rows()).toMatchObject([{ name: "trial_started", amount: null }, { name: "trial_started", amount: null, account: "acme" }]);
    expect(await drop("transaction_id=t2")).toMatchObject({ status: 200, deleted: 1 }); expect(await rows()).toHaveLength(1);
  });
  const told = () => sql<Record<string, any>>("select name, ts, props from frondsight.events where dedupe_key like 's:sub1@%' order by ts, id");
  it("goes from a trial to its end, and the same state twice changes nothing", async () => {
    const own = { id: "sub1", accountId: "acme", plan: "Pro" };
    expect(await subs({ ...own, status: "trial", startedAt: "2026-05-01", trialEndsAt: "2026-05-15", monthly: 30, timestamp: "2026-05-01" })).toMatchObject({ status: 200, accepted: 1 });
    expect(await subs({ ...own, status: "active", amount: 360, interval: "year", timestamp: "2026-05-15T08:00:00Z" })).toMatchObject({ accepted: 1 });
    expect(await subs({ ...own, status: "active", amount: 360, interval: "year", timestamp: "2026-05-16" })).toMatchObject({ accepted: 0, duplicates: 1 });
    expect((await subs({ ...own, status: "active", monthly: 5, timestamp: "2026-05-03" })).error).toBe("This is older than what is known (16 May 2026 at 02:00). Send the latest state.");
    expect(await subs({ ...own, status: "active", monthly: 60, timestamp: "2026-06-01" })).toMatchObject({ accepted: 1 }); await subs({ ...own, status: "ended", timestamp: "2026-07-01" });
    expect((await told()).map(({ name, props }) => [name, props.monthly ?? null])).toEqual([["trial_started", null], ["subscription_started", 30], ["subscription_upgraded", 60], ["subscription_ended", null]]);
    expect((await sql("select status, source, account_id, plan from frondsight.subscriptions"))[0]).toEqual({ status: "ended", source: "server", account_id: "acme", plan: "Pro" });
    expect(await ask(dropSub, "DELETE", undefined, "?id=sub1")).toMatchObject({ status: 200 }); expect(await told()).toEqual([]); expect((await ask(dropSub, "DELETE", undefined, "?id=sub1")).status).toBe(404);
  });
  it("says what is missing, and leaves one alone that a provider tells of", async () => {
    for (const [body, field] of [[{ status: "active" }, "id"], [{ id: 1, status: "on", accountId: "a" }, "status"], [{ id: 1, status: "active", monthly: 1 }, "accountId"], [{ id: 1, status: "active", accountId: "a" }, "monthly"], [{ id: 1, status: "active", accountId: "a", amount: 5 }, "interval"], [{ id: 1, status: "active", accountId: "a", monthly: -1 }, "monthly"], [{ id: 1, status: "active", accountId: "a", monthly: 1, endsAt: "soon" }, "endsAt"]] as const)
      expect(await subs(body), JSON.stringify(body)).toMatchObject({ status: 400, errors: [{ index: 0, field }] });
    await insert("subscriptions", { site_id: "s1", id: "st:sub_1234", source: "stripe", account_id: "acme", status: "active", currency: "USD", monthly: 10, started_at: "2026-05-01", props: "{}" });
    expect((await subs({ id: "sub_1234", accountId: "acme", status: "active", monthly: 10 })).error).toBe("Stripe tells us this subscription. Nothing to send."); expect((await ask(dropSub, "DELETE", undefined, "?id=sub_1234")).status).toBe(409);
  });
});

const told = (id: string, amount: number, more: Partial<Payment> = {}): Payment => ({ id, at: new Date("2026-05-04T10:00:00Z"), amount, currency: "USD", customer: "c1", account: null, user: null, external: null, hints: [], visit: null, datafast: null, products: [], subscription: null, reason: null, period: null, test: false, ...more }) as Payment;
const polar = async (payments: Payment[], refunds: Told["refunds"] = []) => save(await site(), "polar", { payments, refunds, disputes: [], subscriptions: [], bills: [], people: [], unread: [] }, { sure: true });
describe("taking payments out", () => {
  const all = async () => { while (await removeSome("s1", signal)); };
  it("deletes one of the own server with its refunds, and counts it again when it is sent again", async () => {
    await pay([{ id: "a", amount: 20, customer: "c9" }, { id: "b", amount: 5, accountId: "acme" }, { id: "ra", refunded: true, of: "a", amount: 3 }]);
    expect(await drop("tx_id=a")).toMatchObject({ status: 200, deleted: 1 }); expect(await total()).toBe(5); expect((await sql("select id from frondsight.accounts")).map(({ id }) => id)).toEqual(["acme"]); expect(await sql("select 1 from frondsight.stripe_customers")).toEqual([]);
    // A refund that comes later takes nothing off any more.
    expect(await pay({ id: "rb", refunded: true, of: "a", amount: 3 })).toMatchObject({ erased: 1 }); expect(await total()).toBe(5);
    expect(await pay({ id: "a", amount: 20 })).toMatchObject({ accepted: 1 }); expect(await pay({ id: "rb", refunded: true, of: "a", amount: 3 })).toMatchObject({ accepted: 1 }); expect(await total()).toBe(22);
    expect(await drop("transaction_id=nobody")).toMatchObject({ status: 404 });
  });
  it("takes them by visit, account and period, in the words of DataFast too, and refuses half a period", async () => {
    const id = await visit();
    await pay([{ id: 1, amount: 1, timestamp: "2026-05-01T10:00:00Z" }, { id: 2, amount: 2, timestamp: "2026-05-02T10:00:00Z" }, { id: 3, amount: 4, visit: id }, { id: 4, amount: 8, accountId: "acme" }, { id: 5, amount: 16, accountId: "globex" }]);
    for (const query of ["", "startAt=2026-05-01T00:00:00Z", "end=2026-05-01", "source=server", "datafast_visitor_id=x"]) expect(await drop(query), query).toMatchObject({ status: 400, error: expect.any(String) });
    expect(await total()).toBe(31);
    expect(await drop("startAt=2026-05-01T00:00:00Z&endAt=2026-05-02T00:00:00Z")).toMatchObject({ status: 200, deleted: 1, amounts: { USD: 1 } }); expect(await total()).toBe(30);
    expect(await drop(`visit=${id}`)).toMatchObject({ deleted: 1 }); expect(await drop("account=acme")).toMatchObject({ deleted: 1 }); expect(await total()).toBe(18); expect(await drop("account=acme")).toMatchObject({ status: 200, deleted: 0 });
    await sql("update frondsight.api_keys set rights = '{send}'"); expect((await drop("account=globex")).status).toBe(401); expect(await total()).toBe(18);
  });
  it("stops counting what a provider tells of, also when all is read again, and brings it back to the cent", async () => {
    const refunds = [{ id: "r1", payment: "o1", at: new Date("2026-05-05T10:00:00Z"), amount: 5, currency: "USD", state: "done", customer: null, test: false }] as unknown as Told["refunds"], read = () => polar([told("o1", 30), told("o2", 7)], refunds);
    await read(); expect(await total()).toBe(32);
    const [{ id }] = await sql<{ id: string }>("select id::text from frondsight.events where dedupe_key = 'po:o1'"), [{ id: back }] = await sql<{ id: string }>("select id::text from frondsight.events where dedupe_key = 'po:r1'");
    await expect(dropPayment(await site(), { event: back })).rejects.toThrow("A refund goes together with its payment");
    expect(await dropPayment(await site(), { event: id })).toBe("ignored"); expect(await total()).toBe(7);
    await read(); await read(); expect(await total()).toBe(7); expect(await ignoredOf("s1")).toMatchObject({ n: 1, rows: [{ id, from: "Polar", amount: 30, currency: "USD", number: "o1" }] });
    expect(await countAgain(await site(), id)).toBe(true); expect(await total()).toBe(32); await read(); expect(await total()).toBe(32); expect((await ignoredOf("s1")).n).toBe(0);
  });
  it("leaves out what a person took out of the shop's own, whatever counts beside it later", async () => {
    await insert("events", { site_id: "s1", ts: "2026-05-04T10:00:00Z", name: "paid", source: "sync", revenue: 9, currency: "USD", dedupe_key: "y:main:orders:1" }); await insert("events", { site_id: "s1", ts: "2026-05-04T11:00:00Z", name: "paid", source: "sync", revenue: 1, currency: "USD", dedupe_key: "y:main:orders:2" });
    expect(await dropPayment(await site(), { id: "y:main:orders:1" })).toBe("ignored"); await countOnce(await site(), true); await countBoth(await site());
    await lookTwice(await site()); expect(await total()).toBe(1);
  });
  it("goes in steps for many, asks for the name, and leaves what comes in meanwhile", async () => {
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency, dedupe_key) select 's1', '2026-05-04T10:00:00Z'::timestamptz + i * interval '1 second', 'payment_received', 'server', 2, 'USD', 's:n' || i from generate_series(1, 2500) i"); await polar([told("o1", 30)]);
    const by = (body: object) => ask(change, "POST", body, "", { params: Promise.resolve({ name: "delete_payments" }) }), name = (await site()).name;
    expect(await by({ from: "2026-05-01", to: "2026-05-31", source: "server", dry: true })).toMatchObject({ found: "2,500 payments, USD 5,000", removing: false });
    expect((await by({ source: "server" })).error).toContain(`Write "${name}" as confirm`); expect((await by({ id: "nobody" })).status).toBe(400);
    expect(await by({ source: "server", confirm: name })).toMatchObject({ removing: true }); await pay({ id: "new", amount: 1 }); await all();
    expect(await total()).toBe(31); expect(await removalOf("s1")).toMatchObject({ of: 2500, done: 2500, over: expect.any(String) });
    expect(await drop("from=2026-05-01&to=2026-05-31")).toMatchObject({ status: 200, deleted: 1, from: ["Polar"] }); expect(await total()).toBe(1);
  });
});

it("keeps the amount apart where only the provider's count, and says so", async () => {
  await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', 'x', 'x', now())"); await sql("update frondsight.sites set own_payments = 'leave'");
  expect(await pay({ id: 1, amount: 40 })).toMatchObject({ accepted: 1, hint: "Payments from your server do not count here, because Stripe tells them." }); expect(await pay({ id: 2, refunded: true, of: 1 })).toMatchObject({ accepted: 1 });
  expect(await rows()).toMatchObject([{ amount: 40, counts: null }, { amount: -40, counts: null }]);
});
it("counts a refund in another currency by the rate of its payment", async () => {
  await sql("update frondsight.sites set convert = true"); const send = async (list: Record<string, unknown>[]) => recordPayments(await site(), list);
  await send([{ id: 1, amount: 100, currency: "EUR", timestamp: "2026-05-04T10:00:00Z" }, { id: 2, refunded: true, of: 1 }]); expect(await total()).toBe(0);
});

describe("a payment at Stripe that a person took out", () => {
  it("stays out when its messages come again, also by its other number, and takes its refund along", async () => {
    const shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start();
    try {
      const buyer = customer("2026-05-01T10:00:00Z"), one = charge(4_900, "2026-05-01T10:00:00Z", { customer: buyer.id, currency: "usd", payment_intent: "pi_out" }), bought = session("2026-05-01T10:00:00Z", { amount_total: 4_900, currency: "usd", payment_intent: "pi_out", customer: buyer.id }), tell = async () => recordStripe(await site(), event("checkout.session.completed", bought, "2026-05-01T10:00:00Z") as never);
      await tell(); expect(await total()).toBe(49); const [{ id }] = await sql<{ id: string }>("select id::text from frondsight.events where source = 'stripe' and revenue > 0");
      expect(await dropPayment(await site(), { id: "pi_out" })).toBe("ignored"); expect(await total()).toBe(0);
      await tell(); await recordStripe(await site(), event("payment_intent.succeeded", { id: "pi_out", object: "payment_intent", amount: 4_900, amount_received: 4_900, currency: "usd", customer: buyer.id, created: one.created, metadata: {} }, "2026-05-01T10:00:00Z") as never);
      await recordStripe(await site(), event("charge.refunded", { ...one, amount_refunded: 1_000, refunded: false, refunds: { data: [refund(one, 1_000, "2026-05-02T10:00:00Z")] } }, "2026-05-02T10:00:00Z") as never);
      expect(await total()).toBe(0); expect(await countAgain(await site(), id)).toBe(true); expect(await total()).toBe(49);
    } finally { await shop.stop(); delete process.env.STRIPE_API_URL; }
  });
});
