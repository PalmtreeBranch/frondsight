import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { customer as buyer, event, invoice, price, subscription } from "./fake-stripe.ts";
import { admin, from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { tx } from "../lib/core/db.ts";
import { migrations } from "../lib/core/migrations.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { saveSubscription, settlePlanned } from "../lib/ingest/subscriptions.ts";
import { customerOf, keyOf } from "../lib/payments/common.ts";
import { disconnectProvider } from "../lib/payments/connect.ts";
import { save } from "../lib/payments/keep.ts";
import type { Other, Payment, Subscribed, Told } from "../lib/payments/types.ts";
import { disconnectStripe } from "../lib/stripe/connect.ts";
import { linkCustomer } from "../lib/stripe/owner.ts";
import { recordStripe } from "../lib/stripe/record.ts";
import { readPayersAgain } from "../lib/sync/again.ts";
import { addSource, changeSource, formerMapping, removeSource } from "../lib/sync/change.ts";
import { checkSource } from "../lib/sync/check.ts";
import { openSource } from "../lib/sync/connection.ts";
import { parseMapping, type EventStream } from "../lib/sync/mapping.ts";
import { columnTypes, pages } from "../lib/sync/rows.ts";
import { syncSource } from "../lib/sync/run.ts";
import { intervalIn, stateOf, statusIn } from "../lib/sync/worth.ts";

const DAY = 86_400_000, days = (count: number) => new Date(Date.now() + count * DAY);
/** Whole days from today, so a date reads as "100 days ago". */
const ago = (date: Date | null) => (date ? Math.round((date.getTime() - Date.now()) / DAY) + 0 : null);

const LINE = {
  name: "subs", table: "own.subs", id: "id", cursor: "updated_at", account: "org_id", plan: "plan", amount: "price", currency: { column: "currency" }, interval: { column: "every" }, quantity: "seats", status: "state",
  started: "created_at", trial_ends: "trial_ends_at", canceled: "canceled_at", ends: "ends_at", ended: "ended_at",
};
const mappingOf = (change: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => parseMapping(JSON.parse(JSON.stringify({ subscriptions: [{ ...LINE, ...change }], ...more })));

beforeAll(async () => {
  await admin(`drop schema if exists own cascade; create schema own;
    create table own.orgs (id text primary key, payer text, created_at timestamptz default now());
    create table own.plans (id int primary key, name text, cents int, every text);
    create table own.subs (id text primary key, org_id text, plan text, plan_id int, price numeric, currency text, every text, seats int, state text, created_at timestamptz, trial_ends_at timestamptz, paid_at timestamptz, canceled_at timestamptz, ends_at timestamptz, ended_at timestamptz, stripe_id text, payer text, updated_at timestamptz);
    create table own.notes (id int primary key, org_id text, state text, created_at timestamptz, day date, updated_at timestamptz);
    create table own.requests (id int primary key, topic text, visit text, org_id text, state text, tag text, note text, created_at timestamptz, updated_at timestamptz);`);
  process.env.SOURCE_OWN_URL = process.env.TEST_DATABASE_URL;
});
beforeEach(async () => { await reset(); await makeSite(); await admin("truncate own.orgs, own.plans, own.subs, own.notes, own.requests"); });
afterAll(async () => { await admin("drop schema own cascade"); await stop(); });

const connect = async (mapping = mappingOf()) => (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Own', 'SOURCE_OWN_URL', $1) returning id", [JSON.stringify(mapping)]))[0].id as string;
const read = async (id: string) => { const result = await syncSource(id); expect(result.error).toBeUndefined(); return result; };
/** A row, with what most of them have in common. */
async function put(row: Record<string, unknown>, table = "subs") {
  const full: Record<string, unknown> = table === "subs" ? { org_id: `o_${row.id}`, plan: "pro", price: 100, currency: "SEK", every: "month", state: "active", created_at: days(-100), updated_at: days(-100), ...row } : row, keys = Object.keys(full);
  await sql(`insert into own.${table} (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) on conflict (id) do update set ${keys.map((key, i) => `${key} = $${i + 1}`).join(", ")}`, Object.values(full));
}
const subs = async () => (await sql("select id, source, account_id, plan, status, monthly, currency, started_at, trial_ends_at, canceled_at, ends_at, ended_at, props from frondsight.subscriptions order by id")).map((row): Record<string, any> => ({ ...row, id: row.id.replace(/^y:[^:]+:[^:]+:/, "") }));
const one = async (id: string) => (await subs()).find(row => row.id === id);
/** What is known about its worth, as days from now and money. */
const course = async (id: string) => (await sql("select at, monthly, plan, how from frondsight.subscription_changes where subscription_id like '%' || $1 order by at", [id])).map(row => [ago(row.at), row.monthly, row.how]);
const told = async (account: string) => (await sql("select name, ts from frondsight.events where account_id = $1 order by ts, name", [account])).map(row => [row.name, ago(row.ts)]);

describe("the words in a table", () => {
  it("knows how people write a status, and says when it does not", () => {
    expect(["active", "Past Due", "trialing", "CANCELED", "cancelled", "incomplete_expired", "on hold", "PAYMENT_FAILED", "nonRenewing"].map(word => statusIn(word))).toEqual(["active", "late", "trial", "ended", "ended", "skip", "paused", "late", "active"]);
    expect(statusIn("betald")).toBeUndefined();
    expect(statusIn("betald", { betald: "active" })).toBe("active");
    // Your own word wins over what most people mean by it.
    expect(statusIn("active", { active: "trial" })).toBe("trial");
  });
  it("knows how people write a period", () => {
    expect(["monthly", "MONTH", "annual", "yearly", "P1Y", "P3M", "quarterly", "3_months", "every 2 years", "12", "1", "30", "365", "biweekly", "lifetime", "per_seat"].map(word => intervalIn(word)))
      .toEqual(["month", "month", "year", "year", "year", "3 months", "3 months", "3 months", "2 years", "year", "month", "month", "year", "2 weeks", "once", undefined]);
    expect(intervalIn("månad", { månad: "month" })).toBe("month");
  });
  const now = new Date("2026-12-22T12:00:00Z"), at = (text: string | null) => (text ? new Date(`${text}T00:00:00Z`) : null);
  const state = (word: any, dates: Partial<Record<"started" | "paid" | "trial" | "canceled" | "ends" | "ended", string>>, unpaid = false, touched: string | null = null) => {
    const found = stateOf(word, { started: at(dates.started ?? "2026-01-01")!, paid: at(dates.paid ?? null), trial: at(dates.trial ?? null), canceled: at(dates.canceled ?? null), ends: at(dates.ends ?? null), ended: at(dates.ended ?? null) }, { unpaid, touched: at(touched) }, now);
    return found && [found.status, found.trialEndsAt?.toISOString().slice(0, 10) ?? null, found.endedAt?.toISOString().slice(0, 10) ?? null, found.byDates];
  };
  it("believes a date that has come over the word next to it", () => {
    expect(state("active", { ends: "2026-12-01" })).toEqual(["ended", null, "2026-12-01", false]);
    expect(state("ended", { canceled: "2026-12-01", ends: "2027-01-01" })).toEqual(["active", null, null, false]);
    expect(state("ended", { canceled: "2026-12-01" })).toEqual(["ended", null, "2026-12-01", false]);
    expect(state("ended", {}, false, "2026-11-11")).toEqual(["ended", null, "2026-11-11", false]);
    expect(state("ended", {})).toEqual(["ended", null, null, false]);
  });
  it("does not call a trial paid for only because its last day has passed", () => {
    expect(state("trial", { trial: "2026-12-01" })).toEqual(["trial", "2026-12-01", null, false]);
    expect(state("active", { trial: "2027-01-05" })).toEqual(["trial", "2027-01-05", null, true]);
    // Without a word only the dates can tell. A column for the first paid day that is still empty says that nobody has paid.
    expect(state(null, { trial: "2026-12-01" })).toEqual(["active", "2026-12-01", null, true]);
    expect(state(null, { trial: "2026-12-01" }, true)).toEqual(["trial", "2026-12-01", null, false]);
    expect(state("trial", { trial: "2026-12-10", paid: "2026-12-05" })).toEqual(["active", "2026-12-05", null, false]);
    expect(state("ended", { trial: "2026-12-01", canceled: "2026-12-03" }, true)).toEqual(["ended", "2026-12-03", "2026-12-03", false]);
    expect(state("ended", { canceled: "2026-12-03" }, true)).toBeNull();
  });
});

describe("subscriptions from your own table", () => {
  it("turns every row into what it is worth a month, and tells what happened to it", async () => {
    await put({ id: "a", price: 1200, every: "year", seats: 3 });
    await put({ id: "b", state: "trialing", trial_ends_at: days(5), created_at: days(-9), updated_at: days(-9) });
    await put({ id: "c", state: "cancelled", canceled_at: days(-30), updated_at: days(-30), price: 50, currency: "eur" });
    await put({ id: "d", state: "past_due", trial_ends_at: days(-86) });
    await put({ id: "e", state: "canceled", canceled_at: days(-2), ends_at: days(12), updated_at: days(-2) });
    await put({ id: "f", state: "incomplete" });
    await put({ id: "g", every: "lifetime", price: 5000 });
    const { warnings } = await read(await connect());
    expect(warnings).toEqual([]);
    expect(await subs()).toMatchObject([
      { id: "a", source: "sync", account_id: "o_a", plan: "pro", status: "active", monthly: 300, currency: "SEK", props: { interval: "year", quantity: 3 } },
      { id: "b", status: "trial", monthly: 100, props: { interval: "month" } },
      { id: "c", status: "ended", monthly: 50, currency: "EUR" },
      { id: "d", status: "late" },
      { id: "e", status: "active" },
    ]);
    expect(await course("a")).toEqual([[-100, 300, "start"]]);
    expect(await course("b")).toEqual([[-9, 0, "start"], [5, 100, "planned"]].slice(0, 1));
    expect(await course("c")).toEqual([[-100, 50, "start"], [-30, 0, "seen"]]);
    expect(await course("d")).toEqual([[-100, 0, "start"], [-86, 100, "start"]]);
    expect(await course("e")).toEqual([[-100, 100, "start"], [12, 0, "planned"]]);
    expect(await told("o_a")).toEqual([["subscription_started", -100]]);
    expect(await told("o_b")).toEqual([["trial_started", -9]]);
    expect(await told("o_d")).toEqual([["trial_started", -100], ["subscription_started", -86]]);
    expect(await told("o_e")).toEqual([["subscription_started", -100], ["subscription_canceled", -2]]);
    // An account that only pays has not used anything.
    expect(await sql("select last_seen_at from frondsight.accounts where id = 'o_a'")).toEqual([{ last_seen_at: null }]);
  });

  it("notices a new price, a new plan and an end on the day the row was changed", async () => {
    await put({ id: "a" }); await put({ id: "b" });
    const id = await connect();
    await read(id);
    await put({ id: "a", price: 250, plan: "team", updated_at: days(-4) });
    await put({ id: "b", state: "canceled", updated_at: days(-3) });
    await read(id);
    expect(await course("a")).toEqual([[-100, 100, "start"], [-4, 250, "seen"]]);
    expect(await told("o_a")).toEqual([["subscription_started", -100], ["subscription_upgraded", -4]]);
    // Nothing says when b ended, except that its row was changed three days ago. A later change of that row says nothing new.
    expect(await course("b")).toEqual([[-100, 100, "start"], [-3, 0, "seen"]]);
    await put({ id: "b", state: "canceled", plan: "old", updated_at: days(-1) });
    await read(id);
    expect(await course("b")).toEqual([[-100, 100, "start"], [-3, 0, "seen"]]);
    expect(await one("b")).toMatchObject({ status: "ended", plan: "old" });
  });

  it("writes nothing for a row that says the same again", async () => {
    await put({ id: "a" });
    const id = await connect(mappingOf({ cursor: undefined }));
    await read(id);
    const version = () => sql("select xmin::text as v from frondsight.subscriptions union all select xmin::text from frondsight.subscription_changes"), before = await version();
    await read(id);
    expect(await version()).toEqual(before);
  });

  it("starts to count a trial when it is paid for, also when nobody said when that would be", async () => {
    await put({ id: "a", state: "trial" });
    await put({ id: "b", state: "trial", trial_ends_at: days(-80) });
    const id = await connect();
    await read(id);
    expect([await course("a"), await course("b")]).toEqual([[], [[-100, 0, "start"]]]);
    expect(await told("o_a")).toEqual([["trial_started", -100]]);
    await put({ id: "a", state: "active", updated_at: days(-10) });
    await put({ id: "b", state: "active", trial_ends_at: days(-80), updated_at: days(-10) });
    await read(id);
    expect(await course("a")).toEqual([[-100, 0, "start"], [-10, 100, "start"]]);
    expect((await one("a"))!.trial_ends_at).toBeTruthy();
    // Another change of the same row moves nothing.
    await put({ id: "a", state: "active", plan: "team", updated_at: days(-2) });
    await read(id);
    expect((await course("a")).slice(0, 2)).toEqual([[-100, 0, "start"], [-10, 100, "start"]]);
  });

  it("ends one whose row is gone, and lets it come back", async () => {
    for (const cursor of ["updated_at", undefined]) {
      await sql("delete from frondsight.sources"); await sql("delete from frondsight.subscriptions"); await sql("delete from frondsight.events"); await admin("truncate own.subs");
      for (const id of ["a", "b", "c"]) await put({ id });
      const id = await connect(mappingOf({ cursor, where: [{ column: "plan", op: "neq", value: "hidden" }] }));
      await read(id);
      await sql("delete from own.subs where id = 'a'");
      await sql("update own.subs set plan = 'hidden' where id = 'b'");
      await read(id);
      expect((await subs()).map(row => row.status)).toEqual(["ended", "ended", "active"]);
      expect(await course("a")).toEqual([[-100, 100, "start"], [0, 0, "seen"]]);
      await put({ id: "a", updated_at: days(0) });
      await read(id);
      expect(await one("a")).toMatchObject({ status: "active", ended_at: null });
      expect((await told("o_a")).map(([name]) => name)).toEqual(expect.arrayContaining(["subscription_started", "subscription_ended", "subscription_resumed"]));
    }
  });

  it("knows the row of one whose id is kept as a hash, because it is long or names a person", async () => {
    const mail = "anna@acme.se", long = "x".repeat(700); for (const id of ["a", mail, long]) await put({ id, org_id: "o_1" });
    const id = await connect(), states = async () => (await subs()).map(row => [row.id.length, row.status]).sort(); await read(id); await read(id);
    expect(await states()).toEqual([[1, "active"], [64, "active"], [64, "active"]]);
    await sql("delete from own.subs where id = $1", [long]); expect((await read(id)).subscriptions).toBe(1); expect(await states()).toEqual([[1, "active"], [64, "active"], [64, "ended"]]);
  });

  it("looks for thousands of them every six hours, because the whole table has to be gone through for that", async () => {
    await put({ id: "a" }); const id = await connect(); await read(id);
    await sql("insert into frondsight.subscriptions (site_id, id, line, source, status, started_at, monthly, currency) select 's1', $1 || i, $1, 'sync', 'active', now() - interval '1 day', 10, 'SEK' from generate_series(1, 2000) i", [`y:${id}:subs:`]);
    await sql("delete from own.subs"); expect((await read(id)).warnings).toEqual([]);
    await sql("update frondsight.source_cursors set checked_at = now() - interval '7 hours'"); expect((await read(id)).warnings).toEqual([expect.stringMatching(/none of its 2001 subscriptions is there any more/)]);
    expect((await read(id)).warnings).toEqual([]);
  });

  it("does not believe that everybody left at once", async () => {
    for (let i = 0; i < 6; i++) await put({ id: `s${i}` });
    const id = await connect();
    await read(id);
    await admin("truncate own.subs");
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/none of its 6 subscriptions is there any more/)]);
    expect((await subs()).every(row => row.status === "active")).toBe(true);
  });

  it("leaves out what it does not understand and says which word that was", async () => {
    await put({ id: "a", state: "betald" }); await put({ id: "b", every: "termin" }); await put({ id: "c", created_at: null }); await put({ id: "d", price: -5 }); await put({ id: "e", currency: "kronor" }); await put({ id: "f", state: "anna@acme.se" }); await put({ id: "g" });
    const id = await connect(), { warnings } = await read(id);
    expect((await subs()).map(row => row.id)).toEqual(["g"]);
    expect(warnings.join("\n")).toMatch(/status "betald" means[\s\S]*how long "termin" is[\s\S]*without a date in created_at[\s\S]*not a usable number[\s\S]*three letter code/);
    expect(warnings.join()).not.toContain("anna");
    // Once somebody says it, those rows count as well, and what was known about the others stays.
    await put({ id: "g", price: 300, updated_at: days(-5) });
    await read(id);
    await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: mappingOf({ status: { column: "state", means: { betald: "active" } }, interval: { column: "every", means: { termin: "6 months" } } }) });
    await read(id);
    expect((await subs()).map(row => [row.id, row.monthly])).toEqual([["a", 100], ["b", 16.6667], ["g", 300]]);
    expect(await course("g")).toEqual([[-100, 100, "start"], [-5, 300, "seen"]]);
  });

  it("works everything out anew when an amount was read in the wrong way", async () => {
    await put({ id: "a", price: 9900 });
    const id = await connect();
    await read(id);
    const removed = await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: mappingOf({ divide_by: 100 }) });
    expect(removed).toMatchObject({ subscriptions: 1 });
    expect(await sql("select 1 from frondsight.events")).toEqual([]);
    await read(id);
    expect(await course("a")).toEqual([[-100, 99, "start"]]);
  });

  it("takes prices from the mapping, or from the table of plans", async () => {
    await put({ id: "a", plan: "pro" }); await put({ id: "b", plan: "team" });
    const priced = (prices: Record<string, number>) => mappingOf({ amount: undefined, interval: undefined, currency: undefined, prices }), id = await connect(priced({ pro: 499 }));
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/what the plan "team" costs, so it counts as 0/)]);
    const set = async (mapping: ReturnType<typeof mappingOf>) => { await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping }); await read(id); };
    // A price that was missing was always that high. One that is changed is a new price from today.
    await set(priced({ pro: 499, team: 999 }));
    expect(await course("b")).toEqual([[-100, 999, "start"]]);
    await set(priced({ pro: 599, team: 999 }));
    expect(await course("a")).toEqual([[-100, 499, "start"], [0, 599, "seen"]]);
    // They are written down for a month, so a word for the period that nobody knows does not matter.
    await put({ id: "a", every: "per termin" });
    const loose = mappingOf({ amount: undefined, currency: undefined, prices: { pro: 599, team: 999 } });
    await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: loose });
    expect((await read(id)).warnings).toEqual([]);
    expect((await subs()).map(row => [row.id, row.monthly, row.props.interval])).toEqual([["a", 599, undefined], ["b", 999, "month"]]);
    const check = await checkSource("SOURCE_OWN_URL", loose, await makeSite("s2"));
    expect([check.words.map(item => item.about), check.warnings.filter(text => text.includes("termin"))]).toEqual([["status", "plan"], []]);

    await sql("insert into own.plans values (1, 'Small', 9900, 'month'), (2, 'Large', 240000, 'yearly')");
    await sql("update own.subs set plan_id = case id when 'a' then 1 else 2 end");
    await set(mappingOf({ plans: { column: "plan_id", table: "own.plans", id: "id" }, plan: "plans.name", amount: "plans.cents", divide_by: 100, interval: { column: "plans.every" } }));
    expect((await subs()).map(row => [row.plan, row.monthly, row.props.interval])).toEqual([["Small", 99, "month"], ["Large", 200, "year"]]);
  });

  it("takes one price for all of them, and a new one from the day it was written down", async () => {
    await put({ id: "a", price: null });
    const flat = (amount: number | string) => mappingOf({ amount, currency: undefined, interval: "3 months" }), id = await connect(flat(300));
    await read(id);
    expect(await one("a")).toMatchObject({ monthly: 100, currency: "SEK" });
    const set = async (amount: number | string) => { await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: flat(amount) }); await read(id); };
    await set(360);
    expect(await course("a")).toEqual([[-100, 100, "start"], [0, 120, "seen"]]);
    // A column instead of a number says what it always was.
    await put({ id: "a", price: 600 }); await set("price");
    expect(await course("a")).toEqual([[-100, 200, "start"]]);
  });

  it("counts from its first paid day when a column says it, and never one that nobody paid for", async () => {
    await put({ id: "a", state: "trial", trial_ends_at: days(-80), paid_at: days(-86) });
    await put({ id: "b", state: "canceled", trial_ends_at: days(-86), canceled_at: days(-84) });
    await put({ id: "c", state: "canceled", canceled_at: days(-90) });
    await read(await connect(mappingOf({ paid_from: "paid_at" })));
    expect(await course("a")).toEqual([[-100, 0, "start"], [-86, 100, "start"]]);
    expect(await course("b")).toEqual([[-100, 0, "start"]]);
    expect(await one("c")).toBeUndefined();
  });

  it("lets a start and an end that lie ahead come true by themselves", async () => {
    await put({ id: "a", created_at: days(3) }); await put({ id: "b", ends_at: days(4) }); await put({ id: "c", state: null, trial_ends_at: days(2) });
    await read(await connect());
    expect([await course("a"), await course("b"), await course("c")]).toEqual([[[3, 100, "planned"]], [[-100, 100, "start"], [4, 0, "planned"]], [[-100, 0, "start"], [2, 100, "planned"]]]);
    await tx(db => settlePlanned(db, "s1", days(5)));
    expect((await subs()).map(row => row.status)).toEqual(["active", "ended", "active"]);
  });
});

