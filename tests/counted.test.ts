import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Chore } from "../lib/chores/types.ts";
import { tx } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { saveSubscription, subscriptionById, type Subscription } from "../lib/ingest/subscriptions.ts";
import { amountsOf, APART, countAgain, counted, countedAll, countingOf, countSome, countSubscriptions, currenciesOf, decimalsOf, exchange, exchangeOf, moneyChanged, sellsIn, TO_COUNT, type Counting, type MoneySite, type Paid } from "../lib/money/counted.ts";
import { FIRST, forgetRates, isBankDay, keepRates, plusDays } from "../lib/money/rates.ts";
import { fromMinor } from "../lib/stripe/amounts.ts";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { asItIs, expectCounted } from "./recount.ts";

/** Always the same numbers between 0 and 1. */
const dice = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const STARTS = { USD: 1.069, JPY: 172.84, GBP: .83609, HUF: 366.55, SEK: 11.2555, ISK: 136, KRW: 1431.26, IDR: 18935.5, CHF: .9247 }, whole = { day: FIRST, currency: "EUR", rate: "1" };
/** Rates that go up and down a little, for every working day of the bank. */
function made(from = "2026-01-02", to = "2026-12-22") {
  const random = dice(7), now: Record<string, number> = { ...STARTS }, rates = [whole];
  for (let day = from; day <= to; day = plusDays(day, 1)) if (isBankDay(day)) for (const currency of Object.keys(now)) { now[currency] *= 1 + (random() - .5) / 50; rates.push({ day, currency, rate: String(Number(now[currency].toPrecision(6))) }); }
  return rates;
}
const flat = (day: string, rates: Record<string, string>) => keepRates(Object.entries(rates).map(([currency, rate]) => ({ day, currency, rate })));
const at = (text: string) => new Date(text), EUR: MoneySite = { currency: "EUR", convert: true }, NOW = at("2026-12-23T09:00:00Z");
/** What the owner of the chores would write, word for word. */
const money: Chore = { id: "money", everyMinutes: 5, sites: TO_COUNT, run: (site, { now, signal }) => countAgain(site!.id, { now, signal }) };
/** Runs it the way a scheduler does, until nobody has anything to do. Gives back how often. */
async function chore(now = NOW): Promise<number> {
  for (let turns = 0; ; turns++) {
    const due = await sql<{ id: string }>(money.sites!);
    if (!due.length) return turns;
    if (turns > 50) throw new Error("It never ends.");
    for (const { id } of due) {
      const done = await money.run((await siteById(id, true))!, { state: {}, now, signal: AbortSignal.timeout(20_000) });
      now = new Date(now.getTime() + (done!.again ?? 0) * 60_000);
    }
  }
}
const stateOf = async (site = "s1") => (await sql<{ state: Counting }>("select state from frondsight.chores where id = 'money' and site_id = $1", [site]))[0]?.state;
/** Changes the settings the way the page does. */
const set = (id: string, change: { currency?: string; convert?: boolean }) => tx(async db => {
  const { rows: [{ currency, convert }] } = await db.query("select currency, convert from frondsight.sites where id = $1", [id]);
  await db.query("update frondsight.sites set currency = $2, convert = $3 where id = $1", [id, change.currency ?? currency, change.convert ?? convert]);
  await moneyChanged(db, id, currency, change.currency ?? currency);
});
let made_ = 0;
const pay = (site: string, amount: number, currency: string, ts: string, more: Record<string, unknown> = {}) => insert("events", { site_id: site, ts: at(ts), name: amount < 0 ? "refund" : "invoice_paid", source: "stripe", revenue: amount, currency, dedupe_key: `st:in_${++made_}`, ...more });
const rows = (site = "s1") => sql("select id, revenue::text, currency, was::text, was_currency from frondsight.events where site_id = $1 and revenue is not null order by id", [site]);
const everything = async (site = "s1") => ({ events: await sql("select id, name, ts, revenue::text, currency, was::text, was_currency, props from frondsight.events where site_id = $1 order by id", [site]),
  subs: await sql("select id, monthly::text, currency, was_monthly::text, was_currency from frondsight.subscriptions where site_id = $1 order by id", [site]),
  facts: await sql("select subscription_id, at, monthly::text, was_monthly::text, was_currency from frondsight.subscription_changes where site_id = $1 order by 1, 2", [site]),
  costs: await sql("select id, amount::text, was::text, was_currency from frondsight.spend where site_id = $1 order by id", [site]) });

beforeEach(async () => { await reset(); await sql("truncate frondsight.rates"); forgetRates(); });
afterAll(stop);

