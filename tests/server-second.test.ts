/** Payments from a server, spam protection and taking things out, tried by somebody who did not build them: what strangers send, what comes at the same moment, and what is left when it is over. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, insert, keyTo, makeMember, makeSite, reset, sql, stop, UA, workspaceIn } from "./helpers.ts";
import { Browser, signedIn } from "./signed-in.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { takeOutPayment } from "../app/actions/remove-payments.ts";
import { DELETE, POST } from "../app/api/v1/payments/route.ts";
import { DELETE as dropSub, POST as sendSubs } from "../app/api/v1/subscriptions/route.ts";
import { POST as sendEvents } from "../app/api/v1/events/route.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { tx, type Queryable } from "../lib/core/db.ts";
import { eraseAccount, eraseUser } from "../lib/ingest/erase.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { removalOf, startRemoval, wantPayments } from "../lib/ingest/remove.ts";
import { forgetRates } from "../lib/money/rates.ts";
import { holdStripe } from "../lib/payments/charge.ts";
import { countAgain, countAllAgain, dropPayment, ignoredOf, newest, sumOf, takeNow } from "../lib/payments/drop.ts";
import { save } from "../lib/payments/keep.ts";
import { recordSubscriptions } from "../lib/payments/server-subs.ts";
import { inTurn } from "../lib/payments/theirs.ts";
import type { Payment, Told } from "../lib/payments/types.ts";
import { missingIn } from "../lib/money/counted.ts";
import { moneyTotals } from "../lib/query/attribution.ts";
import { resolveRange } from "../lib/query/range.ts";
import { accountWay } from "../lib/query/timeline.ts";
import { visitOf } from "../lib/query/visits.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { keyView, memberView } from "../lib/share/view.ts";

vi.setConfig({ testTimeout: 120_000 });
afterAll(stop);
let key = "", browser: Browser;
beforeEach(async () => { await reset(); await makeSite("s1", { currency: "USD" }); browser = new Browser(); key = await keyTo("s1", "send", "remove"); });
const ask = async (route: (request: Request) => Promise<Response>, method: string, body?: unknown, query = "") => {
  const answer = await browser.run(() => route(new Request(`http://localhost/api${query}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) })));
  return { status: answer.status, ...await answer.json() } as Record<string, any>;
};
const pay = (body: unknown) => ask(POST, "POST", body), subs = (body: unknown) => ask(sendSubs, "POST", body), drop = (query: string) => ask(DELETE, "DELETE", undefined, `?${query}`);
const total = async (where = "") => (await sql<{ sum: number }>(`select coalesce(sum(revenue), 0)::float8 as sum from frondsight.events ${where}`))[0].sum, many = async (table: string) => (await sql<{ n: number }>(`select count(*)::int as n from frondsight.${table}`))[0].n;
const site = async (id = "s1") => (await siteById(id, true))!, wait = (ms: number) => new Promise<"waits">(done => setTimeout(() => done("waits"), ms));
const told = (id: string, amount: number, more: Partial<Payment> = {}): Payment => ({ id, at: new Date("2026-05-04T10:00:00Z"), amount, currency: "USD", customer: "c1", account: null, user: null, external: null, hints: [], visit: null, datafast: null, products: [], subscription: null, reason: null, period: null, test: false, ...more }) as Payment;
const all = { payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [] } as unknown as Told;
/** Payments that a provider told of, and a refund of every tenth, without going through the provider. */
const polar = (n: number, first = 1) => sql(`insert into frondsight.events (site_id, ts, name, source, props, revenue, currency, dedupe_key)
  select 's1', '2026-05-04T10:00:00Z'::timestamptz + i * interval '1 minute', case back when 0 then 'payment_received' else 'refund' end, 'polar', jsonb_build_object('payment', 'po:' || i), case back when 0 then 20.01 else -5.5 end, 'USD', 'po:' || i || case back when 0 then '' else ':r' end from generate_series($1::int, $2::int) i, generate_series(0, 1) back where back = 0 or i % 10 = 0`, [first, first + n - 1]);