describe("next to Stripe", () => {
  const stripe = (id: string, extra: Record<string, unknown> = {}) => tx(db => saveSubscription(db, "s1", { id: `st:${id}`, source: "stripe", accountId: null, customerId: "cus_1", plan: "Pro", status: "active", currency: "SEK", monthly: 500, startedAt: days(-50), ...extra } as any, days(-1)));
  const mapping = () => mappingOf({ stripe_subscription: "stripe_id" });

  it("never counts one twice, and lets your table say whose it is", async () => {
    await stripe("sub_1");
    await put({ id: "a", stripe_id: "sub_1", price: 7 }); await put({ id: "b", stripe_id: null });
    const id = await connect(mapping());
    await read(id); await read(id);
    expect(await subs()).toMatchObject([{ id: "st:sub_1", source: "stripe", monthly: 500, account_id: "o_a" }, { id: "b", source: "sync", monthly: 100 }]);
    expect(await sql("select customer_id, account_id, made_by is not null as own from frondsight.stripe_customers")).toEqual([{ customer_id: "cus_1", account_id: "o_a", own: true }]);
    expect((await told("o_a")).map(([name]) => name)).toEqual(["subscription_started"]);
  });

  it("hands one over when Stripe is connected later, and takes it back when that ends", async () => {
    await put({ id: "a", stripe_id: "sub_1", price: 7 }); await put({ id: "sub_2", price: 8 });
    const id = await connect(mapping());
    await read(id);
    expect((await subs()).map(row => [row.id, row.source, row.monthly])).toEqual([["st:sub_1", "sync", 7], ["st:sub_2", "sync", 8]]);
    await stripe("sub_1");
    expect(await one("st:sub_1")).toMatchObject({ source: "stripe", monthly: 500, account_id: "o_a" });
    expect(await course("sub_1")).toEqual([[-50, 500, "start"]]);
    expect((await told("o_a"))).toEqual([["subscription_started", -50]]);
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', '', 'test', now())");
    await disconnectStripe("s1");
    await read(id);
    expect(await one("st:sub_1")).toMatchObject({ source: "sync", monthly: 7, account_id: "o_a" });
  });

  it("looks at your whole table again, also when a read was running while Stripe was disconnected", async () => {
    await put({ id: "a", stripe_id: "sub_1", price: 7 }); await put({ id: "b", updated_at: days(-50) });
    const id = await connect(mapping());
    await read(id); await stripe("sub_1");
    expect(await one("st:sub_1")).toMatchObject({ source: "stripe", monthly: 500 });
    await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', '', 'test', now())");
    // This read knows from where it goes on, and has to wait for its rows until Stripe is gone.
    await put({ id: "c", updated_at: days(-20) });
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect();
    await client.query("begin; lock table own.subs in access exclusive mode");
    const running = syncSource(id);
    await vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(1), { timeout: 20_000, interval: 50 });
    await disconnectStripe("s1"); await client.query("commit"); await client.end();
    expect((await running).error).toBeUndefined();
    await read(id);
    expect((await subs()).map(row => [row.id, row.source, row.monthly])).toEqual([["st:sub_1", "sync", 7], ["b", "sync", 100], ["c", "sync", 100]]);
  });

  it("follows the row that runs when several name the same one", async () => {
    await put({ id: "a", stripe_id: "sub_1", state: "canceled", canceled_at: days(-40), updated_at: days(-40), price: 5 });
    await put({ id: "b", stripe_id: "sub_1", created_at: days(-39), updated_at: days(-39), price: 9 });
    const id = await connect(mapping());
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/several rows name the same subscription at your payment provider/)]);
    await read(id);
    expect(await subs()).toMatchObject([{ id: "st:sub_1", status: "active", monthly: 9 }]);
  });

  it("knows from your table whose a payment is when only the messages of Stripe come, and follows it from there", async () => {
    const day = (count: number) => days(count).toISOString(), cost = price(50_000), plan = subscription(buyer(day(-50)), [[cost]], day(-50)), site = (await siteById("s1", true))!;
    const pays = (count: number, reason: string) => recordStripe(site, event("invoice.paid", invoice(plan, [{ amount: 50_000, from: day(count), to: day(count + 30), price: cost }], { billing_reason: reason }), days(count)));
    const whose = () => sql("select e.account_id as account, c.account_id as customer, c.made_by::text as by from frondsight.events e join frondsight.stripe_customers c on c.site_id = e.site_id and c.customer_id = e.props ->> 'customer' where e.revenue is not null order by e.ts");
    await put({ id: "a", stripe_id: plan.id }); const id = await connect(mapping()); await read(id);
    await pays(-50, "subscription_create"); await pays(-20, "subscription_cycle"); expect(await whose()).toEqual([{ account: "o_a", customer: "o_a", by: id }, { account: "o_a", customer: "o_a", by: id }]);
    // Nobody but the table said so. What Stripe says itself counts more.
    await recordStripe(site, event("customer.updated", { id: plan.customer, object: "customer", metadata: { account_id: "theirs" } }, days(0))); expect((await whose()).map(row => [row.account, row.by])).toEqual([["theirs", null], ["theirs", null]]);
  });

  it("asks your table whose a customer is, also when it only names the subscription", async () => {
    await stripe("sub_1"); await stripe("sub_2");
    await put({ id: "a", stripe_id: "sub_1" }); await put({ id: "b", stripe_id: "sub_2", updated_at: days(-90) });
    const id = await connect(mapping()), whose = async () => (await sql("select account_id from frondsight.stripe_customers"))[0].account_id;
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/already belong to another account/)]);
    expect(await whose()).toBe("o_a");
    // Only the other row is read this time. The first one still names its account, so nothing moves.
    await put({ id: "b", stripe_id: "sub_2", updated_at: days(-1) });
    await read(id);
    expect(await whose()).toBe("o_a");
    await put({ id: "a", stripe_id: null, updated_at: days(0) }); await put({ id: "b", stripe_id: "sub_2", updated_at: days(0) });
    await read(id);
    expect(await whose()).toBe("o_b");
  });

  const orgs = { accounts: [{ name: "orgs", table: "own.orgs", id: "id", account: "id", created_at: "created_at", stripe_customer: "payer" }] };
  const paid = (customer: string, account: string | null, key: string) => sql("insert into frondsight.events (site_id, ts, name, source, account_id, props, revenue, currency, dedupe_key) values ('s1', now(), 'payment', 'stripe', $1, $2, 100, 'SEK', $3)", [account, { customer }, key]);

  it("finds out who pays from a column with the customer in Stripe", async () => {
    await paid("cus_1", null, "1"); await paid("cus_2", "cus_2", "2"); await paid("cus_3", "theirs", "3");
    await sql("insert into frondsight.accounts (site_id, id) values ('s1', 'cus_2'), ('s1', 'theirs')");
    await tx(async db => { await linkCustomer(db, "s1", "cus_2", "cus_2"); await linkCustomer(db, "s1", "cus_3", "theirs"); });
    for (const [id, payer] of [["o1", "cus_1"], ["o2", "cus_2"], ["o3", "cus_3"], ["o4", "cus_1"], ["o5", "not one"]]) await put({ id, payer }, "orgs");
    const id = await connect(parseMapping(orgs)), whose = () => sql("select props ->> 'customer' as customer, account_id from frondsight.events order by 1");
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/already belong to another account/)]);
    // What Stripe said stays. A customer that stood in for an account becomes the real one.
    expect(await whose()).toEqual([{ customer: "cus_1", account_id: "o1" }, { customer: "cus_2", account_id: "o2" }, { customer: "cus_3", account_id: "theirs" }]);
    expect((await sql("select id from frondsight.accounts order by 1")).map(row => row.id)).toEqual(["o1", "o2", "o3", "o4", "o5", "theirs"]);
    // Your database takes back what it said itself.
    await put({ id: "o1", payer: null }, "orgs");
    await read(id);
    expect((await whose())[0]).toEqual({ customer: "cus_1", account_id: "o4" });
  });

  it("leaves with the database, except for what Stripe brought", async () => {
    await stripe("sub_1");
    await paid("cus_1", null, "1");
    await put({ id: "o1", payer: "cus_1" }, "orgs"); await put({ id: "o2" }, "orgs"); await put({ id: "x", org_id: "o2" });
    const id = await connect(mappingOf({}, orgs));
    await read(id);
    expect(await removeSource("s1", id, true)).toEqual({ events: 0, accounts: 1, subscriptions: 1, leads: 0 });
    expect(await subs()).toMatchObject([{ id: "st:sub_1", account_id: "o1" }]);
    expect((await sql("select id from frondsight.accounts")).map(row => row.id)).toEqual(["o1"]);
    expect(await sql("select 1 from frondsight.stripe_customers")).toEqual([]);
  });
});