describe("an amount in another currency", () => {
  it("is counted by the last rate before its day, to the cent, and keeps what it was", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069", SEK: "11.2555", JPY: "172.84", HUF: "366.55", ISK: "136", GBP: "0.83609" });
    // A Sunday. 49 / 1.069 = 45.83723
    expect(await counted(EUR, 49, "USD", at("2026-12-20T23:59:59Z"))).toEqual({ amount: 45.84, currency: "EUR", was: 49, wasCurrency: "USD", how: "counted", rate: .935454, from: "2026-12-18" });
    const to = async (currency: string, amount: number, from: string) => (await counted({ currency, convert: true }, amount, from, "2026-12-21")).amount;
    expect(await to("SEK", 49, "USD")).toBe(515.92);
    expect(await to("USD", 1000, "JPY")).toBe(6.18);
    expect(await to("JPY", 49.99, "USD")).toBe(8083);
    expect(await to("ISK", 10, "GBP")).toBe(1627);
    expect(await to("EUR", 9990, "HUF")).toBe(27.25);
    expect(await to("HUF", 27.25, "EUR")).toBe(9988.49);
    expect(await to("USD", 10, "EUR")).toBe(10.69);
  });
  it("is worth as much when it is given back, also at half a cent", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "2", SEK: "8" });
    const of = async (amount: number) => (await counted(EUR, amount, "USD", "2026-12-21")).amount;
    expect([await of(.01), await of(-.01), await of(.03), await of(-.03), await of(2.01)]).toEqual([.01, -.01, .02, -.02, 1.01]);
    // 0.57 / 2 = 0.285, which a computer holds as a little less.
    expect(await of(.57)).toBe(.29);
    expect(Object.is(await of(-.001), 0)).toBe(true);
  });
  it("says why it stays as it is", async () => {
    expect(await counted(EUR, 12.3456, "EUR", "2026-12-21")).toEqual({ amount: 12.346, currency: "EUR", was: null, wasCurrency: null, how: "same" });
    expect(await counted({ currency: "EUR" }, 49, "USD", "2026-12-21")).toEqual({ amount: 49, currency: "USD", was: null, wasCurrency: null, how: "off" });
    expect(await counted(EUR, 49, "USD", "2026-12-21")).toEqual({ amount: 49, currency: "USD", was: null, wasCurrency: null, how: "later" });
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" }); forgetRates();
    // A dinar has three decimals, and the bank has no rate for it.
    expect(await counted(EUR, 12.345, "KWD", "2026-12-21")).toEqual({ amount: 12.345, currency: "KWD", was: null, wasCurrency: null, how: "none" });
    expect(await counted({ currency: "KWD", convert: true }, 49, "USD", "2026-12-21")).toMatchObject({ amount: 49, currency: "USD", how: "none" });
    for (const how of ["off", "later", "none"] as const) expect(APART[how]("USD", "EUR")).toMatch(/^[A-Z].*USD.*\.$/);
  });
  it("never becomes something that no table can hold", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069", IDR: "18935.5" });
    const IDR: MoneySite = { currency: "IDR", convert: true };
    expect(await counted(IDR, 1e11, "USD", "2026-12-21")).toMatchObject({ amount: 1e11, currency: "USD", how: "none" });
    expect(await counted(IDR, 1e6, "USD", "2026-12-21")).toMatchObject({ amount: 17713283442.47, currency: "IDR" });
    expect(await counted(EUR, NaN, "USD", "2026-12-21")).toMatchObject({ amount: NaN, currency: "USD", how: "none" });
    expect(await counted(EUR, 1e-7, "USD", "2026-12-21")).toMatchObject({ amount: 0, was: 0, how: "counted" });
    expect(await counted(EUR, 49, "USD", "no day")).toMatchObject({ amount: 49, currency: "USD", how: "none" });
  });
  it("has the decimals that a payment provider gives it", () => {
    for (const currency of ["JPY", "KRW", "VND", "XAF", "KWD", "BHD", "TND", "USD", "SEK", "HUF"]) expect(10 ** decimalsOf(currency), currency).toBe(1 / fromMinor(1, currency));
    expect([decimalsOf("ISK"), decimalsOf("UGX")]).toEqual([0, 0]);
  });
  it("keeps what a subscription is worth a month more exactly, and a cost in its table", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069", JPY: "172.84" });
    expect(await counted(EUR, 49 / 12, "USD", "2026-12-21", { kind: "month" })).toMatchObject({ amount: 3.8197, was: 4.0833 });
    expect(await counted({ currency: "JPY", convert: true }, 49 / 12, "USD", "2026-12-21", { kind: "month" })).toMatchObject({ amount: 660.2035 });
    expect(await counted({ currency: "JPY", convert: true }, 10, "USD", "2026-12-21", { kind: "cost" })).toMatchObject({ amount: 1617, was: 10, wasCurrency: "USD" });
    // A cost has no currency of its own, so one that cannot be counted adds nothing.
    expect(await counted(EUR, 10, "KWD", "2026-12-21", { kind: "cost" })).toEqual({ amount: 0, currency: "EUR", was: 10, wasCurrency: "KWD", how: "none" });
    expect(await counted({ currency: "EUR" }, 10, "USD", "2026-12-21", { kind: "cost" })).toMatchObject({ amount: 0, was: 10, how: "off" });
    expect(await counted(EUR, 10, "EUR", "2026-12-21", { kind: "cost" })).toMatchObject({ amount: 10, was: null, how: "same" });
  });
});