describe("what strangers send", () => {
  const ODD = ["a\u0000b", "\u202Eabc", "__proto__", "=1+1", "%", "'; drop table x --", "\\", "<script>alert(1)</script>", "a\nb", "x".repeat(10_000), "jo@example.com", "+46 70 123 45 67", { a: 1 }, [1], true, "\uD800", -1, 1e300];
  const FIELDS = ["id", "of", "accountId", "userId", "customer", "visit", "plan", "currency", "amount", "timestamp", "props", "refunded", "renewal", "is_free_trial"];
  it("is refused one by one or stored without harm, and never ends in a fault", async () => {
    // What was left out is written down 10 seconds later.
    browser.finishes = false;
    const list = ODD.flatMap((value, i) => FIELDS.map(field => ({ id: `i${i}-${field}`, amount: 1, ...(field === "of" ? { refunded: true } : {}), [field]: value })));
    for (let at = 0; at < list.length; at += 100) { const got = await pay(list.slice(at, at + 100)); expect(got, JSON.stringify(got).slice(0, 300)).toMatchObject({ status: 200 }); expect(got.accepted + got.duplicates + got.erased + got.errors.length).toBe(Math.min(100, list.length - at)); }
    const states = ODD.flatMap((value, i) => ["id", "accountId", "userId", "customer", "visit", "plan", "status", "currency", "monthly", "amount", "interval", "at", "startedAt", "trialEndsAt", "endsAt", "endedAt"].map(field => ({ id: `s${i}-${field}`, status: "active", monthly: 1, accountId: "a", [field]: value })));
    for (let at = 0; at < states.length; at += 100) { const got = await subs(states.slice(at, at + 100)); expect(got.status, JSON.stringify(got).slice(0, 300)).toBe(got.accepted + got.duplicates + got.erased ? 200 : 400); }
    const props = await pay(`[${[["__proto__", 1], ["constructor", "x"], ["a\u0000", "b\u0000"], ["customer", "hijack"], ["payment", "s:1"], ["\uD800", "\uDFFF"]].map(([name, value], i) => `{"id":"p${i}","amount":1,"props":{${JSON.stringify(name)}:${JSON.stringify(value)}}}`).join()}]`); expect(props).toMatchObject({ status: 200, accepted: 6 });
    const text = JSON.stringify(await Promise.all(["events", "accounts", "users", "subscriptions", "stripe_customers"].map(table => sql(`select * from frondsight.${table}`)))); expect(text).not.toMatch(/jo@example|70 123|hijack/); expect(await many("sites")).toBe(1);
  });
  it("takes nothing out that was not meant", async () => {
    await pay([{ id: "a", amount: 10, timestamp: "2026-05-04T10:00:00Z", accountId: "acme" }, { id: "b", amount: 20, timestamp: "2026-05-04T11:00:00Z" }]);
    for (const value of ["a%00b", "%E2%80%AEabc", "%25", "_", "'", "%ED%A0%80", "9".repeat(30)]) { for (const field of ["id", "account", "visit", "source"]) expect([200, 400, 404], `${field}=${value}`).toContain((await drop(`${field}=${value}${field === "source" ? "&from=2026-05-04&to=2026-05-04" : ""}`)).status); expect((await ask(dropSub, "DELETE", undefined, `?id=${value}`)).status).toBe(404); }
    // A word that is written wrong would have narrowed it down.
    expect(await drop("from=2026-05-04&to=2026-05-04&acount=acme")).toMatchObject({ status: 400, code: "unknown_argument", field: "acount", error: expect.stringContaining('Did you mean "account"?') });
    expect(await drop("account=acme&account=globex")).toMatchObject({ status: 400, code: "twice" }); expect(await drop("id=nobody")).toMatchObject({ status: 404, code: "not_found" }); expect(await drop("")).toMatchObject({ status: 400 });
    expect(await total()).toBe(30); expect(await drop("from=2026-05-04&to=2026-05-04&account=acme")).toMatchObject({ status: 200, deleted: 1 }); expect(await total()).toBe(20);
  });
  it("reaches no other site, whoever knows the number of a payment there", async () => {
    await makeSite("s2", { currency: "USD" }); await insert("events", { site_id: "s2", ts: new Date(), name: "payment_received", source: "server", revenue: 7, currency: "USD", dedupe_key: "s:theirs" }); const [{ id }] = await sql<{ id: string }>("select id::text from frondsight.events where site_id = 's2'");
    expect(await dropPayment({ id: "s1" }, { event: id })).toBeNull(); expect(await countAgain({ id: "s1" }, id)).toBe(false); expect(await drop("id=theirs")).toMatchObject({ status: 404 }); expect((await drop("id=theirs&site=s2")).status).toBe(404); expect((await pay({ id: "theirs", amount: 7, refunded: true })).accepted).toBe(1);
    expect(await total("where site_id = 's2'")).toBe(7);
  });
  it("hides who a payment was from, when a key may not see money", async () => {
    await pay({ id: "a", amount: 10, accountId: "acme" }); await startRemoval(await site(), await wantPayments(await site(), { account: "acme" }));
    const said = async (rights: Parameters<typeof keyView>[0]) => JSON.stringify((await reportByName("list_exclusions")!.run(await site(), {}, keyView(rights)) as any).removal); expect(await said(["read", "money"])).toContain("acme"); expect(await said(["read"])).toContain('"what":"Payments"'); expect(await said(["read"])).not.toContain("acme");
  });
});

