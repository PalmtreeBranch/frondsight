import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { runChores } from "../lib/chores/run.ts";
import { twice as chore } from "../lib/chores/twice.ts";
import { tx } from "../lib/core/db.ts";
import { dropOldData } from "../lib/core/scheduler.ts";
import { siteById } from "../lib/core/sites.ts";
import { insertEvent, type StoredEvent } from "../lib/ingest/event.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { forgetRates } from "../lib/money/rates.ts";
import { disconnectProvider } from "../lib/payments/connect.ts";
import { HEARSAY, tieCustomer } from "../lib/payments/owner.ts";
import { pairsOf, wordsOf, type Half } from "../lib/payments/pairs.ts";
import { areDifferent, countBoth, countOnce, lookTwice, toldAll, twiceOf } from "../lib/payments/twice.ts";
import { aloneWords, twiceWords } from "../lib/payments/words.ts";
import { storing } from "../lib/usage/meter.ts";

/* One payment that is told by the shop itself and by the company that took the money. */

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, START = Date.UTC(2026, 10, 1, 9);
let made = 0;
const half = (at: number, amount: number, more: Partial<Half> = {}): Half => ({ id: String(++made), at, amount, currency: "EUR", account: null, who: null, words: [], ...more });
const pairs = (own: Half[], theirs: Half[]) => pairsOf(own, theirs).map(pair => [pair.own.id, pair.theirs.id, pair.sure]);

describe("the number of a payment", () => {
  it("is found in the id and in the properties of what the shop sent, whoever made it", () => {
    expect(wordsOf("s:in_1MtHbELkdIwHu7ixl4OzzPMv", {})).toEqual(["in_1MtHbELkdIwHu7ixl4OzzPMv"]);
    expect(wordsOf("s:invoice-pi_3MtwBwLkdIwHu7ix28a3tqPa-paid", {})).toEqual([]);
    expect(wordsOf("s:invoice:pi_3MtwBwLkdIwHu7ix28a3tqPa", { plan: "team" })).toEqual(["pi_3MtwBwLkdIwHu7ix28a3tqPa"]);
    expect(wordsOf("2f1a0c1e-0000-4000-8000-000000000001:invoices:txn_01h8bxryv3065dyh6103p3yg28", {})).toEqual(["txn_01h8bxryv3065dyh6103p3yg28"]);
    expect(wordsOf(null, { transaction: "https://pay.example.com/receipt/ch_3MmlLrLkdIwHu7ix0snN0B15?x=1" })).toEqual(["ch_3MmlLrLkdIwHu7ix0snN0B15"]);
    expect(wordsOf(null, { order: 1234, paid: true, note: "in_short", days: 7 })).toEqual(["1234"]);
  });
});