/** The slow way: one payment after the other, in the arithmetic of the database, without anything of ours. */
const slowly = (site: string, currency: string) => sql<{ id: number; amount: string; currency: string }>(
  `with paid as materialized (select props ->> 'payment' as payment, min(ts) as ts from frondsight.events where site_id = $1 and source = 'stripe' and revenue > 0 and props ? 'payment' group by 1),
   p as materialized (select e.id, coalesce(e.was, e.revenue) as amount, coalesce(e.was_currency, e.currency) as currency, (coalesce(paid.ts, e.ts) at time zone 'UTC')::date as day
    from frondsight.events e left join paid on e.revenue < 0 and paid.payment = e.props ->> 'payment' where e.site_id = $1 and e.revenue is not null),
   r as (select p.*, case p.currency when 'EUR' then 1 else (select rate from frondsight.rates r where r.currency = p.currency and r.day < p.day and r.day >= p.day - 10 order by r.day desc limit 1) end as a,
      case $2 when 'EUR' then 1 else (select rate from frondsight.rates r where r.currency = $2 and r.day < p.day and r.day >= p.day - 10 order by r.day desc limit 1) end as b from p)
   select id, trim_scale(case when currency = $2 or a is null or b is null then amount else round(amount * b * 1e30 / a / 1e30, case when $2 in ('JPY', 'KRW', 'ISK') then 0 else 2 end) end)::text as amount, case when a is null or b is null then currency else $2 end as currency from r order by id`, [site, currency]);
const inTable = (site: string) => sql("select id, trim_scale(revenue)::text as amount, currency from frondsight.events where site_id = $1 and revenue is not null order by id", [site]);

describe("ten thousand payments of all kinds", () => {
  it("are worth what a slow count makes of them, in every currency, and come back to what they were", async () => {
    await keepRates(made());
    await makeSite("s1", { currency: "SEK" });
    const random = dice(1), currencies = [...Object.keys(STARTS), "EUR", "KWD", "AED"], list = Array.from({ length: 10_000 }, (_, i) => {
      const currency = currencies[Math.floor(random() * currencies.length)], places = decimalsOf(currency), size = 10 ** (random() * 5), back = i % 9 === 8;
      return { ts: new Date(Date.UTC(2026, 0, 1) + random() * 356 * 86_400_000), amount: Number(((back ? -1 : 1) * size).toFixed(places)) || 1, currency, payment: i % 3 ? `pi_${i - (back ? 5 : 0)}` : null };
    });
    // A refund is in the currency of its payment. Some give back more than was paid, and some a payment that is not here.
    list.forEach((row, i) => { if (row.amount < 0 && i >= 5) row.currency = list[i - 5].currency; });
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency, props) select 's1', t.ts, case when t.amount < 0 then 'refund' else 'invoice_paid' end, 'stripe', t.amount, t.currency, case when t.payment is null then '{}' else jsonb_build_object('payment', t.payment) end from unnest($1::timestamptz[], $2::numeric[], $3::text[], $4::text[]) as t (ts, amount, currency, payment)",
      [list.map(row => row.ts), list.map(row => row.amount), list.map(row => row.currency), list.map(row => row.payment)]);
    const first = await rows(), oneRate = await sql("select count(distinct (e.ts at time zone 'UTC')::date) as n from frondsight.events e");
    expect(oneRate[0].n).toBeGreaterThan(300);
    for (const currency of ["SEK", "EUR", "JPY"]) {
      await set("s1", { currency, convert: true });
      expect(await chore(), currency).toBeLessThan(5);
      expect(await inTable("s1"), currency).toEqual(await slowly("s1", currency));
    }
    // Before the first rate nothing can be counted. After it only what the bank does not know stands apart.
    const apart = (days: string) => sql(`select currency, count(was) as was from frondsight.events where site_id = 's1' and currency <> 'JPY' and ts ${days} '2026-01-03 00:00Z' group by 1 order by 1`);
    expect((await apart(">=")).map(row => [row.currency, row.was])).toEqual([["AED", 0], ["KWD", 0]]);
    expect((await apart("<")).length).toBeGreaterThan(2);
    await set("s1", { currency: "SEK", convert: false }); await chore();
    expect(await rows()).toEqual(first);
  }, 300_000);
});