/* The ids are made up, in the form that each of them writes. */
describe.each<[Other, string, string]>([
  ["polar", "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e", "1b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e"], ["paddle", "sub_01hv8x29kz0t586xy6zn1a62ny", "ctm_01hv6y1jedq4p1n0yqn5ba3ky4"], ["dodo", "sub_Iuaq622bbmmfOGrVTqdXv", "cus_TV52uJWWXt2yIoBBxpjaa"],
  ["creem", "sub_6pC2lNB6joCRQIZ1aMrTpi", "cust_1OcIK1GEuVvXZwD19tjq2z"], ["woocommerce", "4711", "26"],
])("next to %s", (provider, number, customer) => {
  const who = { customer, account: null, user: null, external: null, hints: [], visit: null, datafast: null }, pro = [{ id: "p1", name: "Pro" }], other = number.replace(/.$/, last => (last === "9" ? "8" : "9"));
  const sub = (more: Partial<Subscribed> = {}): Subscribed => ({ ...who, id: number, at: days(-1), status: "active", products: pro, currency: "SEK", monthly: 500, interval: "month", quantity: null, startedAt: days(-50), trialEndsAt: null, canceledAt: null, endsAt: null, endedAt: null, pausedAt: null, why: null, lasting: [], before: null, test: false, ...more }) as Subscribed;
  const paid = (id: string, more: Partial<Payment> = {}): Payment => ({ ...who, id, at: days(-50), amount: 500, currency: "SEK", reason: null, subscription: number, products: pro, checkout: null, test: false, ...more }) as Payment;
  const tell = async (more: Partial<Told>, sure = true) => save((await siteById("s1", true))!, provider, { payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [], ...more }, sure ? { sure: true, whole: true } : { whole: false });
  const mapping = (more: Record<string, unknown> = {}) => mappingOf({ stripe_subscription: "stripe_id", ...more }), key = keyOf(provider, number), payer = customerOf(provider, customer);
  const all = async () => (await subs()).map(row => [row.source, row.account_id, row.monthly, row.status]).sort((a, b) => (a[1]! < b[1]! ? -1 : 1)), money = async () => (await sql("select account_id from frondsight.events where revenue is not null order by dedupe_key")).map(row => row.account_id);
  const once = [[provider, "o_a", 500, "active"], ["sync", "o_b", 8, "active"]];
  beforeEach(async () => { await sql("insert into frondsight.payment_connections (site_id, provider, key_enc, key_end) values ('s1', $1, '', 'test')", [provider]); });

  it("never counts one twice, and lets your table say whose it is", async () => {
    await tell({ subscriptions: [sub()], payments: [paid("1001")] }); expect(await money()).toEqual([payer]);
    await put({ id: "a", stripe_id: ` ${number} `, price: 7 }); await put({ id: "b", stripe_id: other, price: 8 }); await put({ id: "c", stripe_id: null, price: 9 });
    const id = await connect(mapping()), now = [[provider, "o_a", 500, "active"], ["sync", "o_b", 8, "active"], ["sync", "o_c", 9, "active"]];
    await read(id); expect(await all()).toEqual(now); await read(id); expect(await all()).toEqual(now);
    expect(await sql("select customer_id, account_id, made_by is not null as own from frondsight.stripe_customers")).toEqual([{ customer_id: payer, account_id: "o_a", own: true }]); expect(await money()).toEqual(["o_a"]); expect(await sql("select 1 from frondsight.accounts where id = $1", [payer])).toEqual([]);
    // What comes later goes there at once.
    await tell({ subscriptions: [sub({ at: days(0), monthly: 600 })], payments: [paid("1002", { at: days(0), amount: 600 })] }, false); expect(await money()).toEqual(["o_a", "o_a"]); expect((await all())[0]).toEqual([provider, "o_a", 600, "active"]);
    expect((await told("o_a")).map(([name]) => name).sort()).toEqual(["invoice_paid", "invoice_paid", "subscription_started", "subscription_upgraded"]);
  });

  it("hands one over when it is connected later, and takes it back when that ends", async () => {
    await put({ id: "a", stripe_id: number, price: 7 });
    const id = await connect(mapping()); await read(id); expect(await all()).toEqual([["sync", "o_a", 7, "active"]]);
    // The payment is told of first, and it can already say whose it is.
    await tell({ payments: [paid("1001")] }, false); expect(await money()).toEqual(["o_a"]); expect(await all()).toEqual([["sync", "o_a", 7, "active"]]);
    await tell({ subscriptions: [sub()], bills: [{ subscription: number, at: days(-50), monthly: 500, plan: "Pro", currency: "SEK" }] } as Partial<Told>, false);
    expect(await all()).toEqual([[provider, "o_a", 500, "active"]]); expect(await course(number)).toEqual([[-50, 500, "bill"]]); expect((await told("o_a")).filter(([name]) => name !== "invoice_paid")).toEqual([["subscription_started", -50]]);
    await read(id); expect(await all()).toEqual([[provider, "o_a", 500, "active"]]);
    await disconnectProvider("s1", provider); expect(await all()).toEqual([]); expect(await money()).toEqual(["o_a"]);
    await read(id); expect(await all()).toEqual([["sync", "o_a", 7, "active"]]);
  });

  it.each(["your table", "the provider"])("moves what was paid along when your table gives it to another account, and %s told of it first", async first => {
    await put({ id: "a", stripe_id: number, price: 7 }); const id = await connect(mapping()), tells = (sure: boolean) => tell({ subscriptions: [sub()], payments: [paid("1001")] }, sure);
    if (first === "your table") { await read(id); await tells(false); } else { await tells(true); await read(id); }
    expect(await money()).toEqual(["o_a"]); expect(await all()).toEqual([[provider, "o_a", 500, "active"]]); expect(await sql("select customer_id as customer, account_id as account, made_by::text as by from frondsight.stripe_customers")).toEqual([{ customer: payer, account: "o_a", by: id }]);
    await put({ id: "a", stripe_id: number, org_id: "o_b", price: 7, updated_at: days(-1) }); expect((await read(id)).warnings).toEqual([]); expect(await money()).toEqual(["o_b"]); expect(await all()).toEqual([[provider, "o_b", 500, "active"]]);
    // Reading everything there once more changes nothing about it.
    await tells(true); expect(await money()).toEqual(["o_b"]); expect(await all()).toEqual([[provider, "o_b", 500, "active"]]);
  });

  it("counts it once when both are written at the same moment", async () => {
    await put({ id: "a", stripe_id: number, price: 7 }); const id = await connect(mapping()), client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect();
    const waits = (count: number) => vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(count), { timeout: 20_000, interval: 50 });
    for (const first of ["table", "provider"]) {
      // Somebody else holds what both of them need first. They come in line behind that, in this order.
      await client.query("begin"); await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`s1 ${provider}`]);
      const run = first === "table" ? read(id) : tell({ subscriptions: [sub()] }, false); await waits(1); const next = first === "table" ? tell({ subscriptions: [sub()] }, false) : read(id); await waits(2);
      await client.query("commit"); await Promise.all([run, next]); expect(await all()).toEqual([[provider, "o_a", 500, "active"]]);
      await disconnectProvider("s1", provider); await sql("insert into frondsight.payment_connections (site_id, provider, key_enc, key_end) values ('s1', $1, '', 'test')", [provider]);
    }
    await client.end();
  });

  it("follows a row that says only later what the provider calls it", async () => {
    // A trial, and nobody has written down when it ends.
    await put({ id: "a", stripe_id: null, state: "trialing", updated_at: days(-90) }); const id = await connect(mapping()); await read(id); expect(await all()).toEqual([["sync", "o_a", 100, "trial"]]);
    await put({ id: "a", stripe_id: number, state: "active", updated_at: days(-10) }); await read(id);
    expect(await all()).toEqual([["sync", "o_a", 100, "active"]]); expect(await told("o_a")).toEqual([["trial_started", -100], ["subscription_started", -10]]); await read(id); expect((await told("o_a")).length).toBe(2);
  });

  it("follows the row that runs when several name the same one, and ends it with the last of them", async () => {
    await put({ id: "a", stripe_id: number, state: "canceled", canceled_at: days(-40), updated_at: days(-40), price: 5 }); await put({ id: "b", stripe_id: number.toUpperCase().replace(/^SUB_.*/, number), created_at: days(-39), updated_at: days(-39), price: 9 });
    const id = await connect(mapping()); expect((await read(id)).warnings).toEqual([expect.stringMatching(/several rows name the same subscription at your payment provider/)]); await read(id); expect(await all()).toEqual([["sync", "o_b", 9, "active"]]);
    await admin("delete from own.subs where id = 'b'"); await read(id); expect((await all())[0][3]).toBe("active"); await admin("delete from own.subs"); await read(id); expect((await all())[0][3]).toBe("ended");
  });

  /** The way it stood here before anybody understood that column: once as the provider tells it, and once more as the table does. Its row was read long ago, so it does not come again by itself. */
  const twice = async (as = "a", more: Record<string, unknown> = {}) => {
    await tell({ subscriptions: [sub()], payments: [paid("1001")] }); await put({ id: "a", stripe_id: "none yet", price: 7, updated_at: days(-90) }); await put({ id: "b", price: 8, updated_at: days(-2) }); const id = await connect(mapping()); await read(id); await put({ id: "a", stripe_id: number, price: 7, updated_at: days(-90), ...more });
    if (as !== "a") await sql("with s as (update frondsight.subscriptions set id = $1 where id = $2) update frondsight.subscription_changes set subscription_id = $1 where subscription_id = $2", [as, `y:${id}:subs:a`]);
    expect((await all()).filter(row => row[1] !== "o_b").sort((a, b) => a[2]! - b[2]!)).toEqual([["sync", "o_a", 7, "active"], [provider, payer, 500, "active"]]); return id;
  };

  it.runIf(!number.startsWith("sub_"))("reads the ids from there in the type that such a column has", async () => {
    const type = provider === "polar" ? "uuid" : "bigint"; await put({ id: "a", stripe_id: number, payer: customer, price: 7 }); await put({ id: "b", price: 8 }); await tell({ subscriptions: [sub()], payments: [paid("1001")] });
    await admin(`create view own.typed as select id, org_id, plan, price, currency, every, seats, state, created_at, trial_ends_at, canceled_at, ends_at, ended_at, updated_at, stripe_id::${type} as number, payer::${type} as who from own.subs`);
    try { const id = await connect(mapping({ table: "own.typed", stripe_subscription: "number", stripe_customer: "who" })); for (let i = 0; i < 2; i++) { await read(id); expect(await all()).toEqual(once); } expect(await money()).toEqual(["o_a"]); } finally { await admin("drop view own.typed"); }
  });

  it("puts right what counted twice, with one more look at the table from its start", async () => {
    const id = await twice(), place = async () => (await sql("select cursor_ts is null as begins, (select version from frondsight.sources) as version from frondsight.source_cursors"))[0];
    await read(id); expect(await place()).toMatchObject({ begins: true }); await read(id); expect(await all()).toEqual(once); expect(await place()).toMatchObject({ begins: false });
    expect((await told("o_a")).filter(([name]) => name === "subscription_started")).toEqual([["subscription_started", -50]]); expect(await money()).toEqual(["o_a"]);
    // The update does the same for every site with such a provider, and only there.
    const sentences = migrations.find(item => /^\d+_payments$/.test(item.id))!.sql, update = sentences.slice(sentences.indexOf("update frondsight.sources s set version")), before = await place(); await sql("delete from frondsight.payment_connections"); await admin(update); expect(await place()).toEqual(before);
    await sql("insert into frondsight.payment_connections (site_id, provider, key_enc, key_end) values ('s1', $1, '', 'test')", [provider]); await admin(update); expect(await place()).toEqual({ begins: true, version: before.version + 1 });
  });

  it("does not begin again and again for a row that nobody can read any more", async () => {
    const id = await twice("a", { state: "on the moon" }), begins = async () => (await sql("select cursor_ts is null as begins from frondsight.source_cursors"))[0].begins;
    await read(id); expect(await begins()).toBe(true); for (let i = 0; i < 2; i++) { expect((await read(id)).warnings).toEqual(i ? [] : [expect.stringMatching(/on the moon/)]); expect(await begins()).toBe(false); }
  });

  it.runIf(number.startsWith("sub_"))("puts right what counted twice as soon as the provider tells of it again", async () => {
    await twice(`st:${number}`); await tell({ subscriptions: [sub()] }); expect(await all()).toEqual(once); expect(await money()).toEqual(["o_a"]);
  });

  it("finds out who pays from a column with the customer there, once it is connected", async () => {
    await sql("delete from frondsight.payment_connections"); await put({ id: "o1", payer: customer, created_at: days(-9) }, "orgs"); await put({ id: "o2", payer: "not one", created_at: days(-8) }, "orgs"); await put({ id: "o3", payer: null, created_at: days(-1) }, "orgs");
    const id = await connect(parseMapping({ accounts: [{ name: "orgs", table: "own.orgs", id: "id", account: "id", cursor: "created_at", created_at: "created_at", stripe_customer: "payer" }] })), who = () => sql("select customer_id as customer, account_id as account from frondsight.stripe_customers where customer_id <> $1 order by 1", [customer]);
    await read(id); expect(await who()).toEqual([]);
    await sql("insert into frondsight.payment_connections (site_id, provider, key_enc, key_end) values ('s1', $1, '', 'test')", [provider]); await tell({ payments: [paid("1001", { subscription: null })] });
    // Rows that were read once do not come again by themselves. Whoever connects a provider has them read from the start.
    await read(id); expect(await money()).toEqual([payer]); await tx(db => readPayersAgain(db, "s1")); await read(id); expect(await who()).toEqual([{ customer: payer, account: "o1" }]); expect(await money()).toEqual(["o1"]);
    // Your database takes back what it said itself.
    await put({ id: "o1", payer: null }, "orgs"); await put({ id: "o2", payer: customer }, "orgs"); await tx(db => readPayersAgain(db, "s1")); await read(id); expect(await money()).toEqual(["o2"]);
  });
});

