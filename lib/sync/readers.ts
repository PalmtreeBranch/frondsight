/** What one row becomes, for each kind of line: which columns to ask for, and how to clean and understand what comes back. */
import { quoteIdent as q } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { dedupeId, readTime } from "../ingest/event.ts";
import type { Subscription } from "../ingest/subscriptions.ts";
import { cleanId, cleanName, looksPersonal, scrubPath, type Props } from "../ingest/privacy.ts";
import { visitKey } from "../ingest/visit.ts";
import { monthsIn } from "../stripe/amounts.ts";
import { priceColumn, type AccountStream, type Attributed, type EventStream, type LeadStream, type Line, type SubscriptionStream } from "./mapping.ts";
import { accountOf, columnOf, condition, FUTURE, iso, propsOf, short, shortAddress } from "./rows.ts";
import { intervalIn, neverPaid, ONCE, stateOf, statusIn } from "./worth.ts";

type Row = Record<string, any>;
type Types = Map<string, string>;
type Warnings = Set<string>;
export type From = Record<string, string | undefined>;

/** The newest row of a line as it would be stored, to look at before anything is copied. */
export interface Example { id: string; at: Date | null; name?: string; account?: string | null; user?: string | null; props: Props; revenue?: number | null; currency?: string | null; excluded?: boolean; from?: string; plan?: string | null; status?: string | null }
export interface RowReader<T> { select: string[]; params: unknown[]; read(row: Row, now: Date): T | null; example(row: Row, now: Date): Example | null }

const asked = (attribution: Attributed | undefined) => Object.entries(attribution ?? {}) as [string, string][];
const origin = (given: [string, string][], row: Row): From | null => (given.length ? Object.fromEntries(given.map(([key], i) => [key, row[`t${i}`] ?? undefined])) : null);
const told = (from: From | null) => (from ? { from: [from.channel, from.utm_source, from.utm_medium, from.utm_campaign].filter(part => part && !looksPersonal(part)).join(", ") } : {});

/** The ids of the account and the person in a row, and nothing in the place of what could be an address or a number. */
function whose(site: Site, name: string, row: Row, warnings: Warnings) {
  const account = cleanId(row.a, site.privacy_guard), user = cleanId(row.u, site.privacy_guard), rejected = account.rejected || user.rejected;
  if (rejected) warnings.add(`${name}: some ids look like personal data and were skipped.`);
  return { account: account.id, user: user.id, rejected };
}

function happened(name: string, value: string | null, now: Date, warnings: Warnings): Date | null {
  if (!value) return null;
  const at = readTime(value, now);
  if (typeof at !== "string") return at;
  warnings.add(`${name}: ${at.includes("future") ? FUTURE : `rows whose time ${at.split(".")[0]} were left out.`}`);
  return null;
}

/* Accounts */

export interface Known { id: string; props: Props; createdAt: Date | null; excluded: boolean | null; source: From | null; customer: string | null }

export function accountReader(site: Site, stream: AccountStream, types: Types, warnings: Warnings): RowReader<Known> {
  const props = propsOf(site, stream, types, warnings), given = asked(stream.attribution), params: unknown[] = [];
  const exclude = stream.exclude_when?.length ? `(${stream.exclude_when.map(item => condition(item, params)).join(" and ")})` : null;
  const select = [`${short(q(stream.account))} as a`, ...(stream.created_at ? [`${iso(q(stream.created_at))} as c`] : []), ...(stream.stripe_customer ? [`${short(q(stream.stripe_customer))} as sc`] : []), ...props.select,
    ...given.map(([, column], i) => `${shortAddress(q(column))} as t${i}`), ...(exclude ? [`coalesce(${exclude}, false)::text as x`] : [])];
  const read = (row: Row, now: Date): Known | null => {
    const { id, rejected } = cleanId(row.a, site.privacy_guard);
    if (rejected) warnings.add(`${stream.name}: some account ids look like personal data and were skipped.`);
    if (!id) return null;
    const created = row.c ? readTime(row.c, now) : null;
    if (typeof created === "string") warnings.add(`${stream.name}: a creation date that ${created.split(".")[0]} was left out.`);
    return { id, props: props.read(row), createdAt: created instanceof Date ? created : null, excluded: exclude ? row.x === "true" : null, source: origin(given, row), customer: customerIn(row.sc) };
  };
  return { select, params, read, example(row, now) { const known = read(row, now); return known && { id: known.id, at: known.createdAt, props: known.props, ...(known.excluded ? { excluded: true } : {}), ...told(known.source) }; } };
}

