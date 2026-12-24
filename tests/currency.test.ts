import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn } from "./signed-in.ts";
import { countedAnew, countIn, createSite, saveSite } from "../app/actions/site.ts";
import { runChores } from "../lib/chores/run.ts";
import { money } from "../lib/chores/rates.ts";
import { tx } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { insertEvent, type StoredEvent } from "../lib/ingest/event.ts";
import { saveSubscription, type Subscription } from "../lib/ingest/subscriptions.ts";
import { countAgain, missingIn, moneyChanged } from "../lib/money/counted.ts";
import { bankDayBefore, FIRST, forgetRates, isBankDay, keepRates, plusDays } from "../lib/money/rates.ts";
import { save } from "../lib/payments/keep.ts";
import type { Bill, Payment, Refund, Subscribed, Told } from "../lib/payments/types.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe, stripeState } from "../lib/stripe/connect.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { charge, customer, event, FakeStripe, invoice, price, refund, session, subscription } from "./fake-stripe.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { makeMember, makeSite, reset, sql, stop } from "./helpers.ts";

const NOW = new Date("2026-12-22T12:00:00Z"), KEY = "rk_live_working1234567890", at = (day: string) => new Date(`${day}T10:00:00Z`);
/** A dollar is worth something else on every day, so an amount that is counted by the wrong one is seen. */
const dollar = (day: string) => (1 + Number(day.slice(5, 7)) / 100 + Number(day.slice(8)) / 1000).toFixed(3), krona = (day: string) => (10 + Number(day.slice(5, 7)) / 10 + Number(day.slice(8)) / 100).toFixed(2);
const euros = (amount: number, day: string) => Math.round((amount / Number(dollar(bankDayBefore(day)))) * 100) / 100;
async function rates() {
  const list = [{ day: FIRST, currency: "EUR", rate: "1" }];
  for (let day = "2026-01-02"; day <= "2026-12-22"; day = plusDays(day, 1)) if (isBankDay(day)) list.push({ day, currency: "USD", rate: dollar(day) }, { day, currency: "SEK", rate: krona(day) });
  await keepRates(list); forgetRates();
}

/** All that is stored of a site about money, without the names that differ between two sites. */
const everything = async (site: string) => ({
  events: await sql("select dedupe_key, name, ts, revenue::text, currency, was::text, was_currency, account_id, props from frondsight.events where site_id = $1 order by dedupe_key, ts", [site]),
  subs: await sql("select id, account_id, plan, status, currency, monthly::text, was_monthly::text, was_currency, started_at from frondsight.subscriptions where site_id = $1 order by id", [site]),
  past: await sql("select subscription_id, at, monthly::text, was_monthly::text, was_currency, plan, how from frondsight.subscription_changes where site_id = $1 order by 1, 2", [site]),
});
const ids = async (site: string) => (await sql("select id from frondsight.events where site_id = $1 order by id", [site])).map(row => row.id);
/** Switches it on the way the page does, and counts everything that is there. */
async function switchOn(site: string) {
  await tx(async db => { const { rows: [{ currency }] } = await db.query("update frondsight.sites set convert = true where id = $1 returning currency", [site]); await moneyChanged(db, site, currency, currency); });
  await countAgain(site, { now: NOW }); await siteById(site, true);
}

beforeEach(async () => { await reset(); await sql("truncate frondsight.rates"); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); await rates(); });
afterEach(() => vi.useRealTimers());
afterAll(stop);