describe("a refund", () => {
  beforeEach(async () => { await keepRates([whole]); await flat("2026-11-30", { USD: "1.25" }); await flat("2026-12-18", { USD: "1" }); });
  const all = (list: Paid[]) => tx(db => countedAll(db, "s1", list));
  it("takes the rate of the payment that it gives back, so that both are nothing together", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    await pay("s1", 40, "EUR", "2026-12-01T10:00:00Z", { was: 50, was_currency: "USD", props: { payment: "pi_1" } });
    const [, back, partly, alone, more] = await all([{ amount: 50, currency: "USD", at: at("2026-12-21T10:00:00Z") }, { amount: -50, currency: "USD", at: at("2026-12-21T10:00:00Z"), payment: "pi_1" }, { amount: -10, currency: "USD", at: "2026-12-21", payment: "pi_1" }, { amount: -10, currency: "USD", at: "2026-12-21", payment: "pi_unknown" }, { amount: -60, currency: "USD", at: "2026-12-21", payment: "pi_1" }]);
    expect(back).toMatchObject({ amount: -40, was: -50, from: "2026-11-30" });
    expect(partly).toMatchObject({ amount: -8 });
    expect(alone).toMatchObject({ amount: -10, from: "2026-12-18" });
    expect(more).toMatchObject({ amount: -48 });
  });
  it("is worked out the same way later on, and again once its payment is here", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    const back = await pay("s1", -50, "USD", "2026-12-21T10:00:00Z", { props: { payment: "pi_1" } });
    await chore();
    expect(await rows()).toMatchObject([{ revenue: "-50.000", currency: "EUR", was: "-50.000" }]);
    await pay("s1", 40, "EUR", "2026-12-01T10:00:00Z", { was: 50, was_currency: "USD", props: { payment: "pi_1" } });
    expect(await tx(db => countSome(db, "s1", [back.id]))).toBe(1);
    expect((await rows()).map(row => row.revenue)).toEqual(["-40.000", "40.000"]);
    expect(await tx(db => countSome(db, "s1", [back.id]))).toBe(0);
    expect(await tx(db => countSome(db, "s1", []))).toBe(0);
  });
});

describe("many amounts at once", () => {
  it("are counted by the settings of this moment, over the connection of whoever stores them", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
    const held = await makeSite("s1", { currency: "SEK" });
    await set("s1", { currency: "EUR", convert: true });
    expect(held.currency).toBe("SEK");
    let asked = 0;
    const list = await tx(db => countedAll({ query: (text, values) => { asked++; return db.query(text, values); } }, "s1", [{ amount: 49, currency: "USD", at: "2026-12-21" }, { amount: null, currency: null, at: "2026-12-21" }, { amount: 5, currency: "EUR", at: "2026-12-21" }, { amount: 0, currency: "USD", at: "2026-12-21" }]));
    expect(list).toMatchObject([{ amount: 45.84 }, null, { amount: 5, how: "same" }, { amount: 0, was: 0, wasCurrency: "USD" }]);
    expect(asked).toBeLessThanOrEqual(3);
    expect(await tx(db => countedAll({ query: () => { throw new Error("Nothing to ask."); } }, "s1", [{ amount: null, currency: null, at: "2026-12-21" }]))).toEqual([null]);
    expect(await tx(db => countedAll(db, "nobody", [{ amount: 1, currency: "USD", at: "2026-12-21" }]))).toEqual([null]);
  });
});