/* Events */

export interface Copied { ts: string; at: Date; name: string; account: string | null; user: string | null; props: Props; revenue: number | null; currency: string | null }

export function eventReader(site: Site, stream: EventStream, types: Types, warnings: Warnings): RowReader<Copied> {
  const props = propsOf(site, stream, types, warnings), dynamic = typeof stream.event === "object" ? stream.event : null, revenue = stream.revenue;
  const currencyColumn = typeof revenue?.currency === "object" ? revenue.currency.column : null;
  const select = [`${iso(q(stream.time))} as ts`, ...(stream.account ? [`${short(accountOf(stream))} as a`] : []), ...(stream.user ? [`${short(q(stream.user))} as u`] : []), ...(dynamic ? [`${short(q(dynamic.column))} as e`] : []),
    ...props.select, ...(revenue ? [`${short(q(revenue.amount))} as r`] : []), ...(currencyColumn ? [`${short(q(currencyColumn))} as cur`] : [])];

  const read = (row: Row, now: Date): Copied | null => {
    const at = happened(stream.name, row.ts, now, warnings);
    if (!at) return null;
    const { account, user, rejected } = whose(site, stream.name, row, warnings), name = cleanName(dynamic ? `${dynamic.prefix ?? ""}${row.e ?? ""}` : stream.event);
    if (!name || name.startsWith("$")) { warnings.add(`${stream.name}: rows without a usable event name are left out.`); return null; }
    if (!account && !user) {
      if (!rejected) warnings.add(`${stream.name}: rows that lead to no ${stream.account && stream.user ? "account and no user" : stream.account ? "account" : "user"} are left out.`);
      return null;
    }
    let amount: number | null = null, currency: string | null = null;
    if (revenue && row.r !== null && row.r !== undefined) {
      amount = Number(row.r) / (revenue.divide_by ?? 1);
      currency = String(currencyColumn ? row.cur ?? site.currency : revenue.currency).trim().toUpperCase();
      if (!Number.isFinite(amount) || Math.abs(amount) >= 1e12) { warnings.add(`${stream.name}: an amount that is not a usable number was left out.`); amount = currency = null; }
      else if (!/^[A-Z]{3}$/.test(currency)) { warnings.add(`${stream.name}: an amount was left out because its currency is not a three letter code.`); amount = currency = null; }
    }
    return { ts: row.ts, at, name, account, user, props: props.read(row), revenue: amount, currency };
  };
  return { select, params: [], read, example(row, now) { const event = read(row, now); return event && { id: String(row.__id), at: event.at, name: event.name, account: event.account, user: event.user, props: event.props, revenue: event.revenue, currency: event.currency }; } };
}

/* Subscriptions */

const customerIn = (value: unknown) => (typeof value === "string" && /^cus_[A-Za-z0-9]{1,100}$/.test(value.trim()) ? value.trim() : null);
/** The subscription in Stripe that a row is about: a column says so, or the row goes by its id. */
export const stripeIn = (stream: SubscriptionStream, row: Row): string | null => [row.si, row.__id].find(value => typeof value === "string" && /^sub_[A-Za-z0-9]{1,100}$/.test(value.trim()))?.trim() ?? null;
const stripeSelect = (stream: SubscriptionStream) => (stream.stripe_subscription ? [`${short(q(stream.stripe_subscription))} as si`] : []);

export interface SubscriptionRow {
  /** The row itself, its subscription in Stripe, and who pays for it there. */
  id: string; stripe: string | null; customer: string | null; account: string | null;
  /** Nothing when there is none, such as after a checkout that nobody finished. An ended one without a date ended at some time nobody knows. */
  sub: Pick<Subscription, "plan" | "status" | "currency" | "monthly" | "startedAt" | "trialEndsAt" | "canceledAt" | "endsAt" | "endedAt" | "byDates" | "props"> | null;
  /** Nobody ever paid for it, and only the last change of the row says when it ended. */
  unpaid: boolean; guessed: boolean;
  /** When the row was last changed, if a column says so. */
  touched: Date | null;
}