describe("an amount on its way in", () => {
  const put = (event: Partial<StoredEvent>, replace = false) => tx(db => insertEvent(db, { siteId: "s1", ts: at("2026-06-02"), name: "invoice_paid", source: "server", ...event }, replace));
  const rows = () => sql("select name, revenue::float8 as revenue, currency, was::float8 as was, was_currency from frondsight.events order by ts, id");

  it("is counted in the currency of the site when the site wants that, and stays as it is when not", async () => {
    await makeSite("s1", { currency: "EUR" }); await put({ revenue: 49, currency: "USD" }); expect(await rows()).toEqual([{ name: "invoice_paid", revenue: 49, currency: "USD", was: null, was_currency: null }]);
    await sql("truncate frondsight.events"); await sql("update frondsight.sites set convert = true");
    await put({ revenue: 49, currency: "USD" }); await put({ revenue: 49, currency: "EUR", ts: at("2026-06-03") }); await put({ revenue: 5, currency: "XXX", ts: at("2026-06-04") }); await put({ name: "opened", ts: at("2026-06-05") });
    expect(await rows()).toEqual([{ name: "invoice_paid", revenue: euros(49, "2026-06-02"), currency: "EUR", was: 49, was_currency: "USD" }, { name: "invoice_paid", revenue: 49, currency: "EUR", was: null, was_currency: null }, { name: "invoice_paid", revenue: 5, currency: "XXX", was: null, was_currency: null }, { name: "opened", revenue: null, currency: null, was: null, was_currency: null }]);
  });
  it("is not written again when it is told again, and is when it was corrected", async () => {
    await makeSite("s1", { currency: "EUR", convert: true }); const one = { source: "stripe" as const, revenue: 49, currency: "USD", dedupe: "st:in_1" };
    expect(await put(one, true)).toBe(true); expect(await put(one, true)).toBe(false); expect(await put({ ...one, revenue: 39 }, true)).toBe(true); expect(await rows()).toEqual([{ name: "invoice_paid", revenue: euros(39, "2026-06-02"), currency: "EUR", was: 39, was_currency: "USD" }]);
    expect(await put({ ...one, revenue: 39, currency: "EUR" }, true)).toBe(true); expect(await rows()).toEqual([{ name: "invoice_paid", revenue: 39, currency: "EUR", was: null, was_currency: null }]);
  });
});

describe("a subscription", () => {
  const sub = (more: Partial<Subscription> = {}): Subscription => ({ id: "st:sub_1", source: "stripe", accountId: "acme", customerId: "cus_1", plan: "Pro", status: "active", currency: "USD", monthly: 40, startedAt: at("2026-06-02"), props: { interval: "month" }, ...more });
  const story = async (site: string) => {
    await tx(db => saveSubscription(db, site, sub(), at("2026-06-02"), NOW)); await tx(db => saveSubscription(db, site, sub({ plan: "Team", monthly: 60 }), at("2026-08-10"), NOW));
    await tx(db => saveSubscription(db, site, sub({ plan: "Team", monthly: 60, status: "ended", endedAt: at("2026-11-02") }), at("2026-11-02"), NOW));
  };
  it("ends up the same whether it is counted at once or afterwards, and is left alone when it is told again", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); await makeSite("b", { currency: "EUR" }); await story("a"); await story("b"); expect((await everything("b")).subs[0]).toMatchObject({ monthly: "60.0000", currency: "USD" }); await switchOn("b");
    const all = await everything("a"); expect(await everything("b")).toEqual(all); expect(all.subs[0]).toMatchObject({ currency: "EUR", was_monthly: "60", was_currency: "USD" });
    // It keeps the rate of its first day, so only a change of the price is a change.
    expect(all.events.map(({ name, props }) => [name, props.monthly ?? null, props.before ?? null])).toEqual([["subscription_started", euros(40, "2026-06-02"), null], ["subscription_upgraded", euros(60, "2026-06-02"), euros(40, "2026-06-02")], ["subscription_ended", null, euros(60, "2026-06-02")]]);
    const written = await ids("a"); await tx(db => saveSubscription(db, "a", sub({ plan: "Team", monthly: 60, status: "ended", endedAt: at("2026-11-02") }), at("2026-11-02"), NOW)); expect(await ids("a")).toEqual(written); expect(await everything("a")).toEqual(all);
  });
});