describe("counting again", () => {
  it("does nothing for a site that wants no other currencies", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
    await makeSite("s1", { currency: "EUR" }); await pay("s1", 49, "USD", "2026-12-21T10:00:00Z");
    expect(await sql(TO_COUNT)).toEqual([]);
    expect(await countingOf("s1")).toBeNull();
  });
  it("says nothing of it on a site that is new, or sells in its own currency alone", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
    await makeSite("s1", { currency: "EUR", convert: true }); expect(await countingOf("s1")).toBeNull();
    await pay("s1", 7, "EUR", "2026-12-21T09:00:00Z"); expect(await countingOf("s1")).toBeNull();
    await pay("s1", 49, "USD", "2026-12-21T10:00:00Z"); expect(await countingOf("s1")).toEqual({ waits: false, done: 0, all: 0 });
  });
  it("goes on where it stopped, newest first, and says how far it is", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" }); await flat("2026-12-21", { USD: "1.069" });
    await makeSite("s1", { currency: "EUR", convert: true });
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency) select 's1', timestamptz '2026-12-22 12:00Z' - (n / 3) * interval '1 second', 'invoice_paid', 'stripe', 49, 'USD' from generate_series(1, 2500) n");
    await pay("s1", 7, "EUR", "2026-12-21T09:00:00Z");
    expect(await countingOf("s1")).toEqual({ waits: false, done: 0, all: 0 });
    const counts = async () => (await sql("select count(*) filter (where currency = 'EUR') as eur, min(ts) filter (where currency = 'EUR' and was is not null) as down, max(ts) filter (where currency = 'USD') as up from frondsight.events"))[0];
    const progress: unknown[] = [];
    let turns = 0;
    for (;;) {
      const done = await countAgain("s1", { now: NOW, forMs: 0 }), { eur, down, up } = await counts(); turns++;
      if (up) { progress.push(await countingOf("s1")); if (down) { expect(down.getTime()).toBeGreaterThanOrEqual(up.getTime()); expect(eur).toBe(1 + (await stateOf()).done!); } }
      if (done.again !== 0) { expect(done.again).toBe(1); break; }
    }
    expect(turns).toBe(5);
    expect(progress).toEqual([0, 0, 1000, 2000].map(done => ({ waits: false, done, all: 2501 })));
    expect(await stateOf()).toEqual({ by: "EUR 1999-01-04", last: "2026-12-21", seen: NOW.toISOString(), part: "costs", twice: true });
    // Whoever still knew the old settings has stored a payment in the meantime. The second look finds it, and the page says nothing more about it.
    await pay("s1", 49, "USD", "2024-01-01T10:00:00Z"); await pay("s1", 49, "USD", "2026-12-21T10:00:00Z");
    expect(await countingOf("s1")).toBeNull();
    // But not before everybody who began to store before the change is done.
    expect(await countAgain("s1", { now: new Date(NOW.getTime() + 59_000) })).toEqual({ again: 1 });
    expect((await sql("select count(*) as n from frondsight.events where currency = 'USD'"))[0].n).toBe(2);
    expect(await countAgain("s1", { now: new Date(NOW.getTime() + 60_000) })).toEqual({});
    expect(await stateOf()).toEqual({ by: "EUR 1999-01-04", last: "2026-12-21", seen: NOW.toISOString() });
    // The one from 2024 has no rate, because the bank's rates here begin two years later.
    expect((await sql("select count(*) as n from frondsight.events where currency = 'USD'"))[0].n).toBe(1);
  });
  it("leaves out none of many payments in the same second", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
    await makeSite("s1", { currency: "EUR", convert: true });
    // Their ids go from four digits to five, as text 9999 would come after 10000.
    const [{ next }] = await sql("select greatest(9000, max(id) + 1)::int as next from (select id from frondsight.events union all select 0) e"), first = 10 ** String(next + 1500).length - 1500;
    await sql("insert into frondsight.events (id, site_id, ts, name, source, revenue, currency) overriding system value select n, 's1', '2026-12-21 12:00Z', 'invoice_paid', 'stripe', 49, 'USD' from generate_series($1::bigint, $1::bigint + 2999) n", [first]);
    await insert("spend", { site_id: "s1", first_day: "2026-12-21", last_day: "2026-12-21", channel: "Paid search", auto_channel: "Paid search", amount: 0, was: 10, was_currency: "USD" });
    await chore();
    expect(await sql("select currency, count(*) as n from frondsight.events group by 1")).toEqual([{ currency: "EUR", n: 3000 }]);
  });
  it("goes through more costs than fit into one step", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.25" });
    await makeSite("s1", { currency: "EUR", convert: true });
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, amount, was, was_currency) select 's1', '2026-12-21', '2026-12-21', 'Paid search', 'Paid search', 0, n, 'USD' from generate_series(1, 2500) n");
    await chore();
    expect((await sql("select count(*) as n, bool_and(amount = round(was / 1.25, 2)) as good from frondsight.spend"))[0]).toEqual({ n: 2500, good: true });
  });
  it("does not write what stays the same", async () => {
    await keepRates(made("2026-11-02"));
    await makeSite("s1", { currency: "EUR", convert: true });
    for (const [amount, currency] of [[49, "USD"], [5, "EUR"], [7, "KWD"], [0, "USD"]] as const) await pay("s1", amount, currency, "2026-12-21T10:00:00Z");
    const written = () => sql("select id, xmin::text from frondsight.events order by id"), before = await written();
    await chore();
    const after = await written();
    expect(after.map((row, i) => row.xmin === before[i].xmin)).toEqual([false, true, true, false]);
    await countAgain("s1", { now: NOW }); await countAgain("s1", { now: new Date(NOW.getTime() + 90_000) });
    expect(await written()).toEqual(after);
  });
  it("leaves alone what somebody has just written", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
    await makeSite("s1", { currency: "EUR", convert: true });
    const { id } = await pay("s1", 49, "USD", "2026-12-21T10:00:00Z");
    // Between the reading and the writing of a step, the same payment arrives again with another amount.
    await tx(async db => {
      let once = true;
      await countSome({ query: async (text, values) => { if (once && text.startsWith("update frondsight.events")) { once = false; await sql("update frondsight.events set revenue = 10, currency = 'EUR' where id = $1", [id]); } return db.query(text, values); } }, "s1", [id]);
    });
    expect(await rows()).toMatchObject([{ revenue: "10.000", currency: "EUR", was: null }]);
  });
  it("counts what waited for its rate once that has come, and only looks at the last days for it", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    await pay("s1", 49, "USD", "2026-12-22T10:00:00Z");
    // The bank has not been asked yet.
    expect(await sql(TO_COUNT)).toEqual([]);
    expect(await countingOf("s1")).toEqual({ waits: true });
    expect(await countAgain("s1", { now: NOW })).toEqual({});
    expect(await stateOf()).toEqual({});
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" }); forgetRates();
    await chore();
    expect(await rows()).toMatchObject([{ revenue: "49.000", currency: "USD" }]);
    const old = await pay("s1", 49, "USD", "2026-01-05T10:00:00Z");
    await flat("2026-12-21", { USD: "1.07" }); await flat("2026-01-02", { USD: "1.2" }); forgetRates();
    expect(await sql(TO_COUNT)).toEqual([{ id: "s1" }]);
    // That is a look at a few days, so the page says nothing about it.
    expect(await countingOf("s1")).toBeNull();
    await chore(at("2026-12-24T09:00:00Z"));
    expect(await rows()).toMatchObject([{ revenue: "45.790", currency: "EUR" }, { id: old.id, currency: "USD" }]);
    expect(await sql(TO_COUNT)).toEqual([]);
    expect(await stateOf()).toMatchObject({ last: "2026-12-21" });
  });
  it("begins again when all the years have come", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    await pay("s1", 49, "USD", "2026-12-22T10:00:00Z"); await pay("s1", 49, "USD", "2020-03-04T10:00:00Z");
    await flat("2026-12-21", { USD: "1.07" }); forgetRates(); await chore();
    expect((await rows()).map(row => row.currency)).toEqual(["EUR", "USD"]);
    await keepRates([whole]); await flat("2020-03-03", { USD: "1.1117" }); forgetRates();
    await chore();
    expect((await rows()).map(row => row.revenue)).toEqual(["45.790", "44.080"]);
  });
  it("can be done twice at the same moment, and by a page and a chore", async () => {
    await keepRates(made("2026-11-02"));
    await makeSite("s1", { currency: "EUR", convert: true });
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency) select 's1', timestamptz '2026-12-22 12:00Z' - n * interval '1 hour', 'invoice_paid', 'stripe', n, case when n % 2 = 0 then 'USD' else 'JPY' end from generate_series(1, 1000) n");
    await Promise.all([1, 2, 3].map(() => countAgain("s1", { now: NOW })));
    expect(await inTable("s1")).toEqual(await slowly("s1", "EUR"));
  });
  it("stops when its time is up", async () => {
    await keepRates([whole]); await makeSite("s1", { currency: "EUR", convert: true });
    expect(await countAgain("s1", { now: NOW, signal: AbortSignal.abort() })).toEqual({ again: 0 });
    expect(await stateOf()).toMatchObject({ part: "subscriptions" });
  });
  it("notices in the middle that the currency was changed, and back again", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069", SEK: "10" });
    await makeSite("s1", { currency: "SEK", convert: true });
    await sql("insert into frondsight.events (site_id, ts, name, source, revenue, currency) select 's1', timestamptz '2026-12-21 12:00Z' - n * interval '1 second', 'invoice_paid', 'stripe', 49, 'USD' from generate_series(1, 2100) n");
    await chore();
    const first = await rows(), currencies = async () => (await sql("select currency, count(*) as n from frondsight.events group by 1 order by 1")).map(row => [row.currency, row.n]);
    await set("s1", { currency: "EUR" });
    for (let i = 0; i < 3; i++) await countAgain("s1", { now: NOW, forMs: 0 });
    expect(await currencies()).toEqual([["EUR", 1000], ["SEK", 1100]]);
    await set("s1", { currency: "SEK" });
    await chore();
    expect(await rows()).toEqual(first);
  });
  it("waits for a change that is being made right now, and then goes by the new settings", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.069", SEK: "10" });
    await makeSite("s1", { currency: "SEK", convert: true }); await pay("s1", 49, "USD", "2026-12-21T10:00:00Z"); await chore();
    let work: Promise<unknown> = Promise.resolve();
    await tx(async db => {
      await db.query("update frondsight.sites set currency = 'EUR' where id = 's1'"); await moneyChanged(db, "s1", "SEK", "EUR");
      work = countAgain("s1", { now: NOW }); await new Promise(resolve => setTimeout(resolve, 200));
    });
    await work;
    expect(await rows()).toMatchObject([{ revenue: "45.840", currency: "EUR", was: "49.000" }]);
  });
  it("works for many customers in one place, and only for the site that it is about", async () => {
    const back = hostedOn();
    try {
      await keepRates([whole]); await flat("2026-12-18", { USD: "1.069" });
      for (const id of ["s1", "s2"]) { await makeSite(id, { currency: "EUR", convert: true }); await pay(id, 49, "USD", "2026-12-21T10:00:00Z", { props: { payment: "pi_1" } }); }
      await countAgain("s1", { now: NOW });
      expect((await rows("s1"))[0].currency).toBe("EUR");
      expect((await rows("s2"))[0].currency).toBe("USD");
    } finally { back(); }
  });
});

