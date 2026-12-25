import { one, type Queryable } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { tallyEvents, toCount } from "../ingest/event.ts";
import { toldBy, type Fact, type Subscription } from "../ingest/subscriptions.ts";
import { alone, ask } from "../query/ask.ts";
import { storing } from "../usage/meter.ts";
import { dayOf, FIRST, plusDays, ratesFor, ratesHere, type Found } from "./rates.ts";

/**
 * Amounts in another currency are counted in the currency of the site when they are stored, so no sum has to know about it.
 * What an amount was stays beside it (`was`, `was_currency`), and everything is always worked out from that. So the currency of
 * a site can be changed back and forth, and the first state comes back to the cent.
 *
 * An amount without a rate stays in its own currency, and reports leave it out of their sums, as they did before there were rates.
 */
export interface MoneySite { currency: string; /** Whether other currencies are counted as well. Left out it means no. */ convert?: boolean }
/** The settings as they stand now. Whoever stores a lot asks in every transaction, because the site that they hold can be minutes old. */
export const moneySite = async (db: Queryable, siteId: string): Promise<Required<MoneySite> | undefined> => (await db.query("select currency, convert from frondsight.sites where id = $1", [siteId])).rows[0];

/**
 * What became of an amount. `same`: it was in the currency of the site. `counted`: worked out by a rate. The others stayed as they
 * were: `off` because the site does not want it, `later` because the rate has not come yet, and `none` because the bank has none.
 */
export type How = "same" | "counted" | "off" | "later" | "none";
export interface Counted {
  /** What is stored, and in which currency. */ amount: number; currency: string;
  /** What it was, when something else is stored. */ was: number | null; wasCurrency: string | null;
  how: How; /** What one of the other currency was worth in this one, to show it, and the day that the rate is from. */ rate?: number; from?: string;
}
/** Why an amount stands apart, for the page that shows it. */
export const APART: Record<Exclude<How, "same" | "counted">, (currency: string, site: string) => string> = {
  off: (currency, site) => `Amounts in ${currency} are not added up, because this site counts in ${site} and does not convert other currencies.`,
  later: currency => `The rate for ${currency} has not come yet. These amounts are counted as soon as it has.`,
  none: (currency, site) => `The European Central Bank has no rate between ${currency} and ${site} for that day, so these amounts stand apart.`,
};

/** Currencies without a smaller coin, and the ones that divide by a thousand. All others have two decimals. */
const WHOLE = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]), THREE = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
export const decimalsOf = (currency: string): number => (WHOLE.has(currency) ? 0 : THREE.has(currency) ? 3 : 2);

/**
 * How exactly each kind of amount is kept, and how large it may be, as its column has it. A payment to the smallest coin. What a
 * subscription is worth a month to four places, because a year does not divide by twelve. A cost to two at most.
 */
export type Kind = "payment" | "month" | "cost";
const KEPT: Record<Kind, { places: number; below: number; to: (currency: string) => number }> = {
  payment: { places: 3, below: 1e13, to: decimalsOf }, month: { places: 4, below: 1e12, to: () => 4 }, cost: { places: 2, below: 1e12, to: currency => Math.min(2, decimalsOf(currency)) },
};

// Whole numbers of any length, because the last cent has to be right: 0.285 is a little less than that in a computer.
const TEN = (places: number) => 10n ** BigInt(places);
/** Divides, and a half goes away from zero. So a refund is worth exactly as much as the payment it gives back. */
const divided = (a: bigint, b: bigint) => { const whole = ((a < 0n ? -a : a) * 2n + b) / (2n * b); return a < 0n ? -whole : whole; };
/** A decimal number as a whole one, and how many of its digits stood behind the point. */
function digits(value: number | string): [number: bigint, places: number] | null {
  const text = typeof value === "number" && /e/.test(String(value)) && Math.abs(value) < 1e20 ? value.toFixed(20) : String(value), [, sign, whole, rest = ""] = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text) ?? [];
  return whole === undefined ? null : [BigInt(`${sign}${whole}${rest}`), rest.length];
}
const rounded = ([number, had]: [bigint, number], places: number) => (had <= places ? number * TEN(places - had) : divided(number, TEN(had - places)));
const written = (number: bigint, places: number): string => { const text = String(number < 0n ? -number : number).padStart(places + 1, "0"), cut = text.length - places; return `${number < 0n ? "-" : ""}${text.slice(0, cut)}${places ? `.${text.slice(cut)}` : ""}`; };