describe("two payments are one", () => {
  it("by their number, however far apart and whatever the tax", () => {
    const own = half(START, 39.2, { words: ["in_1MtHbELkdIwHu7"] }), theirs = half(START - 9 * DAY, 49, { words: ["in_1MtHbELkdIwHu7", "pi_3MtwBwLkdIwHu7"] });
    expect(pairs([own], [theirs])).toEqual([[own.id, theirs.id, true]]);
    // A refund names the payment that it gives back, and is not that payment.
    const back = half(START + DAY, -49, { words: ["pi_3MtwBwLkdIwHu7"] }), given = half(START + DAY, -49, { words: ["re_3MtwBwLkdIwHu7", "pi_3MtwBwLkdIwHu7"] });
    expect(pairs([back], [theirs])).toEqual([]);
    expect(pairs([back, own], [theirs, given])).toEqual([[back.id, given.id, true], [own.id, theirs.id, true]]);
    // The number of an order can be the number of anything.
    expect(pairs([half(START, 25, { words: ["1042"] })], [half(START + 9 * DAY, 49, { words: ["1042"] })])).toEqual([]);
  });

  it("by their number also when the shop tells of one several times, line by line or from two places", () => {
    const lines = [half(START, 20, { words: ["pi_3MtwBwLkdIwHu7"] }), half(START, 29, { words: ["pi_3MtwBwLkdIwHu7"] })], theirs = half(START + MINUTE, 49, { words: ["in_1MtHbELkdIwHu7", "pi_3MtwBwLkdIwHu7"] });
    expect(pairs(lines, [theirs])).toEqual(lines.map(item => [item.id, theirs.id, true]));
    // On a later page of the same look, or told by the other one of the two.
    expect(pairsOf([lines[1]], [theirs], new Set([theirs.id]))).toMatchObject([{ own: lines[1], theirs, sure: true }]);
    expect(pairsOf([half(START, 49)], [half(START, 49, { id: "taken" })], new Set(["taken"]))).toEqual([]);
    // Two refunds of one payment name the same payment. A second one over another amount is one that nobody has told of yet.
    const back = [half(START + DAY, -10, { words: ["pi_3MtwBwLkdIwHu7"] }), half(START + 2 * DAY, -5, { words: ["pi_3MtwBwLkdIwHu7"] })], given = half(START + DAY, -10, { words: ["re_3MtwBwLkdIwHu7", "pi_3MtwBwLkdIwHu7"] });
    expect(pairs(back, [theirs, given])).toEqual([[back[0].id, given.id, true]]);
    // The number of an order can be the number of anything, so two orders of one amount are not one order.
    expect(pairs([half(START, 25, { words: ["1042"] }), half(START + 9 * DAY, 25, { words: ["1042"] })], [half(START, 25, { words: ["1042"] })])).toHaveLength(1);
  });

  it("by the same amount for the same account within a day, each of them once", () => {
    const own = [half(START, 49, { who: "acme" }), half(START + 2 * HOUR, 49, { who: "acme" }), half(START, 49, { who: "globex" }), half(START, 0, { who: "acme" })];
    const theirs = [half(START + 2 * HOUR + 1, 49, { who: "acme" }), half(START + 25 * HOUR, 49, { who: "globex" }), half(START, 49, { who: "acme", currency: "USD" }), half(START, 0, { who: "acme" })];
    expect(pairs(own, theirs)).toEqual([[own[1].id, theirs[0].id, true]]);
  });

  it("by the same amount at the same moment, when that is no accident", () => {
    // Everything that the shop tells of is there, although the provider never heard whose it is.
    const days = Array.from({ length: 12 }, (_, day) => START + day * DAY + day * 37 * MINUTE), own = days.map(at => half(at + 5_000, 49, { who: `a${at}` })), theirs = days.map(at => half(at, 49, { who: `cus_${at}` }));
    expect(pairs(own, theirs)).toEqual(own.map((item, i) => [item.id, theirs[i].id, true]));
    // One of twelve is none either, as long as there is hardly one a day.
    expect(pairs(own, theirs.slice(0, 1))).toEqual([[own[0].id, theirs[0].id, true]]);
    // The same price a hundred times a day: some are always close. When all of them are, it is no accident any more.
    let seed = 7; const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    const busy = Array.from({ length: 1_400 }, () => half(START + random() * 14 * DAY, 49)), bank = Array.from({ length: 60 }, () => half(START + (2 + random() * 10) * DAY, 49));
    expect(pairs(bank, busy)).toEqual([]);
    const middle = busy.filter(item => item.at > START + 3 * DAY && item.at < START + 10 * DAY); expect(pairs(middle.map(item => half(item.at + 4_000, 49)), busy)).toHaveLength(middle.length);
    // Everybody is billed at nine in the morning, those with a card and those by bank.
    const nine = Array.from({ length: 10 }, (_, day) => START + day * DAY), cards = nine.flatMap(at => [1, 2, 3].map(n => half(at + n * 1_000, 49)));
    expect(pairs(nine.map(at => half(at, 49)), cards)).toEqual([]);
    // Both sides know whose it is, and it is not the same one: a bank transfer at the moment when somebody else pays by card.
    const first = [0, 1, 2, 3, 4].map(month => half(START + month * 30 * DAY, 49, { account: "acme" })), card = first.map(({ at }) => half(at, 49, { account: "globex" }));
    expect(pairs(first, card)).toEqual([]); expect(pairs(first, card.map(item => ({ ...item, account: null })))).toHaveLength(5);
    // Two at the same moment are both there twice, but nobody knows which is which.
    const [a, b, x, y] = [half(START, 49), half(START + 1_000, 49), half(START + 200, 49), half(START + 1_100, 49)];
    expect(pairs([a, b], [x, y])).toEqual([[b.id, y.id, false], [a.id, x.id, false]]);
  });
});