describe("the currency of a site, changed", () => {
  const cost = (amount: number, first_day: string, more: Record<string, unknown> = {}) => insert("spend", { site_id: "s1", first_day, last_day: first_day, channel: "Paid search", auto_channel: "Paid search", amount, ...more });
  const costs = async () => (await sql("select amount::text, was::text, was_currency from frondsight.spend order by first_day, amount")).map(row => [row.amount, row.was, row.was_currency]);
  it("takes what was paid for ads along, by the rate of the first day", async () => {
    await keepRates([whole]); await flat("2026-11-30", { SEK: "10", USD: "1.25" }); await flat("2026-12-18", { SEK: "11.2555", USD: "1.069" });
    await makeSite("s1", { currency: "SEK" });
    await cost(1000, "2026-12-01", { last_day: "2026-12-20" }); await cost(1000, "2026-12-21");
    const first = await everything();
    await set("s1", { currency: "EUR", convert: true });
    // Until it is counted it adds nothing, rather than ten times too much.
    expect(await costs()).toEqual([["0.00", "1000.00", "SEK"], ["0.00", "1000.00", "SEK"]]);
    await chore();
    expect(await costs()).toEqual([["100.00", "1000.00", "SEK"], ["88.85", "1000.00", "SEK"]]);
    await set("s1", { currency: "USD" }); await chore();
    expect(await costs()).toEqual([["125.00", "1000.00", "SEK"], ["94.98", "1000.00", "SEK"]]);
    await set("s1", { currency: "SEK" });
    expect(await costs()).toEqual([["1000.00", null, null], ["1000.00", null, null]]);
    await chore();
    expect(await everything()).toEqual(first);
  });
  it("leaves the costs apart where nothing is converted, and finds the way back without a rate", async () => {
    await makeSite("s1", { currency: "SEK" }); await cost(1000, "2026-12-01"); await cost(50, "2026-12-02", { was: 5, was_currency: "USD" });
    await set("s1", { currency: "EUR" }); await chore();
    expect(await costs()).toEqual([["0.00", "1000.00", "SEK"], ["0.00", "5.00", "USD"]]);
    await set("s1", { currency: "USD" });
    expect(await costs()).toEqual([["0.00", "1000.00", "SEK"], ["5.00", null, null]]);
    await set("s1", { currency: "SEK" });
    expect(await costs()).toEqual([["1000.00", null, null], ["0.00", "5.00", "USD"]]);
  });
  it("is noticed when it is changed back before anybody has looked", async () => {
    await keepRates([whole]); await flat("2026-11-30", { SEK: "10", USD: "1.25" });
    await makeSite("s1", { currency: "SEK", convert: true }); await cost(80, "2026-12-01", { was: 10, was_currency: "USD" }); await chore();
    await set("s1", { currency: "EUR" }); await set("s1", { currency: "SEK" });
    expect(await costs()).toEqual([["0.00", "10.00", "USD"]]);
    expect((await sql("select next_at <= now() as soon from frondsight.chores"))[0].soon).toBe(true);
    await chore();
    expect(await costs()).toEqual([["80.00", "10.00", "USD"]]);
  });
});

