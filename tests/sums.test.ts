import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { bankDayBefore, forgetRates, isBankDay, keepRates, plusDays } from "../lib/money/rates.ts";
import { customerOf } from "../lib/payments/common.ts";
import { save } from "../lib/payments/keep.ts";
import { countBoth, countOnce, lookTwice, toldAll, twiceOf } from "../lib/payments/twice.ts";
import type { Dispute, Other, Payment, Refund, Told } from "../lib/payments/types.ts";
import { listAccounts, productTotals } from "../lib/query/accounts.ts";
import { MODELS, type Model } from "../lib/query/attribution-math.ts";
import { moneyReport, moneyTotals, sourceReport } from "../lib/query/attribution.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { stripeClient } from "../lib/stripe/client.ts";
import { connectStripe } from "../lib/stripe/connect.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readStripe } from "../lib/stripe/run.ts";
import { parseMapping } from "../lib/sync/mapping.ts";
import { syncSource } from "../lib/sync/run.ts";
import { customer, dispute, FakeStripe, price, session, shopAt } from "./fake-stripe.ts";
import { admin, from, hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";

/*
 * A shop whose books are known to the cent. A webhook, a key, the shop's own server and its own database all tell of the same
 * money, in any order and more than once. In the end every report has to say what a slow, plain sum over the books says.
 */

const NOW = new Date("2026-12-22T12:00:00Z"), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, KEY = "rk_live_working1234567890", quick = (key: string) => stripeClient(key, async () => {});

/** One line of the books. Amounts are whole cents in here, so nothing is lost while they are added up. */
interface Row { /** Who else but the books says so. */ by?: "server" | "sync"; /** Whose money it is. Null for a guest. */ who: string | null; at: number; cents: number; currency: string; /** For what went back: when it had come in. That day's rate counts. */ of?: number; /** Which payment of a subscription it is, as the provider says it. Of anything else nobody says that. */ said?: "new" | "renewal" }

/** What a euro was worth on a day, in thousandths of the other currency. It is another number on every day, so whoever takes the wrong one is seen. */
const RATES: Record<string, (day: string) => number> = { USD: day => 1_000 + Number(day.slice(5, 7)) * 10 + Number(day.slice(8)), SEK: day => 10_000 + Number(day.slice(5, 7)) * 100 + Number(day.slice(8)) * 10 };
/** What a line adds to the revenue of a site in euros, in cents, by the last rate that was known when its day began. Null when it stands apart. */
function worth({ at, of = at, cents, currency }: Row, convert: boolean): number | null {
  if (currency === "EUR") return cents;
  if (!convert) return null;
  const rate = RATES[currency](bankDayBefore(new Date(of).toISOString().slice(0, 10)));
  return Math.sign(cents) * Math.floor((2 * Math.abs(cents) * 1_000 + rate) / (2 * rate));
}

const add = (sums: Record<string, number>, name: string, cents: number) => { sums[name] = (sums[name] ?? 0) + cents; };
/** The slow, plain sum of the lines between two moments: what is new, what came again, what went back, and by where the payers came from. */
function plain(all: Row[], begin: number, end: number, convert: boolean, came: Map<string, string>, left: Set<string>) {
  const rows = all.filter(({ who }) => !who || !left.has(who)), first = new Map<string, number>();
  for (const row of rows) if (row.who && (worth(row, convert) ?? 0) > 0) first.set(row.who, Math.min(first.get(row.who) ?? Infinity, row.at));
  const sum = { revenue: 0, fresh: 0, repeat: 0, refunds: 0, unlinked: 0 }, others: Record<string, number> = {}, channels: Record<string, number> = {}, accounts: Record<string, number> = {}, payers = new Set<string>();
  for (const row of rows) {
    if (row.at < begin || row.at >= end) continue;
    const cents = worth(row, convert); if (cents === null) { add(others, row.currency, row.cents); continue; }
    sum.revenue += cents; if (!row.who) sum.unlinked += cents; else { add(accounts, row.who, cents); if (cents > 0) payers.add(row.who); }
    if (cents < 0) sum.refunds += cents; else if (row.said ? row.said === "new" : row.who && row.at === first.get(row.who)) sum.fresh += cents; else sum.repeat += cents;
    add(channels, (row.who && came.get(row.who)) || "(unknown)", cents);
  }
  return { ...sum, payers: payers.size, others, channels, accounts };
}
const cents = (amount: number) => Math.round(amount * 100) + 0;
/** A list by its names, without the ones that come to nothing. */
const listed = <T>(rows: Iterable<T>, name: (row: T) => string, amount: (row: T) => number) => Object.fromEntries([...rows].map(row => [name(row), cents(amount(row))] as const).filter(([, sum]) => sum).sort(([a], [b]) => (a < b ? -1 : 1)));
const sorted = (sums: Record<string, number>) => Object.fromEntries(Object.entries(sums).filter(([, sum]) => sum).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The same dice every time, or a failure could never be looked at. */
const dice = (seed: number) => { let state = seed * 7_919 + 1; return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647; };
function mixed<T>(list: readonly T[], roll: () => number): T[] { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(roll() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; }

const nobody = { customer: null, account: null, user: null, external: null, hints: [], visit: null, datafast: null };
const nothing = (): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [] });
const OTHERS: Other[] = ["polar", "paddle", "dodo", "creem", "woocommerce", "shopify"], CURRENCIES = ["EUR", "EUR", "USD", "SEK"];

/** A year of a shop that sells everywhere at once: its books, and what everybody tells of them. */
function yearOf(seed: number, stripe: FakeStripe) {
  const roll = dice(seed), whole = (low: number, high: number) => low + Math.floor(roll() * (high - low + 1)), oneOf = <T>(list: readonly T[]) => list[whole(0, list.length - 1)], some = (share: number) => roll() < share, letters = (n: number, of = "0123456789abcdef") => Array.from({ length: n }, () => oneOf([...of])).join("");
  const books: Row[] = [], copies: Row[] = [], came = new Map<string, string>(), visits: { key: string; at: number; ad: boolean; who: string | null }[] = [], server: Record<string, unknown>[] = [], table: Record<string, unknown>[] = [], pages = new Map<Other, Told>(OTHERS.map(name => [name, nothing()]));
  const shop = shopAt(stripe), sec = (at: number) => at / 1_000, iso = (at: number) => new Date(at).toISOString(), moment = (low: number, high: number) => Math.floor((NOW.getTime() - whole(low * DAY, high * DAY)) / 1_000) * 1_000, amount = () => whole(300, 90_000);
  let people = 0, orders = 1_000;
  /** Payments that a bank took back for good. */
  const taken = new Set<string>();

  /** Somebody opens the site some days before they pay for the first time, half of them after an ad. Gives the name of that visit. */
  const visit = (who: string, before: number, told: boolean) => { const key = `visit-${seed}-${String(++people).padStart(4, "0")}`, ad = some(.5); visits.push({ key, at: before - whole(1, 9) * DAY, ad, who: told ? null : who }); came.set(who, ad ? "Paid search" : "Direct"); return key; };

  /** What the shop says about a line of its books: from its server, from its database, from both, or not at all. It names the number of the provider, or whose it is. */
  function own(row: Row, number: string, sure: boolean) {
    // Both have to say whose it is, so nobody but the provider ever tells of a guest.
    const id = `${row.cents < 0 ? "back" : "order"}-${++orders}`, way = row.who ? whole(0, 5) : 5;
    if (way < 4 && way !== 1) {
      const at = row.at + whole(0, 90) * 1_000, named = sure || some(.5), inside = named && some(.5); copies.push({ by: "server", who: row.who, at, cents: row.cents, currency: row.currency });
      server.push({ event: row.cents < 0 ? "refund" : "invoice_paid", id: inside ? `${row.cents < 0 ? "refund" : "invoice"}:${number}` : id, revenue: row.cents / 100, currency: row.currency, timestamp: iso(at), accountId: row.who, ...(named && !inside ? { props: { number } } : {}) });
    }
    if (way > 0 && way < 3) { const at = row.at + whole(0, 90) * 1_000; copies.push({ by: "sync", who: row.who, at, cents: row.cents, currency: row.currency }); table.push({ id, number: sure || some(.5) ? number : null, account: row.who, cents: row.cents, currency: row.currency, paid_at: iso(at) }); }
  }
  /** Writes a payment into the books, and now and then what went back of it. */
  function enter(who: string | null, at: number, sum: number, currency: string, number: string, { sure = false, said, back, lost }: { sure?: boolean; said?: Row["said"]; back?: (cents: number, at: number) => string; lost?: (at: number) => void }) {
    const row: Row = { who, at, cents: sum, currency, said }; books.push(row); own(row, number, sure);
    const later = at + whole(1, 20) * DAY; if (later > NOW.getTime() - 2 * DAY) return;
    if (back && some(.2)) { const part = some(.4) ? sum : whole(1, sum); const no = back(part, later), gone: Row = { who, at: later, cents: -part, currency, of: at }; books.push(gone); own(gone, no, true); }
    else if (lost && some(.12)) { lost(later); books.push({ who, at: later, cents: -sum, currency, of: at }); }
  }

  // Stripe: subscriptions with a trial and with invoices that are paid in parts, a checkout, a form of one's own, and guests.
  const lose = (made: any, at: number) => { const lost = dispute(made, made.amount, iso(at)); stripe.add("/v1/disputes", lost); shop.tell("charge.dispute.closed", lost, sec(at + 3 * HOUR)); };
  const at = (made: any, sure = false) => ({ sure, back: (part: number, when: number) => { shop.gave(made, part, sec(when)); return made.payment_intent as string; }, lost: (when: number) => lose(made, when) });
  const buyer = (start: number, named: boolean) => { const who = named ? `a${seed}-${++people}` : null, made = stripe.add("/v1/customers", customer(iso(start - HOUR), named && some(.5) ? { account_id: who! } : {})); return { made, who: who ?? (made.id as string) }; };
  const subscribed = (who: { made: any; who: string }, start: number, named: boolean) => {
    const currency = oneOf(CURRENCIES), sum = amount(), trial = some(.3) ? 14 * DAY : 0, of = shop.plan(who.made, price(sum, { currency: currency.toLowerCase() }), sec(start), { currency: currency.toLowerCase(), metadata: named ? { account_id: who.who } : {}, ...(trial ? { trial_start: sec(start), trial_end: sec(start + trial) } : {}) });
    if (trial) shop.billed(of, 0, sec(start), "subscription_create", undefined, currency.toLowerCase());
    for (let n = 0, when = start + trial; when < NOW.getTime() - DAY && n < 9; n++, when += 30 * DAY + whole(0, 3) * HOUR) {
      const paid = some(.2) ? whole(200, sum) : sum, first = paid > 600 && some(.2) ? whole(200, paid - 200) : paid, parts: [number, number][] = first < paid ? [[first, sec(when - 2 * DAY)], [paid - first, sec(when)]] : [[paid, sec(when)]];
      const bill = shop.billed(of, paid, sec(when), n || trial ? "subscription_cycle" : "subscription_create", parts, currency.toLowerCase());
      // The shop knows an invoice and not in how many parts it was paid. So it tells of the whole one, by its number.
      if (parts.length > 1) { for (const [part, then] of parts) books.push({ who: who.who, at: then * 1_000, cents: part, currency, said: n ? "renewal" : "new" }); own({ who: who.who, at: when, cents: paid, currency }, bill.id, true); }
      else enter(who.who, when, paid, currency, bill.id, { ...at(shop.chargeOf(bill)), said: n ? "renewal" : "new" });
    }
  };
  const bought = (who: { made: any; who: string } | null, when: number, reference: string | null, form = false) => {
    const currency = oneOf(CURRENCIES), sum = amount(), made = shop.paid(sum, sec(when), who?.made ?? null, { currency: currency.toLowerCase(), metadata: form ? { order: "7" } : {} });
    if (!form) shop.tell("checkout.session.completed", stripe.add("/v1/checkout/sessions", session(iso(when - MINUTE), { amount_total: sum, currency: currency.toLowerCase(), customer: who?.made.id ?? null, payment_intent: made.payment_intent, client_reference_id: reference })), sec(when));
    enter(who?.who ?? null, when, sum, currency, made.payment_intent, at(made));
  };
  for (let i = 0; i < 5; i++) { const start = moment(40, 330), who = buyer(start, i < 4); if (i < 3) visit(who.who, start - 2 * DAY, false); subscribed(who, start, i < 4); }
  for (let i = 0; i < 6; i++) { const start = moment(3, 300), who = buyer(start, i < 3); bought(who, start, i < 3 ? who.who : i < 5 ? `fs_visit_${visit(who.who, start, true)}` : null); if (i % 2 && start < NOW.getTime() - 40 * DAY) bought(who, start + whole(2, 30) * DAY, null, true); }
  for (let i = 0; i < 3; i++) bought(null, moment(3, 300), null, i === 2);

  // The six others. A shop on WooCommerce or Shopify takes its cards through the same Stripe account, so Stripe tells of its orders as well.
  const numbers: Record<Other, () => string> = { polar: () => `${letters(8)}-${letters(4)}-4${letters(3)}-8${letters(3)}-${letters(12)}`, paddle: () => `txn_01${letters(24)}`, dodo: () => `pay_${letters(20)}`, creem: () => `tran_${letters(20)}`, woocommerce: () => String(++orders), shopify: () => `6${letters(12, "0123456789")}` };
  function sold(provider: Other, who: { customer: string | null; who: string | null }, when: number, more: Partial<Payment>, sum = amount(), currency = oneOf(CURRENCIES)) {
    const page = pages.get(provider)!, id = numbers[provider](), card = (provider === "woocommerce" || provider === "shopify") && some(.7) ? shop.paid(sum, sec(when) + (provider === "shopify" ? whole(0, 40) : 0), some(.5) ? stripe.add("/v1/customers", customer(iso(when - MINUTE))) : null, { currency: currency.toLowerCase() }) : null;
    page.payments.push({ ...nobody, id, customer: who.customer, at: new Date(when), amount: sum / 100, currency, reason: null, subscription: null, products: [{ id: "p1", name: "Handbook" }], checkout: null, test: false, ...(card ? { stripe: { ids: provider === "woocommerce" ? [card.payment_intent] : [] } } : {}), ...more });
    // Whoever orders in a shop on WooCommerce without signing up is an order there, and not a person.
    enter(who.who ?? (provider === "woocommerce" ? customerOf(provider, `order_${id}`) : null), when, sum, currency, id, {
      said: more.reason === "new" || more.reason === "renewal" ? more.reason : undefined,
      back: (part, then) => { const no = numbers[provider](); page.refunds.push({ id: no, at: new Date(then), amount: part / 100, currency, payment: id, customer: who.customer, state: "done", test: false }); if (card) shop.gave(card, part, sec(then)); return no; },
      // The bank takes it back from whoever took the card.
      lost: then => { taken.add(id); if (card) lose(card, then); else page.disputes.push({ id: numbers[provider](), at: new Date(then), amount: sum / 100, currency, payment: id, customer: who.customer, state: "lost", test: false }); },
    });
  }
  for (const provider of OTHERS) {
    for (let i = 0; i < 5; i++) {
      // The last one never says who they are, so they stand here under their number over there.
      const id = String(++people), start = moment(30, 320), who = { customer: id, who: i < 4 ? `a${seed}-${id}` : customerOf(provider, id) }, told = i % 2 === 0, key = i === 1 ? null : visit(who.who, start, told), first = { account: i < 4 ? who.who : null, visit: told ? key : null };
      if (i > 1) { sold(provider, who, start, first); if (i === 2) sold(provider, who, start + whole(1, 25) * DAY, {}); continue; }
      const subscription = `sub_${letters(16)}`, sum = amount(), currency = oneOf(CURRENCIES);
      for (let n = 0, when = start; when < NOW.getTime() - DAY && n < 8; n++, when += 30 * DAY) sold(provider, who, when, { subscription, reason: n ? "renewal" : "new", ...(n ? {} : first) }, sum, currency);
    }
    const page = pages.get(provider)!; sold(provider, { customer: null, who: null }, moment(3, 300), {});
    // What changes nothing: a test, a refund that nobody has decided about, one that was called back, and a buyer whose bank said no.
    const some = page.payments.find(({ id }) => !taken.has(id))!; page.payments.push({ ...some, id: numbers[provider](), test: true, stripe: undefined }); for (const state of ["open", "off"] as const) page.refunds.push({ id: numbers[provider](), at: NOW, amount: 1, currency: some.currency, payment: some.id, customer: some.customer, state, test: false }); page.disputes.push({ id: numbers[provider](), at: NOW, amount: some.amount, currency: some.currency, payment: some.id, customer: some.customer, state: "won", test: false });
  }

  // Somebody who pays at two companies and by bank, somebody who only ever pays by bank, and a demo account that no report counts.
  const both = `a${seed}-both`, bank = (who: string, when: number) => { const row: Row = { who, at: when, cents: amount(), currency: oneOf(CURRENCIES) }; books.push(row); server.push({ event: "invoice_paid", id: `bank-${++orders}`, revenue: row.cents / 100, currency: row.currency, timestamp: iso(when), accountId: who }); };
  visit(both, NOW.getTime() - 200 * DAY, false); bought({ made: stripe.add("/v1/customers", customer(iso(NOW.getTime() - 191 * DAY), { account_id: both })), who: both }, moment(150, 190), both); sold("polar", { customer: "both", who: both }, moment(100, 140), { account: both }); bank(both, moment(20, 90)); for (let i = 0; i < 3; i++) bank(`a${seed}-bank`, moment(10, 300));
  for (let i = 0; i < 2; i++) sold("creem", { customer: "demo", who: "demo" }, moment(3, 300), { account: "demo" });
  return { books, copies, came, visits, server, table, pages, stripe: shop.told, roll };
}
type Year = ReturnType<typeof yearOf>;

/** Every message on its own, in any order. What a bank has taken back is told weeks after the payment, so that comes after it. */
function messagesOf({ pages, stripe }: Year, site: Site): { early: (() => Promise<unknown>)[]; late: (() => Promise<unknown>)[] } {
  const early: (() => Promise<unknown>)[] = [], late: typeof early = [], hear = (provider: Other, more: Partial<Told>) => () => save(site, provider, { ...nothing(), ...more }, { whole: false });
  for (const message of stripe) (message.type.startsWith("charge.dispute.") ? late : early).push(() => recordStripe(site, message));
  for (const [provider, told] of pages) { for (const payment of told.payments) early.push(hear(provider, { payments: [payment] })); for (const refund of told.refunds as Refund[]) early.push(hear(provider, { refunds: [refund] })); for (const one of told.disputes as Dispute[]) late.push(hear(provider, { disputes: [one] })); }
  return { early, late };
}

const MAPPING = parseMapping({ events: [{ name: "invoices", table: "books.paid", id: "id", event: "invoice_paid", time: "paid_at", account: "account", revenue: { amount: "cents", currency: { column: "currency" }, divide_by: 100 }, props: { number: "number" } }] });
beforeAll(async () => { await admin("drop schema if exists books cascade; create schema books; create table books.paid (site text, id text primary key, number text, account text, cents bigint, currency text, paid_at timestamptz)"); process.env.SOURCE_BOOKS_URL = process.env.TEST_DATABASE_URL; });
let stripe: FakeStripe;
beforeEach(async () => {
  await reset(); await admin("truncate books.paid"); vi.useFakeTimers({ toFake: ["Date"], now: NOW }); stripe = new FakeStripe(); process.env.STRIPE_API_URL = await stripe.start();
  const rates = [{ day: "2025-12-31", currency: "EUR", rate: "1" }]; for (let day = "2025-12-22"; day <= "2026-12-22"; day = plusDays(day, 1)) if (isBankDay(day)) for (const [currency, of] of Object.entries(RATES)) rates.push({ day, currency, rate: (of(day) / 1_000).toFixed(3) });
  await sql("truncate frondsight.rates"); await keepRates(rates); forgetRates();
});
afterEach(async () => { vi.useRealTimers(); await stripe.stop(); delete process.env.STRIPE_API_URL; });
afterAll(async () => { await admin("drop schema books cascade"); delete process.env.SOURCE_BOOKS_URL; await stop(); });

/** Every month of the year in Stockholm, which has summer time from April to October here, and all of it. */
const PERIODS = [...Array.from({ length: 12 }, (_, month) => { const begin = (m: number) => Date.UTC(2026, m, 1) - (m >= 3 && m <= 9 ? 2 : 1) * HOUR, last = new Date(Date.UTC(2026, month + 1, 0)).toISOString().slice(0, 10); return { name: last.slice(0, 7), begin: begin(month), end: Math.min(begin(month + 1), NOW.getTime()), range: { from: `${last.slice(0, 7)}-01`, to: last } }; }), { name: "all of it", begin: Date.UTC(2025, 0, 1), end: NOW.getTime(), range: { from: "2025-01-01", to: "2026-12-22" } }];

/** Holds every report about money against the plain sum of these lines. */
async function compare(site: Site, rows: Row[], { came }: Year, convert: boolean, name: string) {
  for (const { name: period, begin, end, range: input } of PERIODS) {
    const label = `${name}, ${period}`, range = resolveRange(input, site.timezone, NOW), sum = plain(rows, begin, end, convert, came, new Set(["demo"])), figures = { revenue: sum.revenue, fresh: sum.fresh, repeat: sum.repeat, refunds: sum.refunds };
    const totals = await moneyTotals(site, range); expect({ revenue: cents(totals.revenue), fresh: cents(totals.fresh), repeat: cents(totals.repeat), refunds: cents(totals.refunds), unlinked: cents(totals.unlinked), payers: totals.payers }, label).toEqual({ ...figures, unlinked: sum.unlinked, payers: sum.payers });
    const report = await moneyReport(site, range); expect(cents(report.totals.revenue), label).toBe(sum.revenue); expect(listed(report.otherCurrencies, row => row.currency, row => row.revenue), label).toEqual(sorted(sum.others));
    // Everybody has one visit at most, so every way to share the credit gives all of it to that one.
    for (const model of Object.keys(MODELS) as Model[]) expect(listed(report.rows, row => row.value, row => row.models[model]), `${label}, ${model}`).toEqual(sorted(sum.channels));
    for (const [key, value] of Object.entries({ revenue: sum.revenue, fresh: sum.fresh, repeat: sum.repeat })) expect(cents(report.series.reduce((all, point) => all + point[key as "revenue"], 0)), `${label}, chart of ${key}`).toBe(value);
    const seen = await outcomes(site, range, { by: ["channel"] }); expect({ revenue: cents(seen.totals.revenue), fresh: cents(seen.totals.fresh), repeat: cents(seen.totals.repeat), refunds: cents(seen.totals.refunds) }, label).toEqual(figures); expect(listed(seen.by.get("channel")!, ([value]) => value, ([, row]) => row.revenue), label).toEqual(sorted(sum.channels)); expect(cents([...seen.points.values()].reduce((all, point) => all + point.revenue, 0)), label).toBe(sum.revenue);
    const sources = await sourceReport(site, range); expect(cents(sources.totals.revenue), label).toBe(sum.revenue); expect(listed(sources.rows, row => row.value, row => row.revenue), label).toEqual(sorted(sum.channels));
    const { revenue, paying } = await productTotals(site, range.from, range.to); expect({ revenue: cents(revenue), paying }, label).toEqual({ revenue: sum.revenue, paying: sum.payers });
  }
  const all = plain(rows, 0, NOW.getTime(), convert, came, new Set(["demo"])), { rows: accounts } = await listAccounts(site, { sort: "revenue", perPage: 1_000 });
  expect(listed(accounts, row => row.id, row => row.revenue), `${name}, by account`).toEqual(sorted(all.accounts));
}

/** What the shop itself told of twice in the last three months, as the page says it. */
const double = (copies: Row[], convert: boolean) => { const lately = copies.filter(({ at, who }) => at >= NOW.getTime() - 90 * DAY && who !== "demo"), amounts: Record<string, number> = {}; for (const row of lately) { const counted = worth(row, convert); add(amounts, counted === null ? row.currency : "EUR", counted ?? row.cents); } return { payments: lately.filter(row => row.cents > 0).length, amounts: sorted(amounts) }; };
const look = async (site: Site) => { for (let turn = 0; turn < 60; turn++) if (!("again" in (await lookTwice(site, { forMs: 0 })))) return; throw new Error("It never ends."); };

describe.each([
  { seed: 1, way: "a webhook and a key", convert: false, hosted: false, together: 1 }, { seed: 2, way: "a key alone", convert: true, hosted: false, together: 1 }, { seed: 3, way: "a webhook alone", convert: true, hosted: true, together: 1 },
  { seed: 4, way: "a webhook and a key", convert: true, hosted: true, together: 5 }, { seed: 5, way: "a webhook alone", convert: false, hosted: false, together: 5 },
])("a year with $way, told by $together at a time", ({ seed, way, convert, hosted, together }) => {
  it(`adds up in every report, ${convert ? "with every currency in euros" : "with the other currencies apart"}, ${hosted ? "on the service" : "on an install of one's own"}`, async () => {
    const off = hosted ? hostedOn() : () => {}; try {
      const workspace = hosted ? await workspaceIn("active", { created_at: new Date(NOW.getTime() - 800 * DAY), trial_ends_at: new Date(NOW.getTime() - 780 * DAY) }) : undefined;
      await makeSite("s1", { currency: "EUR", convert, ...(workspace ? { workspace_id: workspace } : {}) }); const site = (await siteById("s1"))!, year = yearOf(seed, stripe), { books, copies, visits, server, table, pages, roll } = year;
      for (const provider of OTHERS) await insert("payment_connections", { site_id: "s1", provider, key_end: "7890", connected_at: new Date(NOW.getTime() - 400 * DAY), ok_at: NOW });
      if (way === "a webhook alone") await sql("update frondsight.sites set stripe_secret_enc = 'x'");
      await recordIdentify(site, { accountId: "demo" }); await sql("update frondsight.accounts set excluded = true where id = 'demo'");
      for (const [i, { key, at, ad, who }] of visits.entries()) { vi.setSystemTime(at); await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", k: key, ...(ad ? { us: "google", um: "cpc" } : {}) }, from(`9.9.${Math.floor(i / 200)}.${i % 200}`), new Date(at)); if (who) expect(await recordIdentify(site, { accountId: who, visit: `fs_visit_${key}` }, new Date(at))).not.toHaveProperty("error"); }
      vi.setSystemTime(NOW);
      // The database of the shop can only be read by an install of one's own in a test, because a service reads none at an address like this one.
      let source: string | null = null; const own = copies.filter(({ by }) => !hosted || by === "server");
      if (!hosted) { for (const line of table) await sql("insert into books.paid (id, number, account, cents, currency, paid_at) values ($1, $2, $3, $4, $5, $6)", [line.id, line.number, line.account, line.cents, line.currency, line.paid_at]); source = (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Books', 'SOURCE_BOOKS_URL', $1) returning id", [JSON.stringify(MAPPING)]))[0].id as string; }

      const { early, late } = messagesOf(year, site), send = server.map(event => async () => { expect(await recordServerEvents(site, [event])).toMatchObject({ errors: [] }); }), key = async () => { await connectStripe("s1", KEY, quick, "keep"); await readStripe("s1", { client: quick }); };
      const read = [...pages].map(([provider, told]) => async () => { for (let i = 0; i < told.payments.length; i += 7) await save(site, provider, { ...told, payments: told.payments.slice(i, i + 7), refunds: i ? [] : told.refunds, disputes: i ? [] : told.disputes }, { sure: true, past: true }); });
      const sync = async () => { if (source) expect((await syncSource(source)).error).toBeUndefined(); }, again = mixed(early, roll).slice(0, early.length / 4);
      const told = way === "a key alone" ? [...read, key, ...read] : way === "a webhook alone" ? [...early, ...again] : [...early, ...again, ...read, key], all = [...mixed([...told, ...send, ...send.slice(0, 20), sync], roll), ...mixed(way === "a key alone" ? [] : late, roll), sync];
      for (let i = 0; i < all.length; i += together) await Promise.all(all.slice(i, i + together).map(run => run()));

      // As long as nobody has said anything, both are counted, and the page says exactly by how much that is too much.
      const both = [...books, ...own], sums = async (rows: Row[]) => { const totals = await moneyTotals(site, resolveRange(PERIODS.at(-1)!.range, site.timezone, NOW)), sum = plain(rows, 0, NOW.getTime(), convert, year.came, new Set(["demo"])); expect({ revenue: cents(totals.revenue), refunds: cents(totals.refunds), unlinked: cents(totals.unlinked), payers: totals.payers }).toEqual({ revenue: sum.revenue, refunds: sum.refunds, unlinked: sum.unlinked, payers: sum.payers }); };
      await sums(both); await toldAll("s1"); await look(site); const { found } = await twiceOf("s1"), twice = double(own, convert);
      // Then only the provider's count, and every report says what the books say. What the shop sends again, or later, changes nothing.
      await countOnce(site, true); await look(site); await compare(site, books, year, convert, "once"); expect((await twiceOf("s1")).found).toMatchObject({ payments: 0, amounts: {} });
      for (const run of [...mixed(send, roll).slice(0, 30), ...mixed(told, roll).slice(0, 60), sync]) await run(); await compare(site, books, year, convert, "told again");
      if (workspace) await expectCounted(workspace);
      await countBoth(site); await look(site); await sums(both); if (workspace) await expectCounted(workspace);
    } finally { off(); }
  }, 300_000);
});