describe("what Stripe tells", () => {
  let shop: FakeStripe; const quick = (key: string) => stripeClient(key, async () => {});
  beforeEach(async () => { shop = new FakeStripe(); process.env.STRIPE_API_URL = await shop.start(); });
  afterEach(async () => { await shop.stop(); delete process.env.STRIPE_API_URL; });
  const read = async (site: string) => { await connectStripe(site, KEY, quick); for (let turns = 0; turns < 9; turns++) { await readStripe(site, { client: quick }); if (!(await stripeState(site))!.stage) return; } throw new Error("It never ends."); };

  it("ends up the same whether it is counted at once or afterwards, also when all of it is read again", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); await makeSite("b", { currency: "EUR" });
    const pro = shop.add("/v1/prices", price(20_000)), buyer = shop.add("/v1/customers", customer("2026-06-01", { account_id: "acme" })), sub = shop.add("/v1/subscriptions", subscription(buyer, [[pro]], "2026-06-05"));
    shop.add("/v1/invoices", ...[6, 7, 8, 9, 10, 11, 12].map(month => invoice(sub, [{ amount: month < 9 ? 10_000 : 20_000, from: `2026-${String(month).padStart(2, "0")}-05`, to: month === 12 ? "2027-01-05" : `2026-${String(month + 1).padStart(2, "0")}-05`, price: pro }])));
    const once = charge(40_000, "2026-08-02", { customer: buyer.id }); shop.add("/v1/charges", once); shop.add("/v1/refunds", refund(once, 40_000, "2026-08-20"));
    await read("a"); await read("b"); const plain = await everything("b"); expect(plain.events.filter(row => row.revenue).length).toBe(9); expect(plain.events.every(row => row.currency !== "EUR")).toBe(true); await switchOn("b");
    const all = await everything("a"); expect(await everything("b")).toEqual(all); expect(all.events.filter(row => row.revenue).every(row => row.currency === "EUR" && row.was_currency === "SEK")).toBe(true); expect(all.past.length).toBeGreaterThan(1); expect(all.past.every(row => row.was_currency === "SEK")).toBe(true);
    // The payment and its refund are nothing together, although the rate was another one on that day.
    expect(all.events.filter(row => row.props.payment === once.payment_intent || row.props.payment === once.id).map(row => Number(row.revenue)).reduce((sum, amount) => sum + amount, 0)).toBe(0);
    const written = await ids("a"); await read("a"); expect(await everything("a")).toEqual(all); expect(await ids("a")).toEqual(written);
  });
  it("adds up refunds in the currency of the payment when a message comes", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); const site = (await siteById("a", true))!, total = async () => (await sql("select sum(revenue)::float8 as n, sum(was)::float8 as was from frondsight.events where name = 'refund'"))[0];
    await recordStripe(site, event("checkout.session.completed", session("2026-08-02", { amount_total: 60_000, customer: "cus_1", payment_intent: "pi_1" }), "2026-08-02"));
    const back = (amount: number) => recordStripe(site, event("charge.refunded", charge(60_000, "2026-08-02", { id: "ch_1", customer: "cus_1", payment_intent: "pi_1", amount_refunded: amount }), "2026-08-20", { amount_refunded: 0 }));
    await back(10_000); expect((await total()).was).toBe(-100); await back(60_000); expect((await total()).was).toBe(-600);
    // All of it went back, so nothing is left of it.
    expect((await sql("select count(*)::int as n, abs(sum(revenue)) <= .01 as nothing from frondsight.events where revenue is not null"))[0]).toEqual({ n: 3, nothing: true });
  });
  it("counts a refund by the day of its payment, also when it is told first", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); const site = (await siteById("a", true))!, rows = async () => (await sql("select revenue::float8 as revenue from frondsight.events where revenue is not null order by ts")).map(row => row.revenue), crowns = (amount: number, day: string) => Math.round((amount / Number(krona(bankDayBefore(day)))) * 100) / 100;
    await recordStripe(site, event("charge.refunded", charge(60_000, "2026-08-02", { id: "ch_1", customer: "cus_1", payment_intent: "pi_1", amount_refunded: 60_000 }), "2026-08-20", { amount_refunded: 0 })); expect(await rows()).toEqual([-crowns(600, "2026-08-20")]);
    await recordStripe(site, event("checkout.session.completed", session("2026-08-02", { amount_total: 60_000, customer: "cus_1", payment_intent: "pi_1" }), "2026-08-02")); expect(await rows()).toEqual([crowns(600, "2026-08-02"), -crowns(600, "2026-08-02")]);
  });
});

