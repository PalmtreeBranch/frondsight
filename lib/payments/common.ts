/**
 * What reading is the same for all of them: ids, amounts and times the way providers write them, and which part of it may
 * be looked at. A provider sends whatever its shop and its buyers typed. So nothing here trusts a type, and what does not
 * have the right shape is as good as missing.
 */
import { cleanId, cleanText, looksPersonal, namesPerson } from "../ingest/privacy.ts";
import { visitKey } from "../ingest/visit.ts";
import type { Brand, Other, Whose } from "./types.ts";

export const listOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);
/** An object to look into, for a value that can be anything. */
export const thing = (value: unknown): any => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

/** What stands before the ids of a provider, so that two of them never mean the same thing by accident. */
const MARKS = {
  polar: { customer: "polar:", payment: "po:" }, paddle: { customer: "paddle:", payment: "pa:" }, dodo: { customer: "dodo:", payment: "dodo:" }, creem: { customer: "creem:", payment: "creem:" },
  // The plugin for WordPress sends the same orders over the usual address, where every id gets "s:". So both write one line.
  woocommerce: { customer: "wc_", payment: "s:wc:" }, shopify: { customer: "shopify_", payment: "sh:" },
} as const satisfies Record<Other, { customer: string; payment: string }>;
/** Who a customer is here, as long as nobody knows their account: in the props of a payment, in `stripe_customers` and as an account of their own. */
export const customerOf = (provider: Other, id: string) => `${MARKS[provider].customer}${id}`;
/** And back: which provider knows this customer, and by what id. */
export function whoIs(customer: string): { provider: Other; id: string } | null {
  for (const [provider, { customer: mark }] of Object.entries(MARKS)) if (customer.startsWith(mark) && customer.length > mark.length) return { provider: provider as Other, id: customer.slice(mark.length) };
  return null;
}
/** The key of a payment, a refund or a subscription, under which it is stored once. */
export const keyOf = (provider: Other, id: string) => `${MARKS[provider].payment}${id}`;
/** And back: the number that a payment has over there. */
export const numberOf = (provider: Other, key: string) => key.slice(MARKS[provider].payment.length);

/** An id as a provider makes them: a uuid, `txn_01h…`, or a number. */
export function idOf(value: unknown): string | null {
  const id = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : value;
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id) ? id : null;
}
export const currencyOf = (value: unknown): string | null => (typeof value === "string" && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : null);
/** The name of a product, as the shop wrote it. */
export const textOf = (value: unknown): string | null => (typeof value === "string" ? cleanText(value.trim(), 200).trim() || null : null);
export const productOf = (id: unknown, name: unknown): Brand[] => { const known = idOf(id); return known ? [{ id: known, name: textOf(name) }] : []; };

/** Far more than anybody pays at once, and less than a column can hold. */
const MOST = 1e12;
/** A whole number of the smallest unit. Paddle writes them as text. */
export function minorOf(value: unknown): number | null {
  const amount = typeof value === "string" && /^-?\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof amount === "number" && Number.isSafeInteger(amount) && Math.abs(amount) < MOST ? amount : null;
}
/** An amount in whole units, such as "118.99". Shops write those, always as text. */
export function wholeOf(value: unknown): number | null {
  const amount = typeof value === "string" && /^-?\d{1,12}(\.\d{1,10})?$/.test(value.trim()) ? Number(value) : value;
  return typeof amount === "number" && Number.isFinite(amount) && Math.abs(amount) < MOST ? amount : null;
}
/** Three decimals are what a column holds, and what the finest currency has. */
export const round = (amount: number, digits = 3) => { const by = 10 ** digits; return Math.round((amount + Number.EPSILON) * by) / by; };