describe("an amount", () => {
  it("goes in as it was sent, and too small or too large a one says why not", async () => {
    const sent: [unknown, number | null][] = [[0.001, .001], [0.005, .005], [1.005, 1.005], [999_999_999_999.99, 999_999_999_999.99], [" 5 ", 5], ["+5", 5], ["12.50", 12.5], ["1e3", null], ["5.", null], [".5", null], ["1,5", null], [1e12, null], ["", null]];
    for (const [i, [amount, stored]] of sent.entries()) { const got = await pay({ id: `x${i}`, amount }), [line] = await sql<{ revenue: number }>("select revenue::float8 as revenue from frondsight.events where dedupe_key = $1", [`s:x${i}`]); expect(got.status, String(amount)).toBe(stored === null ? 400 : 200); expect(line?.revenue ?? null, String(amount)).toBe(stored); }
  });
  it("can be deleted on the page of the account and of the visit when it is a trial, and one that a subscription tells of cannot", async () => {
    await insert("accounts", { site_id: "s1", id: "acme" }); const visit = randomUUID(); await insert("sessions", { id: visit, site_id: "s1", visitor_id: "p0123456789abcdef0123", account_id: "acme", started_at: new Date("2026-05-04T10:00:00Z"), last_at: new Date("2026-05-04T10:09:00Z") });
    const at = "2026-05-04T10:05:00Z"; await pay({ id: "t1", is_free_trial: true, accountId: "acme", timestamp: at }); await subs({ id: "sub1", accountId: "acme", status: "trial", monthly: 5, startedAt: at });
    const steps = async () => (await accountWay(await site(), "acme")).steps.filter(step => step.name === "trial_started"), entries = async () => (await visitOf(await site(), memberView("admin"), visit))!.entries.filter(step => step.name === "trial_started"); expect(await steps()).toHaveLength(2); expect((await entries()).map(({ id }) => id).sort()).toEqual((await steps()).map(({ id }) => id).sort());
    const [own] = (await steps()).filter(step => step.trial); expect((await entries()).filter(step => step.trial).map(({ id }) => id)).toEqual([own.id]); expect((await steps()).filter(step => step.trial)).toHaveLength(1); expect(JSON.stringify(await reportByName("get_visit")!.run(await site(), { visit_id: visit }, memberView("admin")))).not.toContain('"trial"');
    const ann = await signedIn(await makeMember("ann@example.com")); expect(await ann.run(() => takeOutPayment("s1", String(own.id)))).toEqual({ ok: true }); expect((await steps()).map(step => !!step.trial)).toEqual([false]);
    for (const id of ["t2", "order@2"]) { expect(await pay({ id, is_free_trial: true, accountId: "acme", timestamp: at })).toMatchObject({ accepted: 1 }); expect(await drop(`id=${id}`), id).toMatchObject({ deleted: 1 }); }
  });
  it("is not taken for nothing where a trial had the same number", async () => {
    expect(await pay({ transaction_id: "t1", amount: 0, customer: "c" })).toMatchObject({ accepted: 1 }); expect(await pay({ transaction_id: "t1", is_free_trial: true })).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(await pay({ transaction_id: "t1", amount: 49, customer: "c" })).toMatchObject({ accepted: 1, duplicates: 0 }); expect(await total()).toBe(49); expect(await pay({ transaction_id: "t1", amount: 49 })).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(await pay({ transaction_id: "t1", amount: 49, refunded: true })).toMatchObject({ accepted: 1 }); expect(await total()).toBe(0);
    expect(await drop("id=t1")).toMatchObject({ deleted: 1 }); expect(await many("events")).toBe(0); expect(await drop("id=t1")).toMatchObject({ status: 404 });
  });
  it("goes back for all of it once, and in parts by numbers of their own", async () => {
    await pay({ transaction_id: "p", amount: 50 }); expect(await pay([{ id: "r1", refunded: true, of: "p", amount: 10 }, { id: "r2", refunded: true, of: "p", amount: 15.55 }])).toMatchObject({ accepted: 2 }); expect(await total()).toBe(24.45);
    expect(await pay({ id: "r3", refunded: true, of: "p", amount: 24.46 })).toMatchObject({ status: 400, error: "Only 24.45 of payment p are left." }); expect(await pay({ transaction_id: "p", refunded: true })).toMatchObject({ accepted: 1 }); expect(await total()).toBe(0); expect(await pay({ transaction_id: "p", refunded: true })).toMatchObject({ duplicates: 1 });
  });
  it("of a day is that day by the clock of the site, also in the night when the clock changes", async () => {
    // In Stockholm the 29th of March 2026 has 23 hours.
    await pay(["2026-03-28T22:59:59Z", "2026-03-28T23:00:00Z", "2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z"].map((timestamp, i) => ({ id: `n${i}`, amount: 10 ** i, timestamp })));
    expect(await drop("from=2026-03-29&to=2026-03-29")).toMatchObject({ deleted: 2, amounts: { USD: 110 } }); expect(await total()).toBe(1001);
  });
});