describe("what another provider tells", () => {
  const who = { customer: "cus_1", account: "acme", user: null, external: null, hints: [], visit: null, datafast: null };
  const paid = (id: string, day: string, amount: number, more: Partial<Payment> = {}): Payment => ({ ...who, id, at: at(day), amount, currency: "USD", reason: null, subscription: "sub_1", products: [{ id: "p1", name: "Pro" }], checkout: null, test: false, ...more }) as Payment;
  const back = (id: string, day: string, amount: number, payment: string): Refund => ({ id, at: at(day), amount, currency: "USD", payment, customer: "cus_1", state: "done", test: false });
  const sub = (day: string, monthly: number, more: Partial<Subscribed> = {}): Subscribed => ({ ...who, id: "sub_1", at: at(day), status: "active", products: [{ id: "p1", name: "Pro" }], currency: "USD", monthly, interval: "month", quantity: null, startedAt: at("2026-06-02"), trialEndsAt: null, canceledAt: null, endsAt: null, endedAt: null, pausedAt: null, why: null, lasting: [], before: null, test: false, ...more }) as Subscribed;
  const bill = (day: string, monthly: number): Bill => ({ subscription: "sub_1", at: at(day), monthly, plan: "Pro", currency: "USD" });
  const told = (more: Partial<Told>): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], ...more });
  const story = async (site: string) => {
    const one = (await siteById(site, true))!, sure = { sure: true, whole: true };
    await save(one, "polar", told({ subscriptions: [sub("2026-06-02", 40)], payments: [paid("o1", "2026-06-02", 50), paid("o2", "2026-07-02", 50)], bills: [bill("2026-06-02", 40), bill("2026-07-02", 40)] }), sure);
    // A refund that comes before the payment that it gives back, in the same message.
    await save(one, "polar", told({ refunds: [back("r1", "2026-08-20", 75, "o3")], payments: [paid("o3", "2026-08-02", 75)], subscriptions: [sub("2026-08-02", 60)], bills: [bill("2026-08-02", 60)] }), sure);
    await save(one, "polar", told({ refunds: [back("r2", "2026-09-11", 20, "o2")], subscriptions: [sub("2026-11-02", 60, { status: "ended", endedAt: at("2026-11-02") })] }), sure);
  };
  it("ends up the same whether it is counted at once or afterwards, and is left alone when it is told again", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); await makeSite("b", { currency: "EUR" }); await story("a"); await story("b"); const plain = await everything("b"); expect(plain.events.filter(row => row.revenue).map(row => row.currency)).toEqual(Array(5).fill("USD")); await switchOn("b");
    const all = await everything("a"); expect(await everything("b")).toEqual(all); const sums = all.events.filter(row => row.revenue); expect(sums.every(row => row.currency === "EUR" && row.was_currency === "USD")).toBe(true); expect(all.past.every(row => row.was_currency === "USD")).toBe(true);
    const worth = sums.map(row => [Number(row.was), Number(row.revenue)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    // Refunds count by the day of the payment that they give back, not by their own.
    expect(worth).toEqual([[-75, -euros(75, "2026-08-02")], [-20, -euros(20, "2026-07-02")], ...[euros(50, "2026-06-02"), euros(50, "2026-07-02")].sort((a, b) => a - b).map(amount => [50, amount]), [75, euros(75, "2026-08-02")]]);
    const written = await ids("a"); await story("a"); expect(await everything("a")).toEqual(all); expect(await ids("a")).toEqual(written);
  });
  it("counts a refund by the day of its payment, also when it is told first or when that day is put right", async () => {
    await makeSite("a", { currency: "EUR", convert: true }); const one = (await siteById("a", true))!, rows = async () => (await sql("select name, revenue::float8 as revenue from frondsight.events where revenue is not null order by ts")).map(row => [row.name, row.revenue]), plain = { subscription: null, products: [] };
    // Whose it is and what it was for stand on the refund already, so nothing but its rate changes with the payment.
    await save(one, "polar", told({ people: [{ ...who, at: at("2026-08-01") }] }), { whole: false }); await save(one, "polar", told({ refunds: [back("r1", "2026-08-20", 75, "o1")] }), { whole: false }); expect(await rows()).toEqual([["refund", -euros(75, "2026-08-20")]]);
    await save(one, "polar", told({ payments: [paid("o1", "2026-08-02", 75, plain)] }), { whole: false }); expect(await rows()).toEqual([["checkout_paid", euros(75, "2026-08-02")], ["refund", -euros(75, "2026-08-02")]]);
    await save(one, "polar", told({ payments: [paid("o1", "2026-07-30", 75, plain)] }), { sure: true }); expect(await rows()).toEqual([["checkout_paid", euros(75, "2026-07-30")], ["refund", -euros(75, "2026-07-30")]]);
  });
});