describe("a last change that stays empty until somebody changes the row", () => {
  const notes = (cursor: unknown = ["updated_at", "created_at"]) => parseMapping({ events: [{ name: "notes", table: "own.notes", id: "id", cursor, time: "created_at", event: "note_added", account: "org_id", props: { state: "state" } }] });
  // Fifty at the same moment each, and a third of them changed at a moment when others were added.
  const fill = (count: number) => sql(`insert into own.notes select i, 'o' || i % 7, 'new', d, d::date, case when i % 3 = 0 then d + interval '5 hours' end from (select i, date_trunc('hour', now()) - interval '100 hours' + (i / 50) * interval '1 hour' as d from generate_series(1, ${count}) i) t`);

  it("reads every row once and in order, and goes on from wherever it stopped", async () => {
    await fill(2_600);
    const reader = await openSource("SOURCE_OWN_URL"), types = await columnTypes(reader, "own.notes");
    for (const second of ["created_at", "day"]) {
      const stream = notes(["updated_at", second]).events![0] as EventStream, read = async (since: string | null) => { const all: Record<string, any>[] = []; for await (const rows of pages(reader, stream, types, [], [], since)) { expect(rows.length).toBeLessThanOrEqual(1000); all.push(...rows); if (all.length > 9_000) throw new Error("It never ends."); } return all; };
      const all = await read(null), at = all.map(row => row.__cursor as string);
      expect([all.length, new Set(all.map(row => row.__id)).size]).toEqual([2_600, 2_600]);
      expect(at).toEqual([...at].sort());
      // Whoever stops after a page finds all the rest from there.
      const seen = new Set(all.slice(0, 1000).map(row => row.__id));
      for (const row of await read(at[999])) seen.add(row.__id);
      expect(seen.size).toBe(2_600);
    }
    await reader.end();
  });

  it("notices a new row and a changed one, and says how many rows it can never find", async () => {
    await fill(120);
    const id = await connect(notes()), state = async (key: number) => (await sql("select props ->> 'state' as state from frondsight.events where dedupe_key like '%:notes:' || $1", [key])).map(row => row.state);
    expect((await read(id)).events).toBe(120);
    expect((await read(id)).events).toBe(0);
    await sql("insert into own.notes values (500, 'o1', 'fresh', now(), now(), null)");
    await sql("update own.notes set state = 'done', updated_at = now() where id = 1");
    expect((await read(id)).events).toBe(1);
    expect([await state(500), await state(1), await state(2)]).toEqual([["fresh"], ["done"], ["new"]]);

    const lost = async (cursor: unknown) => (await checkSource("SOURCE_OWN_URL", notes(cursor), (await siteById("s1"))!)).warnings;
    expect(await lost(["updated_at", "created_at"])).toEqual([]);
    expect(await lost("updated_at")).toEqual([expect.stringMatching(/^notes: 80 rows are never read, because updated_at is empty there\. Open Change what is read/)]);
    // A row without a time never happened, so there is nothing to miss.
    await sql("insert into own.notes values (501, 'o1', 'never', null, null, null)");
    expect([await lost(["updated_at", "created_at"]), await lost("created_at")]).toEqual([[], []]);
    await sql("insert into own.notes values (502, 'o1', 'lost', now(), null, null)");
    expect(await lost(["updated_at", "day"])).toEqual(["notes: 1 row is never read, because updated_at and day are empty there. Fill in one of the two."]);
  });

  it("says so at every read, also when not one row was found", async () => {
    await fill(1_500); await sql("update own.notes set updated_at = null");
    const id = await connect(notes("updated_at")), told = expect.stringMatching(/^notes: at least 1,000 rows are never read/);
    for (let i = 0; i < 2; i++) expect(await read(id)).toMatchObject({ events: 0, warnings: [told] });
    await sql("update own.notes set updated_at = created_at where id > 3");
    expect(await read(id)).toMatchObject({ events: 1_497, warnings: [expect.stringMatching(/^notes: 3 rows are never read/)] });
    await sql("alter table own.notes add column seen_at timestamptz not null default now()");
    expect((await checkSource("SOURCE_OWN_URL", notes("seen_at"), (await siteById("s1"))!)).warnings).toEqual([]);
    await sql("alter table own.notes drop column seen_at");
  });

  it("reads the subscriptions that were left out as soon as a second date is named", async () => {
    await put({ id: "a", updated_at: null }); await put({ id: "b" });
    const id = await connect();
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/^subs: 1 row is never read, because updated_at is empty there/)]);
    await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: mappingOf({ cursor: ["updated_at", "created_at"] }) });
    expect((await read(id)).warnings).toEqual([]);
    expect((await subs()).map(row => row.id)).toEqual(["a", "b"]);
    expect(() => mappingOf({ cursor: ["updated_at"] })).toThrow(/must be one column, or two/);
  });
});