describe("somebody who was erased", () => {
  it("does not come back through a payment that names nobody, nor through what goes back of it", async () => {
    await pay([{ id: "p1", amount: 30, accountId: "acme" }, { id: "p2", amount: 5, userId: "jo", accountId: "globex" }, { id: "q", amount: 1 }]); await eraseAccount("s1", "acme"); await eraseUser("s1", "jo"); expect(await total()).toBe(1);
    expect(await pay([{ transaction_id: "p1", refunded: true, amount: 30 }, { id: "back", refunded: true, of: "p1", amount: 2 }, { id: "p1", amount: 30 }, { id: "p2", amount: 5 }])).toMatchObject({ status: 200, accepted: 0, erased: 4 }); expect(await total()).toBe(1);
    // One that somebody took out by hand can be sent again.
    expect(await drop("id=q")).toMatchObject({ deleted: 1 }); expect(await pay({ id: "q", amount: 1 })).toMatchObject({ accepted: 1 }); expect(await total()).toBe(1);
  });
});

describe("a renewal from a server", () => {
  it("counts apart, and what goes back of the payment before it is taken off that one", async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString(), sums = async (renewals: boolean) => moneyTotals(await site(), resolveRange({ range: "30d" }, "UTC", new Date(Date.now() + 1_000)), {}, "first", renewals);
    await pay([{ id: "a", amount: 40, accountId: "acme", timestamp: ago(20) }, { id: "b", amount: 30, accountId: "acme", renewal: true, timestamp: ago(10) }]); expect(await sums(true)).toMatchObject({ revenue: 70, fresh: 40, renewed: 30 }); expect(await sums(false)).toMatchObject({ revenue: 40, customers: 1 });
    // The renewal is the last payment before it, and is not what it is about.
    await pay([{ id: "c", of: "a", refunded: true, amount: 15 }]); expect(await sums(true)).toMatchObject({ revenue: 55, refunds: -15 }); expect(await sums(false)).toMatchObject({ revenue: 25 });
    await pay([{ id: "d", of: "b", refunded: true, amount: 30 }]); expect(await sums(true)).toMatchObject({ revenue: 25 }); expect(await sums(false)).toMatchObject({ revenue: 25 });
  });
  it("wins no customer, wherever customers are counted, and is income as any other", async () => {
    const at = new Date(Date.now() - 60_000).toISOString(), before = new Date(Date.now() - 120_000).toISOString();
    // Two who paid before anything was told, one who bought here, one who bought here and went on.
    await pay([{ id: 1, amount: 10, accountId: "old", renewal: true, timestamp: at }, { id: 2, amount: 10, userId: "older", renewal: "true", timestamp: at }, { id: 3, amount: 20, accountId: "new", timestamp: at }, { id: 4, amount: 5, accountId: "both", timestamp: before }, { id: 5, amount: 5, accountId: "both", renewal: true, timestamp: at }]);
    // What Stripe calls a renewal can be the first payment after a trial, so it wins one, also where the money stands with the renewals.
    await insert("events", { site_id: "s1", ts: new Date(at), name: "invoice_paid", source: "stripe", account_id: "trial", props: JSON.stringify({ reason: "renewal", customer: "trial" }), revenue: 7, currency: "USD", dedupe_key: "st:in_1" });
    const range = resolveRange({ range: "7d" }, "UTC"); expect(await moneyTotals(await site(), range)).toMatchObject({ customers: 3, payers: 5, revenue: 57, fresh: 25, repeat: 32 });
    const told = await reportByName("get_revenue")!.run(await site(), { range: "7d" }, memberView("admin")) as any; expect(told.totals).toMatchObject({ customers: 3, revenue: 57 });
    const sources = await reportByName("get_sources")!.run(await site(), { range: "7d", by: "channel" }, memberView("admin")); expect(JSON.stringify(sources)).toContain('"customers":3');
  });
});