/** One rate for whatever has to stay comparable, such as all that a subscription was ever worth. `of` gives what is stored for an amount. */
export interface Exchange { how: How; rate?: number; from?: string; of(amount: number | string, kind?: Kind): Counted }

function exchangeBy(site: MoneySite, currency: string, day: string, found: (day: string, currency: string) => Found): Exchange {
  const target = site.currency, plain = (how: How, amount: number | string, kind: Kind): Counted => {
    const read = digits(amount), { places } = KEPT[kind], value = read ? Number(written(rounded(read, places), places)) : Number(amount);
    // The costs of ads have no currency of their own in the table. One that cannot be counted adds nothing, and what it was stands beside it.
    return kind === "cost" && how !== "same" ? { amount: 0, currency: target, was: value, wasCurrency: currency, how } : { amount: value, currency, was: null, wasCurrency: null, how };
  };
  const only = (how: How): Exchange => ({ how, of: (amount, kind = "payment") => plain(how, amount, kind) });
  if (currency === target) return only("same");
  if (!site.convert) return only("off");
  const here = found(day, currency), there = found(day, target);
  if (typeof here === "string" || typeof there === "string") return only(here === "none" || there === "none" ? "none" : "later");
  const [a, aPlaces] = digits(here.rate)!, [b, bPlaces] = digits(there.rate)!, rate = Number((Number(there.rate) / Number(here.rate)).toPrecision(6)), from = here.from < there.from ? here.from : there.from;
  return {
    how: "counted", rate, from, of(amount, kind = "payment") {
      const read = digits(amount), { places, below, to } = KEPT[kind];
      if (!read) return plain("none", amount, kind);
      // From what is kept of it, or it would be worth something else when it is worked out again from there.
      const was = rounded(read, places), out = to(target), value = Number(written(divided(was * b * TEN(out + aPlaces), a * TEN(places + bPlaces)), out));
      return Math.abs(value) < below ? { amount: value, currency: target, was: Number(written(was, places)), wasCurrency: currency, how: "counted", rate, from } : plain("none", amount, kind);
    },
  };
}

/** The exchange for a day. Inside of a transaction `db` has to be that one, or it would wait for a second connection while it keeps the first. */
export async function exchange(site: MoneySite, currency: string, day: Date | string, db?: Queryable): Promise<Exchange> {
  const on = dayOf(day);
  return exchangeBy(site, currency, on, currency === site.currency || !site.convert ? () => "none" : await ratesFor([on], [currency, site.currency], db));
}
/** What is stored for an amount: in the currency of the site, and beside it what it was. The same answer each time, and `how` says why when it stayed as it is. */
export const counted = async (site: MoneySite, amount: number, currency: string, day: Date | string, { kind, db }: { kind?: Kind; db?: Queryable } = {}): Promise<Counted> => (await exchange(site, currency, day, db)).of(amount, kind);

/** An amount on its way into a table. A refund names the payment that it gives back, and takes the rate of that day, so that both together are nothing. */
export interface Paid { amount: number | string | null; currency: string | null; at: Date | string; payment?: unknown }
/**
 * The day of the payment that each refund gives back. A payment that is not here leaves the refund with its own day. Each one is
 * looked up by itself: Postgres takes no numbers from an index on some of the rows, and would read the whole table for a list.
 */