describe("a subscription", () => {
  const sub = (over: Partial<Subscription> = {}): Subscription => ({ id: "st:sub_1", source: "stripe", accountId: null, customerId: "cus_1", plan: "Pro", status: "active", currency: "USD", monthly: 40, startedAt: at("2026-06-02T10:00:00Z"), props: { interval: "month" }, ...over });
  /** It began at 40, went to 60 and ended, all in dollars, while the dollar lost a fifth. */
  async function story(id = "st:sub_1") {
    await tx(async db => {
      await saveSubscription(db, "s1", sub({ id }), at("2026-06-02T10:00:00Z"), NOW);
      await saveSubscription(db, "s1", sub({ id, monthly: 60, plan: "Team" }), at("2026-09-02T10:00:00Z"), NOW);
      await saveSubscription(db, "s1", sub({ id, monthly: 60, plan: "Team", status: "ended", endedAt: at("2026-12-02T10:00:00Z") }), at("2026-12-02T10:00:00Z"), NOW);
    });
  }
  beforeEach(async () => { await keepRates([whole]); for (const [day, rate] of [["2026-06-01", "1.25"], ["2026-09-01", "1.4"], ["2026-12-01", "1.5"]]) await flat(day, { USD: rate, SEK: "10" }); });
  it("keeps one rate for all that it was ever worth, and its events tell the same", async () => {
    await makeSite("s1", { currency: "EUR" }); await story();
    const before = await everything();
    await set("s1", { convert: true }); await chore();
    const now = await everything();
    expect(now.subs).toEqual([{ id: "st:sub_1", monthly: "48.0000", currency: "EUR", was_monthly: "60", was_currency: "USD" }]);
    expect(now.facts.map(({ monthly, was_monthly, was_currency }) => [monthly, was_monthly, was_currency])).toEqual([["32.0000", "40", "USD"], ["48.0000", "60", "USD"], ["0.0000", "0", "USD"]]);
    expect(now.events.map(({ name, props }) => [name, props])).toEqual([
      ["subscription_started", { customer: "cus_1", plan: "Pro", interval: "month", monthly: 32 }], ["subscription_upgraded", { customer: "cus_1", plan: "Team", interval: "month", monthly: 48, before: 32 }], ["subscription_ended", { customer: "cus_1", plan: "Team", before: 48 }]]);
    expect(now.events.map(({ id }) => id)).toEqual(before.events.map(({ id }) => id));
    await set("s1", { currency: "SEK" }); await chore();
    expect((await everything()).subs[0]).toMatchObject({ monthly: "480.0000", currency: "SEK", was_monthly: "60" });
    await set("s1", { convert: false }); await chore();
    expect(await everything()).toEqual(before);
  });
  it("takes up as much room as the meter says, also when a number in its events has become longer", async () => {
    const back = hostedOn();
    try {
      const workspace = await workspaceIn("active"); await makeSite("s1", { currency: "EUR", workspace_id: workspace }); await story(); await asItIs(workspace);
      for (const change of [{ convert: true }, { currency: "SEK" }]) { await set("s1", change); await chore(); expect((await everything()).events[0].props.monthly).toBe(change.convert ? 32 : 320); await expectCounted(workspace); }
    } finally { back(); }
  });
  it("in the currency of the site, or in one without a rate, is not touched", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    await tx(async db => { for (const [id, currency] of [["st:sub_eur", "EUR"], ["st:sub_kwd", "KWD"]]) await saveSubscription(db, "s1", sub({ id, currency, monthly: 12.345 }), at("2026-06-02T10:00:00Z"), NOW); });
    const written = () => sql("select 's' as t, id, xmin::text from frondsight.subscriptions union all select 'c', subscription_id, xmin::text from frondsight.subscription_changes union all select 'e', dedupe_key, xmin::text from frondsight.events order by 1, 2"), before = await written();
    await chore();
    expect(await written()).toEqual(before);
  });
  it("can be counted by itself, with a bill that arrived in its own currency", async () => {
    await makeSite("s1", { currency: "EUR", convert: true }); await story(); await story("st:sub_2"); await chore();
    await insert("subscription_changes", { site_id: "s1", subscription_id: "st:sub_1", at: at("2026-10-02T10:00:00Z"), monthly: 80, plan: "Team", how: "bill" });
    expect(await tx(db => countSubscriptions(db, "s1", ["st:sub_1"], NOW))).toBe(1);
    expect((await everything()).facts.filter(row => row.subscription_id === "st:sub_1").map(row => row.monthly)).toEqual(["32.0000", "48.0000", "64.0000", "0.0000"]);
    expect(await tx(db => countSubscriptions(db, "s1", ["st:sub_1", "st:sub_2", "st:unknown"], NOW))).toBe(0);
  });
  it("has one exchange for whoever stores it", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    const by = await tx(db => exchangeOf(db, "s1", "USD", at("2026-06-02T10:00:00Z")));
    expect([by.how, by.from, by.of(40, "month").amount, by.of(60, "month").amount, by.of(0, "month").amount]).toEqual(["counted", "2026-06-01", 32, 48, 0]);
    expect((await tx(db => exchangeOf(db, "nobody", "USD", NOW))).of(40, "month")).toMatchObject({ amount: 40, currency: "USD", how: "same" });
    expect((await exchange(EUR, "USD", "2026-06-02")).of("40.00", "month")).toMatchObject({ amount: 32 });
  });
  it("goes in steps when there are many", async () => {
    await makeSite("s1", { currency: "EUR", convert: true });
    await sql("insert into frondsight.subscriptions (site_id, id, source, plan, status, currency, monthly, started_at) select 's1', 'st:sub_' || n, 'stripe', 'Pro', 'active', 'USD', n, '2026-06-02' from generate_series(1, 2300) n");
    await sql("insert into frondsight.subscription_changes (site_id, subscription_id, at, monthly, plan, how) select site_id, id, started_at, monthly, plan, 'start' from frondsight.subscriptions");
    await chore();
    expect((await sql("select count(*) as n, bool_and(s.monthly = round(s.was_monthly / 1.25, 4) and s.currency = 'EUR' and c.monthly = s.monthly and c.was_monthly = s.was_monthly) as good from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id"))[0]).toEqual({ n: 2300, good: true });
    // Whoever goes on working with it gets what it was.
    expect(await subscriptionByIdIn("st:sub_7")).toMatchObject({ monthly: 7, currency: "USD" });
  });
  const subscriptionByIdIn = (id: string) => tx(db => subscriptionById(db, "s1", id));
});