describe("in other currencies", () => {
  it("one that is taken out is not missing from the sums, and does not wait for a rate", async () => {
    const range = resolveRange({ range: "7d" }, "UTC"); await sql("update frondsight.sites set convert = false where id = 's1'"); forgetSite("s1");
    await insert("events", { site_id: "s1", ts: new Date(Date.now() - 60_000), name: "invoice_paid", source: "stripe", account_id: "acme", props: "{}", revenue: 9, currency: "GBP", dedupe_key: "st:in_1" });
    expect(await missingIn(await site(), range)).toMatchObject({ amounts: [{ currency: "GBP", amount: 9 }] }); await dropPayment({ id: "s1" }, { event: (await sql("select id::text from frondsight.events"))[0].id });
    expect(await missingIn(await site(), range)).toBeNull(); await sql("update frondsight.sites set convert = true where id = 's1'"); forgetSite("s1"); expect(await missingIn(await site(), range)).toBeNull();
  });
  // One euro is worth more every day, so a wrong day shows.
  beforeEach(async () => { await sql("truncate frondsight.rates"); await sql("insert into frondsight.rates (day, currency, rate) select day, c, r * (1 + 0.01 * (day - date '2026-04-20')) from generate_series(date '2026-04-20', date '2026-05-20', '1 day') t (d), lateral (select d::date) x (day), (values ('USD', 1.2), ('JPY', 160)) as v (c, r)"); forgetRates(); });
  it("is given back at the rate of its day, also when it comes from a server and weeks later", async () => {
    await sql("update frondsight.sites set convert = true"); await pay({ id: "a", amount: 100, currency: "EUR", timestamp: "2026-05-04T10:00:00Z" }); const paid = await total(); expect(paid).toBeGreaterThan(120);
    await pay([{ id: "a", refunded: true, amount: 40, currency: "EUR", timestamp: "2026-05-18T10:00:00Z" }]); expect(await total()).toBeCloseTo(paid * 0.6, 2); await pay({ id: "rest", of: "a", refunded: true, amount: 60, currency: "EUR", timestamp: "2026-05-19T10:00:00Z" }); expect(await total()).toBeCloseTo(0, 6);
    expect(await drop("id=a")).toMatchObject({ deleted: 1 }); expect(await many("events")).toBe(0);
  });
  it("comes back as it counted, whether it is turned into that of the site or stands beside the sums", async () => {
    const rows = () => sql("select dedupe_key as key, revenue::float8 as amount, currency, was::float8 as was, was_currency from frondsight.events where name <> '$pageview' order by dedupe_key"), day = "from=2026-05-04&to=2026-05-04";
    const theirs = async () => { for (const [i, [amount, currency]] of ([[1200, "JPY"], [0.01, "EUR"], [12.345, "KWD"]] as const).entries()) await save(await site(), "polar", { ...all, payments: [told(`po:${i}`, amount, currency === undefined ? {} : { currency })] }); };
    for (const convert of [false, true]) {
      await sql("delete from frondsight.events"); await sql("delete from frondsight.erased"); await sql("update frondsight.sites set convert = $1", [convert]); await theirs(); const before = await rows(); expect(before.map(row => row.currency)).toEqual(convert ? ["USD", "USD", "KWD"] : ["JPY", "EUR", "KWD"]);
      expect(await drop(`${day}&source=polar`), String(convert)).toMatchObject({ status: 200, deleted: 3, from: ["Polar"] }); expect(await total()).toBe(0); await theirs(); expect(await total()).toBe(0);
      expect((await rows()).map(row => [row.was, row.was_currency])).toEqual([[1200, "JPY"], [0.01, "EUR"], [12.345, "KWD"]]); expect(await countAllAgain({ id: "s1" })).toBe(0); expect(await rows(), String(convert)).toEqual(before);
    }
  });
});