const total = async () => (await sql<{ n: number; sum: number }>("select count(*)::int as n, coalesce(sum(revenue), 0)::float8 as sum from frondsight.events where site_id = 's1' and revenue is not null"))[0];
const site = async () => (await siteById("s1"))!;
/** What the shop's own server sends. */
const send = async (...events: Record<string, unknown>[]) => { const result = await recordServerEvents(await site(), events); expect(result).toMatchObject({ errors: [] }); return result; };
const paid = (id: string, revenue: number, at: Date | string, more: Record<string, unknown> = {}) => ({ event: "invoice_paid", id, revenue, currency: "EUR", timestamp: new Date(at).toISOString(), accountId: "acme", ...more });
/** What a provider tells. */
const told = async (event: Partial<Omit<StoredEvent, "source">> & { source?: string; dedupe: string; revenue: number; ts: Date }) => { const place = await site(); await storing(place, db => insertEvent(db, { siteId: "s1", name: event.revenue < 0 ? "refund" : "invoice_paid", source: "stripe", currency: "EUR", ...event } as StoredEvent)); };
const stripe = () => insert("stripe_connections", { site_id: "s1", key_enc: "x", key_end: "7890", connected_at: inDays(-100), heard_at: new Date(), ok_at: new Date() });
const look = async () => { for (let turn = 0; turn < 60; turn++) if (!("again" in (await lookTwice(await site(), { forMs: 0 })))) return; throw new Error("It never ends."); };
/** Has it looked at, as the chore does in the background. */
const seen = async () => { await toldAll("s1"); await look(); return twiceOf("s1"); };