const FIRST = Date.UTC(2000, 0, 1), LAST = Date.UTC(2100, 0, 1);
/** A time as ISO text, or a number in seconds or milliseconds. Text that names no zone means UTC, as WooCommerce writes it. */
export function timeOf(value: unknown): Date | null {
  let at = NaN;
  if (typeof value === "number") at = value < 1e11 ? value * 1000 : value;
  else if (typeof value === "string" && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value) && value.length <= 40) at = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return at >= FIRST && at < LAST ? new Date(at) : null;
}

/** Only a long id is not by chance that of two. Many shops count their users and their accounts, and the user with number 12 is not the account with number 12. */
export const isUnique = (id: string) => id.length >= 8;

const ACCOUNT = ["account_id", "accountId", "org_id", "orgId", "organization_id", "organizationId"], USER = ["user_id", "userId"];
/** Ours, and the one that a checkout of Stripe or Polar has room for in its address. */
const VISIT = ["frondsight_visit", "reference_id"], DATAFAST = "datafast_visitor_id";
/** An id of the shop's own, under a name that says so. `guard` is the setting of a site that keeps out what looks like a person. */
const own = (value: unknown, guard = true): string | null => (visitKey(value) ? null : cleanId(value, guard).id);
const first = (all: any[], names: string[], read: (value: unknown) => string | null) => { for (const data of all) for (const name of names) { const found = read(data[name]); if (found) return found; } return null; };

/** Our key of the visit, and the visitor of DataFast, out of what the shop wrote to a checkout. */
export function visitFrom(...metadata: unknown[]): { visit: string | null; datafast: string | null } {
  const all = metadata.map(thing);
  return { visit: first(all, [...VISIT, ...ACCOUNT], visitKey), datafast: first(all, [DATAFAST], value => (typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null)) };
}

/**
 * Whose something is, out of what the shop wrote to it. `external` is an id that the provider keeps for the shop beside its
 * customer. A name, a mail address and a text are never looked at: only names under which an account or a user stands are
 * read, and from everything else no more than what can be an id.
 */
export function whoseOf(customer: unknown, metadata: unknown[], external?: unknown, guard = true): Whose {
  const all = metadata.map(thing), hints = new Set<string>(), named = new Set([...ACCOUNT, ...USER, ...VISIT, DATAFAST]);
  // Whatever else stands there can be a number of anything, so a short one is left alone. A text with a space is no id.
  const hint = (value: unknown) => { const id = typeof value === "string" && isUnique(value) && !/[\s@]/.test(value) ? own(value) : null; if (id && !looksPersonal(id) && hints.size < 20) hints.add(id); };
  // Our script writes the account there when somebody is signed in, and that can be as short as "1523". It counts when it is known here.
  const beside = own(all.map(data => data.reference_id).find(value => value && !visitKey(value)));
  if (beside) hints.add(beside);
  for (const data of all) for (const [name, value] of Object.entries(data).slice(0, 60)) if (!named.has(name) && !namesPerson(name)) hint(value);
  return { customer: idOf(customer), account: first(all, ACCOUNT, value => own(value, guard)), user: first(all, USER, value => own(value, guard)), external: /[\s@]/.test(String(external)) ? null : own(external), hints: [...hints], ...visitFrom(...all) };
}

const LENGTH = new Map([["day", 1 / 30.4375], ["week", 7 / 30.4375], ["month", 1], ["year", 12]]);
/** How many months a period of so many days, weeks, months or years has, and how it is called. Null for one that is not known. */
export function periodOf(unit: unknown, count: unknown = 1): { months: number; interval: string } | null {
  const name = typeof unit === "string" ? unit.toLowerCase().replace(/s$/, "") : "", length = LENGTH.get(name), many = Number(count ?? 1);
  return length && Number.isSafeInteger(many) && many > 0 && many <= 1000 ? { months: length * many, interval: many > 1 ? `${many} ${name}s` : name } : null;
}

/** Reads one thing after the other. What breaks, or says that it cannot be read, is told by its id, and the rest goes on. */
export class Unreadable extends Error {}
export const must = <T>(value: T | null | undefined, what: string): T => { if (value === null || value === undefined) throw new Unreadable(what); return value; };