async function daysOfPayments(db: Queryable, siteId: string, rows: readonly Paid[]): Promise<(row: Paid) => string> {
  const back = (row: Paid) => (Number(row.amount) < 0 && typeof row.payment === "string" ? row.payment : null), names = [...new Set(rows.flatMap(row => back(row) ?? []))];
  const days = new Map(names.length ? (await db.query(
    `select n.payment, case when starts_with(n.payment, 's:') then (select (e.ts at time zone 'UTC')::date::text from frondsight.events e where e.site_id = $1 and e.dedupe_key = n.payment and coalesce(e.was, e.revenue) > 0) else (select min((e.ts at time zone 'UTC')::date)::text from frondsight.events e where e.site_id = $1 and e.source not in ('browser', 'server', 'sync') and e.props ->> 'payment' = n.payment and coalesce(e.was, e.revenue) > 0) end as day
     from unnest($2::text[]) as n (payment)`, [siteId, names])).rows.map(row => [row.payment as string, row.day as string | null]) : []);
  return row => days.get(back(row) ?? "") ?? dayOf(row.at);
}
async function countedBy(db: Queryable, siteId: string, site: MoneySite, rows: readonly Paid[], kind: Kind): Promise<(Counted | null)[]> {
  const other = site.convert ? rows.filter(row => row.amount !== null && row.currency && row.currency !== site.currency) : [], dayFor = await daysOfPayments(db, siteId, other);
  const found = other.length ? await ratesFor(other.map(dayFor), [site.currency, ...other.map(row => row.currency!)], db) : () => "none" as const, exchanges = new Map<string, Exchange>();
  return rows.map(row => {
    if (row.amount === null || !row.currency) return null;
    const day = dayFor(row), key = `${day} ${row.currency}`;
    if (!exchanges.has(key)) exchanges.set(key, exchangeBy(site, row.currency, day, found));
    return exchanges.get(key)!.of(row.amount, kind);
  });
}
/** The same for many amounts at once, right before they are stored in this transaction. Nothing comes back for a row without an amount. */
export async function countedAll(db: Queryable, siteId: string, rows: readonly Paid[], kind: Kind = "payment"): Promise<(Counted | null)[]> {
  const site = rows.some(row => row.amount !== null && row.currency) && (await moneySite(db, siteId));
  return site ? countedBy(db, siteId, site, rows, kind) : rows.map(() => null);
}
/** The one exchange for all that a subscription was ever worth: the rate of the day on which it began. With a new rate for each change, an old customer would look like an upgrade. */
export async function exchangeOf(db: Queryable, siteId: string, currency: string, startedAt: Date | string): Promise<Exchange> {
  return exchange((await moneySite(db, siteId)) ?? { currency }, currency, startedAt, db);
}

/** The lock of whoever writes what was paid for ads (lib/spend.ts). */
const lockCosts = (db: Queryable, siteId: string) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`spend:${siteId}`]);
/**
 * Belongs to every change of the currency of a site and of the switch, in the same transaction and after it. Counting begins from
 * the start, also when it is at work right now. What was paid for ads knows no currency but that of the site, so the old one is
 * written down beside it, or everything would be in the new one.
 */
export async function moneyChanged(db: Queryable, siteId: string, before: string, after: string): Promise<void> {
  await db.query("insert into frondsight.chores (id, site_id, state) values ('money', $1, '{\"by\": \"-\"}') on conflict (id, coalesce(site_id, '')) do update set state = excluded.state, next_at = now(), failed = 0", [siteId]);
  if (before === after) return;
  await lockCosts(db, siteId);
  await db.query(
    `update frondsight.spend set amount = case when coalesce(was_currency, $2) = $3 then coalesce(was, amount) else 0 end, was = case when coalesce(was_currency, $2) = $3 then null else coalesce(was, amount) end,
       was_currency = nullif(coalesce(was_currency, $2), $3) where site_id = $1`, [siteId, before, after]);
}

const differs = (now: Counted, row: { amount: string; currency: string; was: string | null; wasCurrency: string | null }) =>
  now.amount !== Number(row.amount) || now.currency !== row.currency || now.was !== (row.was === null ? null : Number(row.was)) || now.wasCurrency !== row.wasCurrency;
type Settings = Required<MoneySite>;
const STEP = 1_000;