const DATES = [["started", "started"], ["paid", "paid_from"], ["trial", "trial_ends"], ["canceled", "canceled"], ["ends", "ends"], ["ended", "ended"]] as const;
/** "9999-12-31" is how some say never, and the year 1 or 1970 that nothing was filled in. */
function dateIn(value: string | null | undefined): Date | null {
  const at = value ? new Date(value) : null, year = at?.getUTCFullYear() ?? NaN;
  return year >= 1990 && year < 2100 ? at : null;
}
/** A word from your own database, short enough to show and never a name or an address. */
const shown = (word: string) => cleanName(word) ?? "something that looks personal";
/** What is said about a word that nobody can place. The check and the read say it the same way. */
export const UNKNOWN = {
  status: (word: string) => `nobody can tell what the status "${shown(word)}" means, so those rows are left out. Say it under status.`,
  interval: (word: string) => `nobody can tell how long "${shown(word)}" is, so those rows are left out. Say it under interval.`,
  plan: (word: string) => `nobody said what the plan "${shown(word)}" costs, so it counts as 0. Say it under prices.`,
};

export function subscriptionReader(site: Site, stream: SubscriptionStream, types: Types, warnings: Warnings): RowReader<SubscriptionRow> {
  const props = propsOf(site, stream, types, warnings), note = (text: string) => { warnings.add(`${stream.name}: ${text}`); }, { status, interval, prices } = stream;
  const currencyColumn = typeof stream.currency === "object" ? stream.currency.column : null, asked = typeof interval === "object" ? interval : null, price = priceColumn(stream), column = (name: string) => short(columnOf(stream, name));
  const select = [`${short(accountOf(stream))} as a`, ...DATES.flatMap(([key, name]) => (stream[name] ? [`${iso(q(stream[name]))} as d_${key}`] : [])), ...(status ? [`${short(q(status.column))} as st`] : []), ...(stream.plan ? [`${column(stream.plan)} as pl`] : []),
    ...(price ? [`${column(price)} as r`] : []), ...(stream.quantity ? [`${short(q(stream.quantity))} as n`] : []), ...(currencyColumn ? [`${column(currencyColumn)} as cur`] : []), ...(asked ? [`${column(asked.column)} as iv`] : []),
    ...stripeSelect(stream), ...(stream.stripe_customer ? [`${short(q(stream.stripe_customer))} as sc`] : []), ...props.select];

  /** What it is worth a month, and how long one period is. Nothing when nobody can tell, and "none" when it is not paid again and again. */
  function worth(row: Row, plan: string | null): { monthly: number; interval?: string; quantity: number } | "none" | null {
    const word = asked ? String(row.iv ?? "").trim() : interval as string | undefined, every = !word ? "month" : asked ? intervalIn(word, asked.means) : word;
    // Prices that somebody wrote down are for a month, whatever the period.
    if (asked && !word && !prices) note("rows without an interval are counted as if they were paid every month.");
    if (!every && !prices) { note(UNKNOWN.interval(word!)); return null; }
    if (every === ONCE) return "none";
    const quantity = row.n === null || row.n === undefined ? 1 : Number(row.n);
    if (!Number.isFinite(quantity) || quantity < 0) { note("rows with a number of seats that is not a usable number are left out."); return null; }
    if (prices) {
      const price = Object.hasOwn(prices, row.pl ?? "") ? prices[row.pl] : undefined;
      if (price === undefined) note(row.pl ? UNKNOWN.plan(row.pl) : "rows without a plan count as 0.");
      return { monthly: (price ?? 0) * quantity, interval: every, quantity };
    }
    const amount = Number((price ? row.r : stream.amount) ?? 0) / (stream.divide_by ?? 1) * quantity / monthsIn(every!);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e11) { note(`rows with an amount that is not a usable number are left out${plan ? ", such as in the plan " + plan : ""}.`); return null; }
    return { monthly: Math.round(amount * 10_000) / 10_000, interval: every, quantity };
  }

  const read = (row: Row, now: Date): SubscriptionRow | null => {
    const { account, rejected } = whose(site, stream.name, row, warnings), plan = row.pl ? cleanName(row.pl) : null;
    if (!account && !rejected) note("some rows lead to no account. They count, but nobody can see whose they are.");
    const base = { id: dedupeId(String(row.__id)), stripe: stripeIn(stream, row), customer: customerIn(row.sc), account, unpaid: false, guessed: false, touched: row.__cursor ? dateIn(row.__cursor) : null }, none: SubscriptionRow = { ...base, sub: null };
    const word = String(row.st ?? "").trim(), means = word ? statusIn(word, status!.means) : null;
    if (means === undefined) { note(UNKNOWN.status(word)); return null; }
    if (means === "skip") return none;
    const dates = Object.fromEntries(DATES.map(([key]) => [key, dateIn(row[`d_${key}`])])) as Record<(typeof DATES)[number][0], Date | null>;
    if (!dates.started) { note(`rows without a date in ${stream.started} are left out.`); return null; }
    const value = worth(row, plan);
    if (!value) return null;
    const currency = String(currencyColumn ? row.cur ?? site.currency : stream.currency ?? site.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) { note("rows with a currency that is not a three letter code are left out."); return null; }
    const unpaid = (!!stream.paid_from && !dates.paid) || (!!word && neverPaid(word)), state = value === "none" ? null : stateOf(means, { ...dates, started: dates.started }, { unpaid, touched: base.touched }, now);
    if (!state || value === "none") return none;
    const kept = props.read(row);
    return {
      ...base, unpaid, guessed: state.guessed,
      sub: { plan, status: state.status, currency, monthly: value.monthly, startedAt: dates.started, trialEndsAt: state.trialEndsAt, canceledAt: dates.canceled && dates.canceled <= now ? dates.canceled : null, endsAt: state.endsAt, endedAt: state.endedAt, byDates: state.byDates,
        props: { ...kept, ...(interval && value.interval ? { interval: value.interval } : {}), ...(value.quantity !== 1 && stream.quantity ? { quantity: value.quantity } : {}) } },
    };
  };
  return { select, params: [], read, example(row, now) {
    const found = read(row, now), sub = found?.sub;
    return sub ? { id: String(row.__id), at: sub.startedAt, account: found.account, plan: sub.plan, status: sub.status, revenue: sub.monthly, currency: sub.currency, props: sub.props ?? {} } : null;
  } };
}