describe("the switch", () => {
  const given = (more: Record<string, string> = {}) => form({ name: "Test", currency: "EUR", timezone: "Europe/Stockholm", ...more }), row = async () => (await sql("select revenue::float8 as revenue, currency from frondsight.events order by ts"));
  it("counts everything right away, and gives back every cent when it is switched off", async () => {
    await makeSite("s1", { currency: "EUR" }); const jo = await signedIn(await makeMember("jo@example.com", "admin"));
    for (const [day, amount] of [["2026-06-02", 49], ["2026-07-15", 19.99]] as const) await tx(db => insertEvent(db, { siteId: "s1", ts: at(day), name: "invoice_paid", source: "server", revenue: amount, currency: "USD" }));
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, amount) values ('s1', '2026-06-02', '2026-06-02', 'Paid search', 'Paid search', 100)");
    expect(await jo.run(() => saveSite("s1", given({ convert: "on" })))).toEqual({ ok: true }); expect(await row()).toEqual([{ revenue: euros(49, "2026-06-02"), currency: "EUR" }, { revenue: euros(19.99, "2026-07-15"), currency: "EUR" }]); expect((await siteById("s1", true))!.convert).toBe(true);
    // Another currency for the site takes everything along, also what was paid for ads.
    expect(await jo.run(() => saveSite("s1", given({ currency: "USD", convert: "on" })))).toEqual({ ok: true }); expect(await row()).toEqual([{ revenue: 49, currency: "USD" }, { revenue: 19.99, currency: "USD" }]); expect((await sql("select amount::float8 as amount, was::float8 as was, was_currency from frondsight.spend"))[0]).toEqual({ amount: Math.round(100 * Number(dollar(bankDayBefore("2026-06-02"))) * 100) / 100, was: 100, was_currency: "EUR" });
    expect(await jo.run(() => saveSite("s1", given()))).toEqual({ ok: true }); expect(await row()).toEqual([{ revenue: 49, currency: "USD" }, { revenue: 19.99, currency: "USD" }]); expect((await sql("select amount::float8 as amount, was_currency from frondsight.spend"))[0]).toEqual({ amount: 100, was_currency: null });
  });
  it("does not count a site again and again in the background once everything is right", async () => {
    await makeSite("s1", { currency: "EUR" }); await tx(db => insertEvent(db, { siteId: "s1", ts: at("2026-06-02"), name: "invoice_paid", source: "server", revenue: 49, currency: "USD" })); await switchOn("s1");
    const place = async () => (await sql("select state from frondsight.chores where id = 'money' and site_id = 's1'"))[0]?.state, round = async () => { await sql("update frondsight.chores set next_at = now()"); await runChores("quick", { chores: [money], fresh: true }); };
    // The first minutes after a change it goes through everything once more, for whoever still stored by the settings of before.
    for (let turn = 0; turn < 4; turn++) { vi.setSystemTime(new Date(Date.now() + 2 * 60_000)); await round(); } const done = await place(); expect(done).toMatchObject({ last: "2026-12-22" }); expect(done.part).toBeUndefined();
    for (let turn = 0; turn < 3; turn++) await round(); expect(await place()).toEqual(done);
    // A site that no longer wants it is put back, and then there is nothing left to remember.
    await tx(async db => { await db.query("update frondsight.sites set convert = false"); await moneyChanged(db, "s1", "EUR", "EUR"); }); for (let turn = 0; turn < 4; turn++) { vi.setSystemTime(new Date(Date.now() + 2 * 60_000)); await round(); } expect(await place()).toBeUndefined(); expect((await sql("select revenue::float8 as revenue, currency from frondsight.events"))[0]).toEqual({ revenue: 49, currency: "USD" });
  });
});