/** Payments, from the newest to the oldest. `ids` is for some of them. Gives back the last one that it looked at. */
async function countPayments(db: Queryable, siteId: string, site: Settings, { after, since, ids }: { after?: string[] | null; since?: string; ids?: readonly (number | string)[] }): Promise<{ seen: number; changed: number; after: string[] | null }> {
  const { rows } = await db.query(
    `select e.id::text, e.ts::text, e.revenue::text as amount, e.currency, e.was::text, e.was_currency as "wasCurrency", (e.ts at time zone 'UTC')::date::text as at, case when e.revenue < 0 then e.props ->> 'payment' end as payment
     from frondsight.events e where e.site_id = $1 and e.revenue is not null and e.currency is not null
       ${ids ? "and e.id = any($2::bigint[])" : `${after ? "and (e.ts, e.id) < ($3::timestamptz, $4::bigint)" : ""} ${since ? `and e.ts >= $${after ? 5 : 3}::date` : ""} order by e.ts desc, e.id desc limit $2`}`,
    [siteId, ids ?? STEP, ...(after ?? []), ...(since ? [since] : [])]);
  const other = rows.filter(row => row.wasCurrency !== null || row.currency !== site.currency), now = await countedBy(db, siteId, site, other.map(row => ({ amount: row.was ?? row.amount, currency: row.wasCurrency ?? row.currency, at: row.at, payment: row.payment })), "payment");
  const changed = other.flatMap((row, index) => (differs(now[index]!, row) ? [{ row, now: now[index]! }] : []));
  // Somebody may have written a row since it was read. Then it was counted by the settings of now, and this is not for it.
  if (changed.length) await db.query(
    `update frondsight.events e set revenue = t.amount, currency = t.currency, was = t.was, was_currency = t.was_currency
     from unnest($2::bigint[], $3::numeric[], $4::text[], $5::numeric[], $6::text[], $7::numeric[], $8::text[], $9::text[]) as t (id, amount, currency, was, was_currency, old, old_currency, old_was_currency)
     where e.id = t.id and e.site_id = $1 and e.revenue = t.old and e.currency = t.old_currency and e.was_currency is not distinct from t.old_was_currency`,
    [siteId, changed.map(({ row }) => row.id), changed.map(({ now }) => now.amount), changed.map(({ now }) => now.currency), changed.map(({ now }) => now.was), changed.map(({ now }) => now.wasCurrency), changed.map(({ row }) => row.amount), changed.map(({ row }) => row.currency), changed.map(({ row }) => row.wasCurrency)]);
  const last = rows.at(-1);
  return { seen: rows.length, changed: changed.length, after: rows.length === STEP ? [last.ts, last.id] : null };
}
/** Counts some payments again, for whoever has just corrected the day of one or brought the payment of a refund that was here before. */
export async function countSome(db: Queryable, siteId: string, ids: readonly (number | string)[]): Promise<number> {
  const site = ids.length ? await moneySite(db, siteId) : undefined;
  return site ? (await countPayments(db, siteId, site, { ids })).changed : 0;
}