describe("over the hour that a clock leaves out or says twice", () => {
  it("a day is as long as it was at the place of the site", async () => {
    await sql("update frondsight.sites set timezone = 'Europe/Stockholm'"); const at = (list: string[]) => pay(list.map((timestamp, i) => ({ id: `${timestamp.slice(0, 10)}-${i}`, amount: 1, timestamp })));
    // 29 March has 23 hours, and 25 October 25.
    await at(["2026-03-28T22:59:59Z", "2026-03-28T23:00:00Z", "2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z"]); expect(await drop("from=2026-03-29&to=2026-03-29")).toMatchObject({ deleted: 2 });
    await at(["2026-10-24T21:59:59Z", "2026-10-24T22:00:00Z", "2026-10-25T22:59:59Z", "2026-10-25T23:00:00Z"]); expect(await drop("from=2026-10-25&to=2026-10-25")).toMatchObject({ deleted: 2 }); expect(await total()).toBe(4);
  });
});

describe("at the same moment", () => {
  /** Holds what the other side holds while it writes, puts the amount back as it would, and lets go. */
  const against = async (hold: (db: Queryable) => Promise<unknown>, source: string) => {
    await insert("events", { site_id: "s1", ts: new Date("2026-05-04T10:00:00Z"), name: "payment_received", source, props: JSON.stringify({ payment: "x1" }), revenue: 30, currency: "USD", dedupe_key: `${source}:x1` }); const [{ id }] = await sql<{ id: string }>("select id::text from frondsight.events");
    for (const work of [() => dropPayment({ id: "s1" }, { event: id }), async () => { const want = await wantPayments(await site(), { from: "2026-05-04", to: "2026-05-04" }); return takeNow("s1", want.want, 10); }]) {
      await sql("delete from frondsight.erased"); await sql("update frondsight.events set revenue = 30, currency = 'USD', was = null, was_currency = null"); let open = () => {}; const gate = new Promise<void>(done => { open = done; }); let held = () => {}; const holds = new Promise<void>(done => { held = done; });
      const reading = tx(async db => { await hold(db); held(); await gate; await db.query("update frondsight.events set revenue = 31, currency = 'USD', was = null, was_currency = null"); }); await holds;
      const out = work(), first = await Promise.race([out, wait(400)]); open(); await reading; await out; expect(first, source).toBe("waits"); expect(await sql("select revenue, was::float8 as was from frondsight.events")).toEqual([{ revenue: null, was: 31 }]);
    }
  };
  it("a provider, Stripe and a database are waited for, or what they just read would count again for good", async () => {
    await against(db => inTurn(db, "s1", "polar"), "polar"); await sql("delete from frondsight.events"); await against(db => holdStripe(db, "s1"), "stripe"); await sql("delete from frondsight.events");
    await insert("sources", { site_id: "s1", name: "Shop", mapping: "{}", url_env: "SHOP" }); await against(db => db.query("select 1 from frondsight.sources where site_id = 's1' for share"), "sync");
  });
  it("a provider is read again and again while a person takes out, and what is out stays out", async () => {
    await save(await site(), "polar", { ...all, payments: [told("o1", 30)] }, { sure: true }); const [{ id }] = await sql<{ id: string }>("select id::text from frondsight.events where dedupe_key = 'po:o1'");
    for (let i = 0; i < 20; i++) {
      await Promise.all([save(await site(), "polar", { ...all, payments: [told("o1", 30 + i)] }, { sure: true }), wait(i % 12).then(() => dropPayment({ id: "s1" }, { event: id }))]); expect((await sql("select revenue from frondsight.events where id = $1", [id]))[0].revenue, `round ${i}`).toBeNull();
      await Promise.all([save(await site(), "polar", { ...all, payments: [told("o1", 50 + i)] }, { sure: true }), wait(i % 12).then(() => countAgain({ id: "s1" }, id))]); expect(await total(), `round ${i}`).toBeGreaterThan(29);
    }
  });
  it("a state without a time is the one of now, however long it waited for another", async () => {
    const sub = { id: "sub1", accountId: "acme", status: "active" }, state = async () => sql("select monthly::float8 as monthly from frondsight.subscriptions");
    await recordSubscriptions(await site(), [{ ...sub, monthly: 5 }]); expect(await recordSubscriptions(await site(), [{ ...sub, monthly: 7 }], new Date(Date.now() - 200))).toMatchObject({ accepted: 1, errors: [] }); expect(await state()).toEqual([{ monthly: 7 }]);
    expect(await recordSubscriptions(await site(), [{ ...sub, monthly: 9, timestamp: new Date(Date.now() - 5_000).toISOString() }])).toMatchObject({ accepted: 0, errors: [{ field: "timestamp" }] }); expect(await state()).toEqual([{ monthly: 7 }]);
  });
  it("twelve calls about the same few people are all answered, and every payment counts once", async () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; await recordBrowserHit(await site(), { n: "$pageview", u: "https://example.com/pricing", r: "", k: id }, from("5.6.7.8", UA));
    const jobs = Array.from({ length: 12 }, (_, i) => i % 3 === 1 ? ask(sendEvents, "POST", { events: Array.from({ length: 20 }, (_, n) => ({ event: "used", accountId: `acc${(n + i) % 3}`, userId: `u${n % 4}` })) }) : i % 3 === 2 ? subs(Array.from({ length: 5 }, (_, n) => ({ id: `sub${n}`, status: "active", monthly: i, customer: `c${n}` })))
      : pay(Array.from({ length: 20 }, (_, n) => ({ id: `${i % 6}-${n}`, amount: 1, customer: `c${n % 5}`, ...(n % 4 ? {} : { accountId: `acc${(n + i) % 3}` }) }))));
    const got = await Promise.all(jobs); expect(got.map(({ status }) => status)).toEqual(jobs.map(() => 200)); expect(await total()).toBe(40); expect(got.filter((_, i) => i % 3 === 0).reduce((sum, { accepted }) => sum + accepted, 0)).toBe(40);
  });
});