describe("money that is in no sum", () => {
  const paid = (site: string, revenue: number, currency: string, more = {}) => tx(db => insertEvent(db, { siteId: site, ts: at("2026-06-02"), name: "paid", source: "server", revenue, currency, ...more })), june = { from: at("2026-06-01"), to: at("2026-07-01") };
  const missing = async (site: string) => missingIn((await siteById(site, true))!, june);
  it("does not happen on a new site, which converts from the start", async () => {
    const ann = await signedIn(await makeMember("ann@example.com")); await ann.run(() => createSite(null, form({ website: "acme.com", timezone: "UTC", currency: "EUR" }))).catch(() => {});
    const [{ id }] = await sql("select id from frondsight.sites"); await paid(id, 12.5, "USD");
    expect(await missing(id)).toBeNull(); expect(await sql("select revenue::float8 as revenue, currency from frondsight.events")).toEqual([{ revenue: euros(12.5, "2026-06-02"), currency: "EUR" }]);
  });
  it("is named with the reason, and only where it is missing", async () => {
    await makeSite("s1", { currency: "EUR" }); await paid("s1", 100, "EUR"); expect(await missing("s1")).toBeNull();
    await paid("s1", 12.5, "USD"); await paid("s1", 7.5, "USD"); await paid("s1", 5, "SEK"); await paid("s1", 9, "USD", { ts: at("2026-08-02") });
    expect(await missing("s1")).toEqual({ why: "off", amounts: [{ currency: "USD", payments: 2, amount: 20 }, { currency: "SEK", payments: 1, amount: 5 }] });
    await sql("update frondsight.sites set convert = true"); expect((await missing("s1"))!.why).toBe("later");
    await sql("update frondsight.events set currency = 'NGN' where currency = 'SEK'"); expect((await missing("s1"))!.why).toBe("none");
    await sql("truncate frondsight.rates"); expect((await missing("s1"))!.why).toBe("later");
  });
  it("is counted with one press, in the currency of the site or in the one that it sells in", async () => {
    await makeSite("s1", { currency: "EUR" }); const ann = await signedIn(await makeMember("ann@example.com")), sums = () => sql("select currency, sum(revenue)::float8 as sum from frondsight.events group by 1 order by 1"); await paid("s1", 12.5, "USD"); const before = await sums();
    expect(await ann.run(() => countedAnew("s1"))).toEqual({ ok: true, amounts: { payments: 1, subscriptions: 0, costs: 0 } });
    // The question before a change stands on a currency that there is.
    expect(await ann.run(() => countedAnew("s1", "usd"))).toMatchObject({ ok: true });
    for (const code of ["", "US", "U$D"]) expect(await ann.run(() => countedAnew("s1", code))).toMatchObject({ ok: false, error: expect.stringContaining("currency") });
    expect(await ann.run(() => countIn("s1", "EUR"))).toEqual({ ok: true }); expect(await sums()).toEqual([{ currency: "EUR", sum: euros(12.5, "2026-06-02") }]);
    expect(await ann.run(() => countIn("s1", "USD"))).toEqual({ ok: true }); expect(await sums()).toEqual(before); expect(await missing("s1")).toBeNull();
    expect(await ann.run(() => countIn("s1", "$1"))).toMatchObject({ ok: false });
  });
  it("comes out right when two people choose at once, and goes back to the cent", async () => {
    await makeSite("s1", { currency: "EUR" }); const ann = await signedIn(await makeMember("ann@example.com")), jo = await signedIn(await makeMember("jo@example.com"));
    for (let i = 0; i < 40; i++) await paid("s1", (i % 7 === 0 ? -1 : 1) * (i + .01), ["EUR", "USD", "SEK"][i % 3], { ts: at(`2026-0${1 + i % 9}-1${i % 10}`), dedupe: `x${i}` });
    await tx(db => saveSubscription(db, "s1", { id: "sub", source: "server", accountId: null, plan: "Growth", status: "active", currency: "USD", monthly: 19.99, startedAt: at("2026-03-02") }, at("2026-03-02")));
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, amount) values ('s1', '2026-04-02', '2026-04-02', 'Paid search', 'Paid search', 33.33)");
    const all = async () => JSON.stringify([await sql("select dedupe_key, revenue::text, currency, was::text, was_currency from frondsight.events order by dedupe_key"), await sql("select monthly::text, currency, was_monthly::text, was_currency from frondsight.subscriptions"), await sql("select monthly::text, was_monthly::text, was_currency from frondsight.subscription_changes order by at"), await sql("select amount::text, was::text, was_currency from frondsight.spend")]);
    const settle = async (code: string) => { expect(await ann.run(() => countIn("s1", code))).toEqual({ ok: true }); return all(); }, euro = await settle("EUR"), dollars = await settle("USD"); expect(dollars).not.toBe(euro);
    // What was paid for ads was in the currency that the site had then.
    expect(await sql("select was::float8 as was, was_currency, amount > was as more from frondsight.spend")).toEqual([{ was: 33.33, was_currency: "EUR", more: true }]);
    for (const pair of [["EUR", "USD"], ["USD", "EUR"], ["SEK", "EUR"], ["EUR", "EUR"]]) {
      expect(await Promise.all([ann.run(() => countIn("s1", pair[0])), jo.run(() => countIn("s1", pair[1]))])).toEqual([{ ok: true }, { ok: true }]);
      // Nothing is left in between: all of it is in the currency that the site has now.
      const [{ currency }] = await sql("select currency from frondsight.sites where id = 's1'"); expect(pair).toContain(currency); expect((await sql("select distinct currency from frondsight.events where revenue is not null")).map(row => row.currency)).toEqual([currency]);
      if (currency !== "SEK") expect(await all(), String(pair)).toBe(currency === "EUR" ? euro : dollars);
    }
    expect(await settle("SEK")).not.toBe(euro); expect(await settle("EUR")).toBe(euro);
  });
});