/** Subscriptions with all that they were ever worth, and with the events that tell about it. Each of them is right or untouched. */
async function countSubs(db: Queryable, siteId: string, site: Settings, { after, since, ids, now }: { after?: string[] | null; since?: string; ids?: readonly string[]; now: Date }): Promise<{ seen: number; changed: number; after: string[] | null }> {
  const page = (await db.query(`select id, was_currency is not null or currency <> $2 as other from frondsight.subscriptions where site_id = $1 ${ids ? "and id = any($3)" : `and id > $3 ${since ? "and started_at >= $5::date" : ""} order by id limit $4`}`,
    [siteId, site.currency, ids ?? after?.[0] ?? "", ...(ids ? [] : [STEP]), ...(since && !ids ? [since] : [])])).rows;
  const wanted = page.filter(row => row.other).map(row => row.id as string), last = page.length === STEP ? [page.at(-1)!.id as string] : null;
  if (!wanted.length) return { seen: page.length, changed: 0, after: last };
  // Whoever stores one of them holds its row as well, so nobody changes its past in the meantime.
  const { rows } = await db.query(
    `select id, source, account_id as "accountId", customer_id as "customerId", plan, status, currency, monthly::text as amount, was_monthly::text as was, was_currency as "wasCurrency", (started_at at time zone 'UTC')::date::text as day,
       started_at as "startedAt", trial_ends_at as "trialEndsAt", canceled_at as "canceledAt", ends_at as "endsAt", ended_at as "endedAt", props from frondsight.subscriptions where site_id = $1 and id = any($2) order by id for update`, [siteId, wanted]);
  const facts = Map.groupBy((await db.query("select subscription_id as id, at, at::text as key, monthly::text as amount, was_monthly::text as was, was_currency as \"wasCurrency\", plan, how from frondsight.subscription_changes where site_id = $1 and subscription_id = any($2) order by at", [siteId, wanted])).rows, row => row.id as string);
  const found = await ratesFor(rows.map(row => row.day), [site.currency, ...rows.map(row => row.wasCurrency ?? row.currency)], db);
  const subs: { id: string; now: Counted }[] = [], changes: { id: string; key: string; now: Counted }[] = [], events: { key: string; name: string; monthly: number | null; before: number | null }[] = [];
  for (const row of rows) {
    const currency = row.wasCurrency ?? row.currency, by = exchangeBy(site, currency, row.day, found), worth = by.of(row.was ?? row.amount, "month"), own = facts.get(row.id) ?? [];
    // A row of its past has no currency of its own. What it was says so, and without that it is still in the one that the subscription came with.
    const told: Fact[] = own.map(fact => {
      const now = fact.amount === null ? null : by.of(fact.was ?? fact.amount, "month");
      if (now && differs(now, { ...fact, currency: fact.wasCurrency ? site.currency : currency })) changes.push({ id: row.id, key: fact.key, now });
      return { at: fact.at, monthly: now?.amount ?? null, plan: fact.plan, how: fact.how };
    });
    if (differs(worth, row)) subs.push({ id: row.id, now: worth });
    const sub: Subscription = { ...row, monthly: worth.amount, currency: worth.currency };
    for (const { key, name, props } of toldBy(sub, told, now)) if ("monthly" in props || "before" in props) events.push({ key, name, monthly: (props.monthly as number | undefined) ?? null, before: (props.before as number | undefined) ?? null });
  }
  if (subs.length) await db.query("update frondsight.subscriptions s set monthly = t.amount, currency = t.currency, was_monthly = t.was, was_currency = t.was_currency from unnest($2::text[], $3::numeric[], $4::text[], $5::numeric[], $6::text[]) as t (id, amount, currency, was, was_currency) where s.site_id = $1 and s.id = t.id",
    [siteId, subs.map(({ id }) => id), subs.map(({ now }) => now.amount), subs.map(({ now }) => now.currency), subs.map(({ now }) => now.was), subs.map(({ now }) => now.wasCurrency)]);
  if (changes.length) await db.query("update frondsight.subscription_changes c set monthly = t.amount, was_monthly = t.was, was_currency = t.was_currency from unnest($2::text[], $3::timestamptz[], $4::numeric[], $5::numeric[], $6::text[]) as t (id, at, amount, was, was_currency) where c.site_id = $1 and c.subscription_id = t.id and c.at = t.at",
    [siteId, changes.map(({ id }) => id), changes.map(({ key }) => key), changes.map(({ now }) => now.amount), changes.map(({ now }) => now.was), changes.map(({ now }) => now.wasCurrency)]);
  // What stands in them can be longer or shorter than before.
  if (events.length) tallyEvents(db, (await db.query(
    `update frondsight.events e set props = (e.props - '{monthly,before}'::text[]) || t.props from (select key, name, jsonb_strip_nulls(jsonb_build_object('monthly', monthly, 'before', before)) as props from unnest($2::text[], $3::text[], $4::numeric[], $5::numeric[]) as u (key, name, monthly, before)) t
     where e.site_id = $1 and e.dedupe_key = t.key and e.name = t.name and e.props is distinct from (e.props - '{monthly,before}'::text[]) || t.props ${toCount("e", true)}`,
    [siteId, events.map(({ key }) => key), events.map(({ name }) => name), events.map(({ monthly }) => monthly), events.map(({ before }) => before)])).rows);
  return { seen: page.length, changed: new Set([...subs, ...changes].map(({ id }) => id)).size, after: last };
}
/** Counts some subscriptions again, for whoever has written down something about their past in the currency that they came with. */
export async function countSubscriptions(db: Queryable, siteId: string, ids: readonly string[], now = new Date()): Promise<number> {
  const site = ids.length ? await moneySite(db, siteId) : undefined;
  return site ? (await countSubs(db, siteId, site, { ids, now })).changed : 0;
}

