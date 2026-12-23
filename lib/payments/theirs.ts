/**
 * What a provider calls a subscription or a customer, when it is not the provider that says so: a column in a database of
 * the shop's own. Nothing there says who made such an id, so its form has to. With it, a row of that table and what the
 * provider tells become one and the same.
 */
import type { Queryable } from "../core/db.ts";
import { customerOf, keyOf } from "./common.ts";
import type { Other } from "./types.ts";

const LETTERS = "[A-Za-z0-9]{1,100}", UUID = "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}", NUMBER = "[1-9][0-9]{0,14}";
/** Stripe, Paddle, Dodo Payments and Creem all begin the id of a subscription like this. */
const SUB = `sub_${LETTERS}`, ALIKE: Other[] = ["paddle", "dodo", "creem"];

/**
 * The ids of subscriptions, and what stands before each of them in the name of a row here. A database is asked with the same
 * words, so both find the same ones. One that begins with "sub_" goes by the name that it would have from Stripe, until
 * another provider speaks of it.
 */
export const SUBSCRIPTION_IDS: { form: string; mark: string; /** Written in either case, and it means the same. */ lower?: boolean }[] = [{ form: SUB, mark: "st:" }, { form: UUID, mark: keyOf("polar", ""), lower: true }, { form: NUMBER, mark: keyOf("woocommerce", "") }];
const whole = (form: string) => new RegExp(`^(?:${form})$`), FORMS = SUBSCRIPTION_IDS.map(({ form, ...more }) => ({ ...more, form: whole(form) }));
/** The name of a row that says what its subscription is called at a provider. `own` is the id of the row itself: almost every table has numbers or uuids there, so only "sub_…" says something. */
export function subscriptionName(value: unknown, own = false): string | null {
  const id = typeof value === "string" ? value.trim() : "", found = FORMS.slice(0, own ? 1 : undefined).find(({ form }) => form.test(id));
  return found ? found.mark + (found.lower ? id.toLowerCase() : id) : null;
}
/** Every name that this subscription can have here, once a provider tells of it. */
export const namesOf = (name: string): string[] => (name.startsWith("st:sub_") ? [name, ...ALIKE.map(provider => keyOf(provider, name.slice(3)))] : [name]);
/** And back: the name of a row in a table that is about what a provider tells under this one. */
export const nameInTable = (key: string): string => { const provider = ALIKE.find(name => key.startsWith(`${keyOf(name, "")}sub_`)); return provider ? `st:${numberIn(key)}` : key; };
/** The id as the provider wrote it, without what we put in front. It never has a colon itself. */
export const numberIn = (key: string): string => key.slice(key.lastIndexOf(":") + 1);

const CUSTOMER_IDS: { form: RegExp; who: Other[] }[] = [
  { form: whole(`cus_${LETTERS}`), who: ["dodo"] }, { form: whole(`ctm_${LETTERS}`), who: ["paddle"] }, { form: whole(`cust_${LETTERS}`), who: ["creem"] }, { form: whole(UUID), who: ["polar"] }, { form: whole(NUMBER), who: ["woocommerce", "shopify"] },
];
/** The id of a customer as a provider makes them, or nothing. */
export function customerIn(value: unknown): string | null { const id = typeof value === "string" ? value.trim() : ""; return CUSTOMER_IDS.some(({ form }) => form.test(id)) ? id : null; }
/** Who that is here. Stripe's are known at once. A number alone could be anybody's, so for the others it takes that they are connected: that is when the table is read once more. */
export function customersOf(id: string | null, connected: ReadonlySet<Other>): string[] {
  const who = (id && CUSTOMER_IDS.find(({ form }) => form.test(id))?.who) || [];
  return [...who.filter(provider => connected.has(provider)).map(provider => customerOf(provider, provider === "polar" ? id!.toLowerCase() : id!)), ...(id?.startsWith("cus_") ? [id] : [])];
}

/** Whoever writes down what a provider tells, and whoever reads a table that names the same things, do it one after the other. Otherwise neither sees what the other is just writing down, and both would count it. */
export const inTurn = (db: Queryable, siteId: string, provider: Other) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${siteId} ${provider}`]);