describe("on a site", () => {
  beforeEach(async () => { await reset(); });
  afterAll(stop);

  it("a payment that Stripe tells of as well counts once from when somebody says so, and both count again when they want that", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    await send(paid("in_1MtHbELkdIwHu7", 49, inDays(-3)), { event: "report_made", accountId: "acme" });
    await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" });
    expect(await total()).toEqual({ n: 2, sum: 98 });
    // It is told, and nothing changes by itself.
    expect(await seen()).toMatchObject({ once: false, told: ["stripe"], out: 0, working: null, found: { payments: 1, amounts: { EUR: 49 }, providers: ["stripe"], own: ["server"], alone: 0 }, some: [{ amount: 49, currency: "EUR", account: "acme", own: "server", provider: "stripe" }] });
    expect(await total()).toEqual({ n: 2, sum: 98 });

    await countOnce(await site(), true);
    expect(await total()).toEqual({ n: 1, sum: 49 });
    expect(await twiceOf("s1")).toMatchObject({ once: true, out: 1, working: null, found: { payments: 0, amounts: {} }, some: [] });
    // The event stays, and what it came to stands beside it.
    expect(await sql("select source, revenue, currency, was, was_currency from frondsight.events where name = 'invoice_paid' order by source")).toEqual([{ source: "server", revenue: null, currency: null, was: 49, was_currency: "EUR" }, { source: "stripe", revenue: 49, currency: "EUR", was: null, was_currency: null }]);
    // What comes from now on has no amount from the start, also when it is sent again.
    await send(paid("in_2NtHbELkdIwHu7", 49, inDays(-1))); await send(paid("in_2NtHbELkdIwHu7", 49, inDays(-1)));
    expect(await total()).toEqual({ n: 1, sum: 49 }); expect(await seen()).toMatchObject({ out: 2, found: { payments: 0, alone: 0 } });

    await countBoth(await site());
    expect(await total()).toEqual({ n: 3, sum: 147 });
    expect(await sql("select count(*)::int as n from frondsight.events where was is not null")).toEqual([{ n: 0 }]);
    expect(await seen()).toMatchObject({ once: false, out: 0, found: { payments: 1, amounts: { EUR: 49 } } });
  });

  it("counts once as well when the server and the database of a shop both tell of what Stripe knows", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    // One names the number at Stripe, and the other two only their own.
    await send(paid("in_1MtHbELkdIwHu7", 49, inDays(-3)), paid("order-17", 20, inDays(-2)));
    for (const [id, revenue, days] of [["in_1MtHbELkdIwHu7", 49, -3], ["17", 20, -2]] as const) await told({ source: "sync", dedupe: `2f1a0c1e-0000-4000-8000-000000000009:invoices:${id}`, revenue, ts: inDays(days), accountId: "acme" });
    await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" }); await told({ dedupe: "st:in_2NtHbELkdIwHu7", revenue: 20, ts: inDays(-2), accountId: "acme" });
    expect(await total()).toEqual({ n: 6, sum: 207 });
    const { found } = await seen(); expect(found).toMatchObject({ payments: 4, amounts: { EUR: 138 }, providers: ["stripe"], alone: 0 }); expect(found!.own.toSorted()).toEqual(["server", "sync"]);
    expect(twiceWords(found!)).toEqual({ title: "4 payments came from your server or your database and from Stripe", text: "Both are counted, so revenue is EUR 138 too high." });
    await countOnce(await site(), true); expect(await total()).toEqual({ n: 2, sum: 69 }); expect(await twiceOf("s1")).toMatchObject({ out: 4, found: { payments: 0, alone: 0 } });
    await countBoth(await site()); expect(await total()).toEqual({ n: 6, sum: 207 });
  });

  it("leaves the past alone when nobody asked for it, and says that it still counts twice", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    await send(paid("1", 49, inDays(-3))); await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" });
    await countOnce(await site(), false); await send(paid("2", 20, inDays(-1)));
    expect(await total()).toEqual({ n: 2, sum: 98 });
    expect(await twiceOf("s1")).toMatchObject({ once: true, out: 1, found: { payments: 1, amounts: { EUR: 49 } } });
    await countOnce(await site(), true);
    expect(await total()).toEqual({ n: 1, sum: 49 });
  });

  it("is never left out by itself, and a payment that nobody else knows of is not called double", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-30), accountId: "globex" });
    await send(paid("bank-1", 900, inDays(-5)), paid("bank-2", 900, inDays(-4)), paid("bank-3", 900, new Date()), paid("before-stripe", 900, inDays(-60)));
    expect(await seen()).toMatchObject({ found: { payments: 0, alone: 2, aloneAmounts: { EUR: 1800 } }, some: [] });
    expect(await total()).toEqual({ n: 5, sum: 3649 });
  });

  it("says nothing of an account that is ignored, whose payments are in no sum, and still counts them once", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe(); const both = [["in_1MtHbELkdIwHu7", 49, "acme"], ["in_2NtHbELkdIwHu7", 20, "team"]] as const;
    for (const [id, revenue, accountId] of both) { await send(paid(id, revenue, inDays(-3), { accountId })); await told({ dedupe: `st:${id}`, revenue, ts: inDays(-3), accountId }); }
    await send(paid("bank-1", 900, inDays(-2), { accountId: "team" })); await told({ dedupe: "st:in_3PtHbELkdIwHu7", revenue: 5, ts: inDays(-9), accountId: "acme" }); await sql("update frondsight.accounts set excluded = true where id = 'team'");
    expect(await seen()).toMatchObject({ found: { payments: 1, amounts: { EUR: 49 }, alone: 0 }, some: [{ account: "acme" }] });
    // Somebody may count the account again one day.
    await countOnce(await site(), true); expect(await sql("select source, account_id, revenue::float8 from frondsight.events where revenue is not null order by revenue")).toEqual([["stripe", "acme", 5], ["stripe", "team", 20], ["stripe", "acme", 49], ["server", "team", 900]].map(([source, account_id, revenue]) => ({ source, account_id, revenue })));
  });

  it("a payment that only the shop tells of is spoken of as one, before the choice and after it", () => {
    const found = { alone: 1, aloneAmounts: { EUR: 900 }, own: ["server" as const], days: 90 }, several = { ...found, alone: 3, aloneAmounts: {}, own: [] };
    expect(aloneWords(found, ["stripe"], false)).toEqual({ title: "One payment came only from your server", text: "It came to EUR 900, and Stripe does not know it. It stays as it is. Later ones like it, such as bank transfers, would not be counted any more." });
    expect(aloneWords(found, ["stripe", "polar"], true)).toEqual({ title: "One payment came only from your server, so nobody counts it", text: "It came to EUR 900 in the last 90 days. To have such payments counted, count both again, and leave the amount out on your side for what is paid through Stripe and Polar." });
    expect(aloneWords(several, ["stripe", "polar"], false)).toEqual({ title: "3 payments came only from your server or your database", text: "Stripe and Polar do not know them. Those that are here stay as they are. Later ones like them, such as bank transfers, would not be counted any more." });
    expect(aloneWords(several, ["stripe"], true)).toEqual({ title: "3 payments came only from your server or your database, so nobody counts them", text: "To have such payments counted, count both again, and leave the amount out on your side for what is paid through Stripe." });
  });

  it("they are different payments: nobody is told about these again, and about the next one they are", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    await send(paid("1", 49, inDays(-3))); await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" });
    expect(await seen()).toMatchObject({ found: { payments: 1 } });
    await areDifferent(await site()); expect(await twiceOf("s1")).toMatchObject({ once: false, found: { payments: 0 } }); expect(await seen()).toMatchObject({ found: { payments: 0 } });
    await send(paid("2", 20, inDays(-1))); await told({ dedupe: "st:in_2NtHbELkdIwHu7", revenue: 20, ts: inDays(-1), accountId: "acme" });
    expect(await seen()).toMatchObject({ found: { payments: 1, amounts: { EUR: 20 } } });
    // And they are not taken off with the others either.
    await countOnce(await site(), true); expect(await total()).toEqual({ n: 3, sum: 118 });
  });

  it("adds up refunds and several currencies the way they were counted, and brings every cent back", async () => {
    await makeSite("s1", { currency: "EUR", convert: true }); await stripe();
    await sql("insert into frondsight.rates (day, currency, rate) select d::date, c, r + extract(day from d)::numeric / 1000 from generate_series(current_date - 20, current_date, interval '1 day') d, (values ('USD', 1.1736), ('SEK', 10.8765)) t (c, r)"); forgetRates();
    const at = inDays(-5);
    for (const [index, [amount, currency]] of ([[49.99, "USD"], [1_299, "SEK"], [-12.5, "USD"], [20.01, "EUR"]] as const).entries()) {
      const id = `${amount < 0 ? "re" : "in"}_${index}MtHbELkdIwHu7`;
      await send(paid(id, amount, at, { currency })); await told({ dedupe: `st:${id}`, revenue: amount, currency, ts: at, accountId: "acme" });
    }
    const before = await sql("select dedupe_key, revenue::text, currency, was::text, was_currency from frondsight.events order by dedupe_key"), sum = await total();
    const { found } = await seen(); expect(found!.payments).toBe(3);
    // The page shows the newest ones first, however close the two halves of each are.
    for (const [index, id] of ["in_7MtHbELkdIwHu7", "in_8MtHbELkdIwHu7", "in_9MtHbELkdIwHu7"].entries()) { const ts = inDays(-index - 1); await send(paid(id, 7, ts)); await told({ dedupe: `st:${id}`, revenue: 7, ts: new Date(ts.getTime() - (index === 1 ? 1 : 900)), accountId: "acme" }); }
    const { some } = await seen(); expect(some.map(row => row.at.getTime())).toEqual(some.map(row => row.at.getTime()).toSorted((a, b) => b - a)); expect(some).toHaveLength(5);
    await sql("delete from frondsight.events where was is null and revenue = 7 or was = 7"); await seen();
    await countOnce(await site(), true); const once = await total(); expect(once.n).toBe(4);
    expect(Object.values(found!.amounts).reduce((all, amount) => all + amount, 0)).toBeCloseTo(sum.sum - once.sum, 3);
    await countBoth(await site()); expect(await sql("select dedupe_key, revenue::text, currency, was::text, was_currency from frondsight.events order by dedupe_key")).toEqual(before);
  });

  it("goes through years page by page, and a provider that is connected later is looked through as well", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    const many = (source: string, key: string, days = "") => sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, dedupe_key, props)
      select 's1', now() - i * interval '7 hours' - interval '1 hour', 'invoice_paid', '${source}', 'a' || i % 40, 10 + i % 3, 'EUR', '${key}' || i, '{}' from generate_series(1, 2600) i ${days}`);
    await many("server", "s:x"); await many("stripe", "st:in_", "where i <= 1300");
    expect((await seen()).found).toMatchObject({ payments: 308, own: ["server"], providers: ["stripe"] });
    await countOnce(await site(), true); for (let turn = 0; turn < 20 && (await twiceOf("s1")).working; turn++) await look();
    expect(await twiceOf("s1")).toMatchObject({ out: 1300, working: null });
    expect((await total()).n).toBe(2600);
    // More of what Stripe had is read in the meantime.
    await many("stripe", "st:in_", "where i > 1300");
    expect(await seen()).toMatchObject({ out: 2600, found: { payments: 0 } }); expect((await total()).n).toBe(2600);
    // And the database of the shop has all of them too.
    await many("sync", "2f1a0c1e-0000-4000-8000-000000000009:invoices:"); expect((await total()).n).toBe(5200); await toldAll("s1"); await look(); for (let turn = 0; turn < 20 && (await twiceOf("s1")).working; turn++) await look();
    expect(await twiceOf("s1")).toMatchObject({ out: 5200, working: null, found: { payments: 0, alone: 0 } }); expect((await total()).n).toBe(2600);
    await countBoth(await site()); await look(); expect(await twiceOf("s1")).toMatchObject({ out: 0, working: null }); expect((await total()).n).toBe(7800);
  });

  it("changes its mind in the middle, and the last word counts", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    for (const [source, key] of [["server", "s:x"], ["stripe", "st:in_"]]) await sql(`insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, dedupe_key) select 's1', now() - i * interval '7 hours' - interval '1 hour', 'invoice_paid', $1, 'a', 10, 'EUR', $2 || i from generate_series(1, 2500) i`, [source, key]);
    for (let round = 0; round < 3; round++) await Promise.all([countOnce(await site(), true), look(), countBoth(await site()), look(), areDifferent(await site())]);
    await countBoth(await site()); await look();
    expect(await twiceOf("s1")).toMatchObject({ once: false, out: 0 }); expect((await total()).n).toBe(5000);
  });

  it("a look that was under way does not write over what somebody said in the meantime", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe(); await send(paid("1", 49, inDays(-3))); await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" });
    expect((await seen()).found).toMatchObject({ payments: 1 }); await toldAll("s1");
    // It has found the two and is about to write them down. At that moment somebody says that they are different.
    let looks: Promise<void> | undefined;
    await tx(async db => {
      await db.query("select 1 from frondsight.chores where id = 'twice' and site_id = 's1' for update"); looks = look();
      await vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(1), { timeout: 20_000, interval: 20 });
      await db.query("update frondsight.chores set state = (state - array['scan', 'found']) || jsonb_build_object('said', 'different', 'apart', (select max(id)::text from frondsight.events)) where id = 'twice' and site_id = 's1'");
    });
    await looks; expect((await twiceOf("s1")).found).toMatchObject({ payments: 0 }); expect((await sql("select state ->> 'said' as said from frondsight.chores where id = 'twice'"))[0].said).toBe("different");
  });

  it("gives a customer of the provider to the account that the shop named for the same payment", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe();
    // Stripe only knows its own number, and somebody at Polar stands for an account that is known.
    for (const [customer, source, id] of [["cus_1", "stripe", "st:in_1MtHbELkdIwHu7"], ["polar:c1", "polar", "po:2f1a0c1e-0000-4000-8000-000000000001"]] as const) {
      await told({ dedupe: id, source, revenue: 49, ts: inDays(-3), accountId: customer, props: { customer } });
      await tx(db => tieCustomer(db, "s1", customer, customer)); await sql("insert into frondsight.accounts (site_id, id) values ('s1', $1) on conflict do nothing", [customer]);
    }
    await send(paid("in_1MtHbELkdIwHu7", 49, inDays(-3), { accountId: "acme" }), paid("order-2f1a0c1e-0000-4000-8000-000000000001", 49, inDays(-3), { accountId: "globex", properties: { order: "2f1a0c1e-0000-4000-8000-000000000001" } }));
    expect(await seen()).toMatchObject({ found: { payments: 2 } });
    expect(await sql("select customer_id, account_id from frondsight.stripe_customers order by 1")).toEqual([{ customer_id: "cus_1", account_id: "cus_1" }, { customer_id: "polar:c1", account_id: "polar:c1" }]);
    await countOnce(await site(), true);
    expect(await sql("select customer_id, account_id from frondsight.stripe_customers order by 1")).toEqual([{ customer_id: "cus_1", account_id: "acme" }, { customer_id: "polar:c1", account_id: "globex" }]);
    expect(await sql("select source, account_id from frondsight.events where revenue is not null order by 1")).toEqual([{ source: "polar", account_id: "globex" }, { source: "stripe", account_id: "acme" }]);
    expect(await sql("select id from frondsight.accounts order by 1")).toEqual([{ id: "acme" }, { id: "globex" }]);
  });
  it("leaves a customer alone who pays for two accounts, because nobody can say which of them that is", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe(); await sql("insert into frondsight.accounts (site_id, id) values ('s1', 'cus_1')"); await tx(db => tieCustomer(db, "s1", "cus_1", "cus_1"));
    for (const [id, accountId] of [["in_1MtHbELkdIwHu7", "acme"], ["in_2NtHbELkdIwHu7", "globex"]]) { await told({ dedupe: `st:${id}`, revenue: 49, ts: inDays(-3), accountId: "cus_1", props: { customer: "cus_1" } }); await send(paid(id, 49, inDays(-3), { accountId })); }
    expect(await seen()).toMatchObject({ found: { payments: 2 } }); await countOnce(await site(), true); expect(await total()).toEqual({ n: 2, sum: 98 });
    expect(await sql("select customer_id, account_id from frondsight.stripe_customers")).toEqual([{ customer_id: "cus_1", account_id: "cus_1" }]); expect(await sql("select distinct account_id from frondsight.events where source = 'stripe'")).toEqual([{ account_id: "cus_1" }]);
  });
  it("and with them whoever paid in the same visit, when that is all that was known", async () => {
    await makeSite("s1", { currency: "EUR" }); await stripe(); const guest = "buyer_0123456789ab"; await sql("insert into frondsight.accounts (site_id, id) values ('s1', $1)", [guest]);
    for (const [dedupe, revenue, props] of [["st:pi_1MtHbELkdIwHu6", 9, {}], ["st:in_1MtHbELkdIwHu7", 49, { customer: "cus_1" }]] as const) await told({ dedupe, revenue, ts: inDays(-3), accountId: guest, props });
    await tx(db => tieCustomer(db, "s1", "cus_1", guest)); await sql("update frondsight.stripe_customers set made_by = $1", [HEARSAY]);
    await send(paid("in_1MtHbELkdIwHu7", 49, inDays(-3), { accountId: "acme" })); await seen(); await countOnce(await site(), true);
    expect(await sql("select customer_id, account_id, made_by from frondsight.stripe_customers")).toEqual([{ customer_id: "cus_1", account_id: "acme", made_by: null }]);
    expect(await sql("select distinct account_id from frondsight.events where revenue is not null")).toEqual([{ account_id: "acme" }]); expect(await sql("select id from frondsight.accounts")).toEqual([{ id: "acme" }]);
  });

  it("still says so after the provider is gone, and then the shop's own count again", async () => {
    await makeSite("s1", { currency: "EUR" }); await insert("payment_connections", { site_id: "s1", provider: "polar", key_end: "7890", connected_at: inDays(-100), ok_at: new Date() });
    await send(paid("1", 49, inDays(-3))); await told({ dedupe: "po:2f1a0c1e-0000-4000-8000-000000000001", source: "polar", revenue: 49, ts: inDays(-3), accountId: "acme" });
    expect(await seen()).toMatchObject({ told: ["polar"], found: { payments: 1, providers: ["polar"] } });
    await disconnectProvider("s1", "polar"); await runChores("quick", { chores: [chore], fresh: true });
    expect(await seen()).toMatchObject({ told: [], found: { payments: 1 } });
    await countOnce(await site(), true); expect(await total()).toEqual({ n: 1, sum: 49 });
    await send(paid("2", 20, inDays(-1))); expect(await total()).toEqual({ n: 2, sum: 69 });
  });

  it("keeps a left out payment as long as any other, and room for exactly what is there", async () => {
    const back = hostedOn();
    try {
      await makeSite("s1", { currency: "EUR", retention_months: 1, workspace_id: await workspaceIn("active") }); await stripe();
      await send(paid("in_1MtHbELkdIwHu7", 49, inDays(-3))); await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "cus_1", props: { customer: "cus_1" } });
      await countOnce(await site(), true); expect(await total()).toEqual({ n: 1, sum: 49 });
      const workspace = (await site()).workspace_id;
      await expectCounted(workspace); await countBoth(await site()); await expectCounted(workspace); await countOnce(await site(), true); await expectCounted(workspace);
      await sql("update frondsight.events set ts = now() - interval '200 days'"); await dropOldData(await site());
      expect(await sql("select count(*)::int as n from frondsight.events")).toEqual([{ n: 2 }]);
    } finally { back(); }
  });

  it("is found by the chore once a day, only for sites with a provider", async () => {
    await makeSite("s1", { currency: "EUR" }); await makeSite("s2"); await stripe();
    await send(paid("1", 49, inDays(-3))); await told({ dedupe: "st:in_1MtHbELkdIwHu7", revenue: 49, ts: inDays(-3), accountId: "acme" });
    await runChores("quick", { chores: [chore], fresh: true }); expect(await sql("select site_id from frondsight.chores where id = 'twice'")).toEqual([{ site_id: "s1" }]);
    await sql("update frondsight.chores set next_at = now() where id = 'twice'"); await runChores("quick", { chores: [chore] });
    expect(await twiceOf("s1")).toMatchObject({ found: { payments: 1 } });
    const [{ hours }] = await sql("select extract(epoch from next_at - now())::float8 / 3600 as hours from frondsight.chores where id = 'twice'"); expect(hours).toBeGreaterThan(23);
    // While a provider is still telling of the past, nobody knows yet what is there twice.
    await sql("update frondsight.stripe_connections set stage = 'invoices'"); expect(await lookTwice(await site())).toEqual({ again: 10 });
  });
});