describe("before anything is copied", () => {
  it("shows what a row becomes, and every word that decides about it", async () => {
    const site = await makeSite("s2");
    await put({ id: "a" }); await put({ id: "b", state: "betald", every: "yearly", price: 1200, created_at: days(-10) }); await put({ id: "c", state: "betald" });
    const check = await checkSource("SOURCE_OWN_URL", mappingOf(), site);
    expect(check).toMatchObject({ ok: true, counts: [{ stream: "subs", rows: 3 }], examples: [{ stream: "subs", row: { account: "o_a", plan: "pro", status: "active", revenue: 100, currency: "SEK" } }] });
    expect(check.words).toEqual([{ stream: "subs", about: "status", column: "state", list: [{ word: "betald", rows: 2 }, { word: "active", rows: 1, means: "active" }] }, { stream: "subs", about: "interval", column: "every", list: [{ word: "month", rows: 2, means: "month" }, { word: "yearly", rows: 1, means: "year" }] }]);
    expect(check.warnings.filter(text => text.startsWith("subs:"))).toEqual([expect.stringMatching(/status "betald"/)]);
  });
  it("says what is wrong with a line, and what would count twice", async () => {
    const check = await checkSource("SOURCE_OWN_URL", mappingOf({ started: "plan", quantity: "currency", plans: { column: "plan_id", table: "own.nothing", id: "id" } }, { events: [{ name: "started", table: "own.subs", id: "id", event: "subscription_started", time: "created_at", account: "org_id" }] }));
    expect(check.problems).toEqual([expect.stringMatching(/started points at plan, which is text/), expect.stringMatching(/quantity points at currency, which is text/), expect.stringMatching(/table own\.nothing does not exist/)]);
    expect(check.warnings.join()).toMatch(/subscription_started is also told by the subscriptions/);
  });
  it("notices a log that says the same as the subscriptions", async () => {
    await put({ id: "a" }); await admin("create table own.happened (id int primary key, org_id text, what text, at timestamptz); insert into own.happened values (1, 'o_a', 'subscription_started', now()), (2, 'o_a', 'report_exported', now()), (3, 'o_a', 'trial_started', now())");
    const log = (change: object = {}) => checkSource("SOURCE_OWN_URL", mappingOf({}, { events: [{ name: "log", table: "own.happened", id: "id", event: { column: "what" }, time: "at", account: "org_id", ...change }] })), twice = (check: Awaited<ReturnType<typeof log>>) => check.warnings.filter(text => /told by the subscriptions/.test(text)).map(text => text.split(" is ")[0]);
    expect(twice(await log())).toEqual(["log: subscription_started", "log: trial_started"]);
    expect(twice(await log({ where: [{ column: "what", op: "not_in", value: ["subscription_started", "trial_started"] }] }))).toEqual([]);
    expect(twice(await log({ event: { column: "what", prefix: "app_" } }))).toEqual([]);
    await admin("drop table own.happened");
  });
  it("refuses a mapping that leaves the price open", () => {
    expect(() => mappingOf({ prices: { pro: 5 } })).toThrow(/either "amount" or "prices"/);
    expect(() => mappingOf({ amount: undefined })).toThrow(/needs "amount"/);
    expect(() => mappingOf({ interval: "sometimes" })).toThrow(/must be a period/);
    expect(() => mappingOf({ status: { column: "state", means: { x: "paid" } } })).toThrow(/means\.x: must be a word such as/);
    expect(() => mappingOf({ plan: "plans.name" })).toThrow(/has no "plans"/);
  });
});