describe("taken out", () => {
  it("many at once come back all at once, to the cent, with what was given back", async () => {
    await polar(230); await insert("events", { site_id: "s1", ts: new Date("2026-05-04T10:00:00Z"), name: "refund", source: "polar", props: JSON.stringify({ payment: "po:never" }), revenue: -3, currency: "USD", dedupe_key: "po:loose" });
    const before = await total(), { want } = await wantPayments(await site(), { from: "2026-05-04", to: "2026-05-04" }), sum = await sumOf("s1", want); expect(before).toBeCloseTo(230 * 20.01 - 23 * 5.5 - 3, 6); expect(sum).toMatchObject({ n: 231, amounts: { USD: Math.round((230 * 20.01 - 3) * 100) / 100 } });
    expect(await takeNow("s1", want, 1_000)).toBe(231); expect(await total()).toBe(0); expect(await ignoredOf("s1", 10)).toMatchObject({ n: 231, rows: { length: 10 } });
    // Time is up after the first step, and then somebody asks again.
    expect(await countAllAgain({ id: "s1" }, 0, 100)).toBe(131); expect(await countAllAgain({ id: "s1" }, 60_000, 100)).toBe(0); expect(await total()).toBeCloseTo(before, 6); expect(await many("erased")).toBe(0); expect(await ignoredOf("s1")).toEqual({ n: 0, rows: [] });
  });
  it("a subscription does not give the month back either", async () => {
    const off = hostedOn();
    try {
      await sql("update frondsight.sites set workspace_id = $1", [await workspaceIn("active" as never)]); await siteById("s1", true); await sql("delete from frondsight.api_keys"); await sql("delete from frondsight.members"); await makeMember("ann@example.com", "admin", (await site()).workspace_id); key = await keyTo("s1", "send", "remove");
      expect(await subs({ id: "sub", status: "active", monthly: 9, accountId: "acme" })).toMatchObject({ accepted: 1 }); const { written } = await import("../lib/usage/meter.ts"); await written(); const used = () => sql("select day::text, events from frondsight.usage order by 1"), before = await used(); expect(Number(before[0]?.events)).toBeGreaterThan(0);
      expect(await ask(dropSub, "DELETE", undefined, "?id=sub")).toMatchObject({ status: 200, deleted: 1 }); await written(); expect(await many("events")).toBe(0); expect(await used()).toEqual(before);
    } finally { off(); }
  });
  it("in the background goes through to the end, and what came in meanwhile stays", async () => {
    await polar(40); const wanted = await wantPayments(await site(), { source: "polar", from: "2026-05-01", to: "2026-05-31" }); expect(Number(wanted.want.last)).toBe(Number(await newest("s1"))); await polar(5, 100);
    const { removeSome } = await import("../lib/ingest/remove.ts"); await startRemoval(await site(), wanted); while (await removeSome("s1", new AbortController().signal)); expect(await total()).toBeCloseTo(5 * 20.01 - 5.5, 6); expect(await removalOf("s1")).toMatchObject({ done: 40, over: expect.any(String) });
    // How it went stands where it was asked for, and not beside the visits.
    const person = await signedIn(await makeMember("bea@example.com")), tab = async (tab: string) => String(await person.show(Settings, { site: "s1" }, { tab })); person.finishes = false; expect(await tab("payments")).toContain("40 payments were removed"); expect(await tab("exclusions")).not.toContain("payments were removed");
  });
});