/** What was paid for ads, by the rate of the first day. One that knows no other currency is in that of the site. */
async function countCosts(db: Queryable, siteId: string, site: Settings, { after, since }: { after?: string[] | null; since?: string }): Promise<{ seen: number; changed: number; after: string[] | null }> {
  await lockCosts(db, siteId);
  const { rows } = await db.query(
    `select s.id::text, s.amount::text, $2::text as currency, s.was::text, s.was_currency as "wasCurrency", s.first_day::text as at from frondsight.spend s where s.site_id = $1 and s.was_currency is not null ${after ? "and s.id > $4::uuid" : ""} ${since ? `and s.first_day >= $${after ? 5 : 4}::date` : ""} order by s.id limit $3`,
    [siteId, site.currency, STEP, ...(after ?? []), ...(since ? [since] : [])]);
  const now = await countedBy(db, siteId, site, rows.map(row => ({ amount: row.was, currency: row.wasCurrency, at: row.at })), "cost"), changed = rows.flatMap((row, index) => (differs(now[index]!, row) ? [{ id: row.id as string, now: now[index]! }] : []));
  if (changed.length) await db.query("update frondsight.spend s set amount = t.amount, was = t.was, was_currency = t.was_currency from unnest($2::uuid[], $3::numeric[], $4::numeric[], $5::text[]) as t (id, amount, was, was_currency) where s.site_id = $1 and s.id = t.id",
    [siteId, changed.map(({ id }) => id), changed.map(({ now }) => now.amount), changed.map(({ now }) => now.was), changed.map(({ now }) => now.wasCurrency)]);
  return { seen: rows.length, changed: changed.length, after: rows.length === STEP ? [rows.at(-1)!.id as string] : null };
}

const PARTS = ["costs", "subscriptions", "payments"] as const;
/**
 * How far counting again has come, as it stands in the table of the chores under the id `money`. `by` names the settings and the
 * rates that everything is counted by, and `last` the newest day with a rate. As long as there is a `part`, there is more to do.
 */
export interface Counting {
  by?: string; last?: string | null; /** When these settings were first seen, and when this turn began. */ seen?: string; began?: string;
  part?: (typeof PARTS)[number]; after?: string[] | null; /** Only what is from this day or later. */ since?: string; /** It goes through everything once more. */ twice?: boolean;
  /** Payments that it has looked at, and all that there are. */ done?: number; all?: number;
}
/** Settings and rates in one text. When it changes, everything is counted again. */
const BY = "s.currency || case when s.convert then ' ' || coalesce((select day::text from frondsight.rates order by day limit 1), '') else '' end";
/**
 * The sites where amounts are not yet what the settings say, for the `sites` of the chore `money`: after a change of the currency
 * or of the switch, while it is at it, and once a day where rates have come for payments that waited.
 */
export const TO_COUNT = `select s.id from frondsight.sites s left join frondsight.chores c on c.site_id = s.id and c.id = 'money' where s.closed_at is null and (not s.convert or exists (select 1 from frondsight.rates)) and case
  when c.state ->> 'part' is not null then true
  when c.state ->> 'by' is null then s.convert
  when c.state ->> 'by' <> ${BY} then true
  else s.convert and (select day::text from frondsight.rates order by day desc limit 1) > coalesce(c.state ->> 'last', '') end`;

/** For so long somebody can still store by settings that they read before the change. Whoever began to count sooner goes through everything once more. */
const SETTLES = 60_000;
/** Days before the last one with a rate that are looked at again each day. A payment that came just as the rates did may have missed them. */
const OVERLAP = 4;