/* Leads */

export interface LeadRow { id: string; at: Date; kind: string; status: string | null; account: string | null; user: string | null; visit: string | null; path: string | null; source: From | null; props: Props }

export function leadReader(site: Site, stream: LeadStream, types: Types, warnings: Warnings): RowReader<LeadRow> {
  const props = propsOf(site, stream, types, warnings), given = asked(stream.attribution), dynamic = typeof stream.kind === "object" ? stream.kind : null;
  const select = [`${iso(q(stream.time))} as ts`, ...(stream.account ? [`${short(accountOf(stream))} as a`] : []), ...(stream.user ? [`${short(q(stream.user))} as u`] : []), ...(dynamic ? [`${short(q(dynamic.column))} as k`] : []), ...(stream.status ? [`${short(q(stream.status))} as st`] : []),
    ...(stream.visit ? [`${short(q(stream.visit))} as v`] : []), ...(stream.path ? [`${shortAddress(q(stream.path))} as pa`] : []), ...given.map(([, column], i) => `${shortAddress(q(column))} as t${i}`), ...props.select];
  const read = (row: Row, now: Date): LeadRow | null => {
    const at = happened(stream.name, row.ts, now, warnings);
    if (!at) return null;
    const { account, user } = whose(site, stream.name, row, warnings), kind = cleanName(dynamic ? `${dynamic.prefix ?? ""}${row.k ?? ""}` : stream.kind);
    if (!kind) { warnings.add(`${stream.name}: rows that do not say what kind of lead they are are left out.`); return null; }
    return { id: dedupeId(String(row.__id)), at, kind, status: row.st ? cleanName(row.st) : null, account, user, visit: visitKey(row.v), path: row.pa ? scrubPath(row.pa) : null, source: origin(given, row), props: props.read(row) };
  };
  return { select, params: [], read, example(row, now) { const lead = read(row, now); return lead && { id: String(row.__id), at: lead.at, name: lead.kind, account: lead.account, user: lead.user, status: lead.status, props: lead.props, ...told(lead.source) }; } };
}

export function readerOf(site: Site, line: Line, types: Types, warnings: Warnings): RowReader<unknown> {
  switch (line.kind) {
    case "accounts": return accountReader(site, line.stream, types, warnings);
    case "events": return eventReader(site, line.stream, types, warnings);
    case "subscriptions": return subscriptionReader(site, line.stream, types, warnings);
    case "leads": return leadReader(site, line.stream, types, warnings);
  }
}