describe("the currencies of a site", () => {
  it("say what was counted, what stands apart, and whether it sells in another one", async () => {
    await keepRates([whole]); await flat("2026-12-18", { USD: "1.25" });
    const site = await makeSite("s1", { currency: "EUR", convert: true });
    for (let i = 0; i < 18; i++) await pay("s1", 10, "USD", "2026-12-21T10:00:00Z");
    await pay("s1", 3.5, "KWD", "2026-12-21T10:00:00Z"); await pay("s1", 7, "EUR", "2026-11-21T10:00:00Z");
    await chore();
    const all = await currenciesOf(site);
    expect(all).toEqual([{ currency: "USD", payments: 18, amount: 180, counted: 144, apart: 0 }, { currency: "EUR", payments: 1, amount: 7, counted: 7, apart: 0 }, { currency: "KWD", payments: 1, amount: 3.5, counted: 0, apart: 1 }]);
    expect((await currenciesOf(site, { from: at("2026-11-01"), to: at("2026-12-01") })).map(row => row.currency)).toEqual(["EUR"]);
    expect(await amountsOf("s1")).toEqual({ payments: 20, subscriptions: 0, costs: 0 });
    expect(sellsIn(all, "EUR")).toBe("USD");
    expect(sellsIn(all, "USD")).toBeNull();
    expect(sellsIn(all.slice(1), "EUR")).toBeNull();
    expect(sellsIn([], "EUR")).toBeNull();
  });
});