describe("a database that is connected again", () => {
  const LOG = { name: "requests", table: "own.requests", id: "id", event: "request_made", time: "created_at", account: "org_id", props: { topic: "topic" } }, LEADS = { name: "asked", table: "own.requests", id: "id", kind: "Demo", time: "created_at" };
  const all = (change: object = {}) => mappingOf({}, { events: [{ ...LOG, ...change }], leads: [LEADS] }), add = (mapping = all(), url_env = "SOURCE_OWN_URL", forget = false) => addSource("s1", { name: "Own", url_env, mapping }, forget);
  const counts = async () => (await sql("select (select count(*) from frondsight.events where name = 'request_made') as events, (select count(*) from frondsight.leads) as leads, (select count(*) from frondsight.subscriptions) as subscriptions"))[0];
  beforeEach(async () => { await put({ id: "a" }); for (const id of [1, 2]) await put({ id, topic: `t${id}`, org_id: "o_a", created_at: days(-id) }, "requests"); });

  it("carries on where it was, so nothing stands there twice", async () => {
    const id = await add(); await read(id);
    expect(await formerMapping("s1", "SOURCE_OWN_URL")).toBeUndefined();
    await removeSource("s1", id);
    expect(await counts()).toEqual({ events: 2, leads: 2, subscriptions: 0 });
    expect((await formerMapping("s1", "SOURCE_OWN_URL"))!.events).toHaveLength(1);
    await put({ id: 3, topic: "t3", org_id: "o_a", created_at: days(-1) }, "requests");
    expect(await add()).toBe(id); await read(id);
    expect(await counts()).toEqual({ events: 3, leads: 3, subscriptions: 1 });
    expect(await formerMapping("s1", "SOURCE_OWN_URL")).toBeUndefined();
  });
  it("lets what it left behind follow the new choices", async () => {
    const id = await add(); await read(id); await removeSource("s1", id);
    await add(all({ where: [{ column: "topic", op: "eq", value: "t2" }] })); await read(id);
    expect(await sql("select props from frondsight.events where name = 'request_made'")).toEqual([{ props: { topic: "t2" } }]);
    // A line that is not chosen again leaves its events, or takes them along.
    await removeSource("s1", id); await add(mappingOf());
    expect(await counts()).toMatchObject({ events: 1, leads: 2 });
    await changeSource("s1", id, { name: "Own", url_env: "SOURCE_OWN_URL", mapping: all() }); await read(id); await removeSource("s1", id); await add(mappingOf(), "SOURCE_OWN_URL", true);
    expect(await counts()).toMatchObject({ events: 0, leads: 0 });
  });
  it("starts anew for another address, and when nothing was left", async () => {
    const id = await add(); await read(id); await removeSource("s1", id);
    process.env.SOURCE_OTHER_URL = process.env.TEST_DATABASE_URL;
    expect(await add(all(), "SOURCE_OTHER_URL")).not.toBe(id);
    const again = await add(); await removeSource("s1", again, true);
    expect([again, await formerMapping("s1", "SOURCE_OWN_URL"), (await counts()).events]).toEqual([id, undefined, 0]);
    expect(await add()).not.toBe(id);
  });
});