/** What comes next, and how many rows it had to write. */
async function advance(db: Queryable, siteId: string, at: Counting, now: Date): Promise<{ at: Counting; wrote: number }> {
  const site = await moneySite(db, siteId), here = site?.convert ? await ratesHere(db) : null, settles = (seen?: string) => now.getTime() < Date.parse(seen!) + SETTLES;
  // Nothing can be counted before the bank has been asked for the first time. The site is looked up again once it has.
  if (!site || (site.convert && !here)) return { at: { by: at.by, last: at.last, seen: at.seen }, wrote: 0 };
  const by = `${site.currency}${here ? ` ${here.first}` : ""}`, last = here?.last ?? null;
  if (at.by !== by) at = { by, last, seen: now.toISOString(), part: PARTS[0] };
  else if (!at.part) {
    if (!last || last <= (at.last ?? "")) return { at, wrote: 0 };
    at = { by, last, seen: at.seen, part: PARTS[0], since: plusDays(at.last ?? FIRST, -OVERLAP) };
  } else if (at.twice && !at.began && settles(at.seen)) return { at, wrote: 0 };
  if (!at.began) at = { ...at, began: now.toISOString(), done: 0, all: at.since || at.twice ? 0 : (await db.query("select count(*) as n from frondsight.events where site_id = $1 and revenue is not null", [siteId])).rows[0].n };
  const { part, after, since } = at, turn = part === "costs" ? await countCosts(db, siteId, site, { after, since }) : part === "subscriptions" ? await countSubs(db, siteId, site, { after, since, now }) : await countPayments(db, siteId, site, { after, since });
  const next = PARTS[PARTS.indexOf(part!) + 1], done = at.done! + (part === "payments" ? turn.seen : 0);
  if (turn.after || next) return { at: { ...at, after: turn.after, done, part: turn.after ? part : next }, wrote: turn.changed };
  return { at: { by, last: at.last, seen: at.seen, ...(!at.since && Date.parse(at.began!) < Date.parse(at.seen!) + SETTLES ? { part: PARTS[0], twice: true } : {}) }, wrote: turn.changed };
}

/**
 * Counts everything of a site again that is not what its settings say: costs, subscriptions, and payments with the newest first,
 * a thousand rows at a time. Where it is stands in the table, written together with the rows of each step. So several can work at it,
 * a change of the currency is noticed in the middle, and nobody has to hand over a state.
 *
 * After `forMs` it stops, and `again` says in how many minutes to go on, just as the `run` of a chore does. The page where the
 * currency was changed calls it as well, so that a small site is right at once.
 */
export async function countAgain(siteId: string, { now = new Date(), signal, forMs = 12_000 }: { now?: Date; signal?: AbortSignal; forMs?: number } = {}): Promise<{ again?: number }> {
  const until = performance.now() + forMs, site = { id: siteId, workspace_id: hosted() ? (await one<{ id: string }>("select workspace_id as id from frondsight.sites where id = $1", [siteId]))?.id ?? "" : "" };
  let wrote = 0;
  try {
    for (;;) {
      const turn = await alone(siteId, () => storing(site, async db => {
        await db.query("insert into frondsight.chores (id, site_id) select 'money', id from frondsight.sites where id = $1 on conflict (id, coalesce(site_id, '')) do nothing", [siteId]);
        const [row] = (await db.query("select state from frondsight.chores where id = 'money' and site_id = $1 for update", [siteId])).rows, turn = await advance(db, siteId, row?.state ?? {}, now);
        await db.query("update frondsight.chores set state = $2 where id = 'money' and site_id = $1 and state is distinct from $2", [siteId, turn.at]);
        return turn;
      }));
      wrote += turn.wrote;
      if (!turn.at.part) return {};
      if (turn.at.twice && !turn.at.began) return { again: 1 };
      if (performance.now() > until || signal?.aborted) return { again: 0 };
    }
  } finally { if (wrote) forgetKept(siteId); }
}

/** How many amounts a change of the currency or of the switch counts again, for the dialog that asks first. */
export const amountsOf = async (siteId: string): Promise<{ payments: number; subscriptions: number; costs: number }> => (await ask<{ payments: number; subscriptions: number; costs: number }>(siteId,
  "select (select count(*) from frondsight.events where site_id = $1 and revenue is not null) as payments, (select count(*) from frondsight.subscriptions where site_id = $1) as subscriptions, (select count(*) from frondsight.spend where site_id = $1) as costs", [siteId]))[0];

/** Whether a site `s` has amounts in another currency than its own, converted or not. */
export const FOREIGN = `(exists (select 1 from frondsight.events e where e.site_id = s.id and e.revenue is not null and (e.currency <> s.currency or e.was_currency is not null))
  or exists (select 1 from frondsight.subscriptions u where u.site_id = s.id and (u.currency <> s.currency or u.was_currency is not null)) or exists (select 1 from frondsight.spend c where c.site_id = s.id and c.was_currency is not null))`;