describe("leads from your own table", () => {
  const REQUESTS = { name: "requests", table: "own.requests", id: "id", cursor: "updated_at", kind: "Demo request", time: "created_at", account: "org_id", status: "state", visit: "visit", attribution: { utm_source: "tag" }, props: { topic: "topic" } };
  // A lead with a visit of its own is asked there where it came from, like the reports do.
  const leads = () => sql("select l.id, l.source, l.kind, l.status, l.account_id, s.id is not null as visit, coalesce(l.channel, s.channel) as channel, l.props from frondsight.leads l left join frondsight.sessions s on s.id = l.session_id order by l.at");
  const request = (row: Record<string, unknown>) => put({ created_at: days(-3), updated_at: days(-3), ...row }, "requests");

  it("brings them in with where they came from, and follows what becomes of them", async () => {
    await request({ id: 1, topic: "voice", state: "new", tag: "google", note: "Ring Anna" }); await request({ id: 2, created_at: days(2) });
    const id = await connect(parseMapping({ leads: [REQUESTS] }));
    expect((await read(id)).warnings).toEqual([expect.stringMatching(/dated in the future/)]);
    expect(await leads()).toMatchObject([{ source: "sync", kind: "Demo request", status: "new", account_id: null, props: { topic: "voice" } }]);
    expect(await sql("select name, ts, props from frondsight.events")).toMatchObject([{ name: "lead", props: { kind: "Demo request", topic: "voice" } }]);
    await sql("insert into frondsight.accounts (site_id, id, created_at) values ('s1', 'o1', now())");
    await request({ id: 1, topic: "voice", state: "won", tag: "google", org_id: "o1", updated_at: days(-1) });
    await read(id);
    expect(await leads()).toMatchObject([{ status: "won", account_id: "o1" }]);
    expect(await sql("select utm_source, attributed_by from frondsight.accounts where id = 'o1'")).toEqual([{ utm_source: "google", attributed_by: "lead" }]);
  });

  it("is the same lead as the one the page told of", async () => {
    const site = await makeSite("s2"), hit = (name: string, extra: object, when: Date) => recordBrowserHit(site, { s: "s2", n: name, u: "https://shop.se/demo", ...extra } as any, from("1.2.3.4", UA), when);
    await hit("$pageview", { k: "view-000001", us: "google", um: "cpc" }, days(-3)); await hit("lead", { k: "view-000002", p: { kind: "Demo request", size: "5 rooms" } }, new Date(days(-3).getTime() + 60_000));
    await request({ id: 1, state: "new", topic: "voice", visit: "fs_visit_view-000001", created_at: new Date(days(-3).getTime() + 61_000) });
    const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s2', 'Own', 'SOURCE_OWN_URL', $1) returning id", [JSON.stringify(parseMapping({ leads: [REQUESTS] }))]);
    await read(id); await read(id);
    expect(await leads()).toMatchObject([{ source: "sync", kind: "Demo request", status: "new", visit: true, channel: "Paid search", props: { size: "5 rooms", topic: "voice" } }]);
    expect(await sql("select 1 from frondsight.events where name = 'lead'")).toHaveLength(1);
  });

  it("stays when its line leaves, unless that is taken back too", async () => {
    await request({ id: 1, tag: "google", org_id: "o1" });
    await sql("insert into frondsight.accounts (site_id, id, created_at) values ('s1', 'o1', now())");
    const id = await connect(parseMapping({ leads: [REQUESTS] }));
    await read(id);
    expect(await removeSource("s1", id)).toMatchObject({ leads: 0 });
    expect(await leads()).toHaveLength(1);
    const again = await connect(parseMapping({ leads: [REQUESTS] }));
    await read(again);
    expect(await removeSource("s1", again, true)).toMatchObject({ leads: 1 });
    expect(await leads()).toHaveLength(1);
  });
});