/** What was paid in a period and is in no sum. `why` is the same for all of it: the switch is off, the rate is still to come, or the bank has none. */
export interface Missing { amounts: { currency: string; payments: number; amount: number }[]; why: "off" | "later" | "none" }
/** Null when every payment of the period is counted. Accounts that are left out of reports are not missed. */
export async function missingIn(site: Pick<Site, "id" | "currency" | "convert">, period: { from: Date; to: Date }): Promise<Missing | null> {
  const amounts = await ask<Missing["amounts"][number]>(site.id, `select e.currency, count(*) as payments, sum(e.revenue)::float8 as amount from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
    where e.site_id = $1 and e.revenue is not null and e.currency <> $2 and e.ts >= $3 and e.ts < $4 and not coalesce(a.excluded, false) group by 1 order by 2 desc, 1`, [site.id, site.currency, period.from, period.to]);
  if (!amounts.length) return null;
  if (!site.convert) return { amounts, why: "off" };
  // The bank that was not asked yet may have one. Every rate is one against the euro.
  const told = await one<{ any: boolean; all: boolean }>("select exists (select 1 from frondsight.rates) as any, not exists (select 1 from unnest($1::text[]) c where c <> 'EUR' and not exists (select 1 from frondsight.rates r where r.currency = c)) as all", [[site.currency, ...amounts.map(({ currency }) => currency)]]);
  return { amounts, why: !told!.any || told!.all ? "later" : "none" };
}

/** For the page: whether amounts are being counted again, and how far that is. `waits` is for the bank, which has not been asked yet. Null when everything is what the settings say. */
export async function countingOf(siteId: string): Promise<{ waits: true } | { waits: false; done: number; all: number } | null> {
  const row = await one<{ state: Counting | null; by: string; convert: boolean; rates: boolean; left: boolean; foreign: boolean }>(`select c.state, ${BY} as by, s.convert, exists (select 1 from frondsight.rates) as rates, exists (${TO_COUNT} and s.id = $1) as left, s.convert and (c.state ->> 'by' is null or not exists (select 1 from frondsight.rates)) and ${FOREIGN} as foreign
    from frondsight.sites s left join frondsight.chores c on c.site_id = s.id and c.id = 'money' where s.id = $1`, [siteId]);
  if (row?.convert && !row.rates) return row.foreign ? { waits: true } : null;
  // A new site waits for its first turn as well, and has nothing yet that could be counted anew.
  if (!row?.left || (!row.state?.by && !row.foreign) || row.state?.since || row.state?.twice || (row.state?.by === row.by && !row.state.part)) return null;
  return { waits: false, done: row.state?.by === row.by ? row.state.done ?? 0 : 0, all: row.state?.by === row.by ? row.state.all ?? 0 : 0 };
}

/** The payments of a site by what they were made in: how many, how much, how much of that is counted in the currency of the site, and how many stand apart. */
export interface Share { currency: string; payments: number; amount: number; counted: number; apart: number }
/** For a period, or of the newest ten thousand payments. The most payments come first. */
export const currenciesOf = (site: Pick<Site, "id" | "currency">, period?: { from: Date; to: Date }): Promise<Share[]> => ask<Share>(site.id,
  `select coalesce(was_currency, currency) as currency, count(*) as payments, sum(coalesce(was, revenue))::float8 as amount, coalesce(sum(revenue) filter (where currency = $2), 0)::float8 as counted, count(*) filter (where currency <> $2) as apart
   from (select currency, was_currency, was, revenue from frondsight.events where site_id = $1 and revenue is not null and currency is not null ${period ? "and ts >= $3 and ts < $4" : "order by ts desc limit 10000"}) p group by 1 order by 2 desc, 1`, [site.id, site.currency, ...(period ? [period.from, period.to] : [])]);
/** The currency of nine in ten payments, when it is not the one of the site. Whoever connects a provider is asked about it first: "You sell in US dollars. Show this site in dollars?" */
export function sellsIn(shares: readonly Share[], currency: string): string | null {
  const all = shares.reduce((sum, share) => sum + share.payments, 0), most = shares.find(share => share.currency !== currency && share.payments * 10 >= all * 9);
  return most?.currency ?? null;
}
