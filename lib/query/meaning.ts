import { LIFECYCLE } from "../ingest/lifecycle.ts";

/**
 * What stands behind the words for what happened to a customer: `paid`, `renewed`, `signed_up` and the others. The one list, so
 * that a filter, a goal, a message and a report never mean two things by one word.
 *
 * How to use it: `meaning("paid")` is undefined for everything that is no such word. `event` is the condition on a row of events,
 * whatever that event is called and wherever it came from: `meaning(name)?.event?.("e") ?? "e.name = $1"`. A word wins over an
 * event of the site that is called the same, because "paid" has to mean the same everywhere. Whom such a word holds for is
 * worked out in `people.ts`. The browser reads this file as well, so it knows nothing of the database.
 */
export interface Meaning {
  label: string;
  /** One sentence for the menu. */
  hint: string;
  /** Null for what is known in another way than by an event. */
  event: ((alias: string) => string) | null;
}

const named = (name: string) => (alias: string) => `${alias}.name = '${name}'`;
export const MEANINGS = {
  signed_up: { label: "Signed up", hint: "Has an account.", event: null },
  lead: { label: "Sent a lead", hint: "Sent a form, booked a demo, or came in as a lead in another way.", event: null },
  paid: { label: "Paid", hint: "Paid anything at all, or has had a subscription that costs something.", event: alias => `${alias}.revenue > 0` },
  renewed: { label: "Renewed", hint: "Paid again for a subscription.", event: alias => `${alias}.revenue > 0 and ${alias}.props ->> 'reason' = 'renewal'` },
  refunded: { label: "Refunded", hint: "Got money back.", event: alias => `${alias}.revenue < 0` },
  trial_started: { label: "Trial started", hint: "Began to try a subscription.", event: named("trial_started") },
  // Many sites already tell of this by an event of their own that is called just so, and it means the same.
  trial_converted: { label: "Trial went on to pay", hint: "Had a trial, and then a subscription that costs something.", event: alias => `(${alias}.name = 'subscription_started' and ${alias}.props ->> 'trial' = 'true' or ${alias}.name = 'trial_converted')` },
  subscription_started: { label: "Subscribed", hint: "Began a subscription.", event: named("subscription_started") },
  subscription_resumed: { label: "Subscribed again", hint: "Took up a subscription that had ended.", event: named("subscription_resumed") },
  subscription_upgraded: { label: "Upgraded", hint: "Changed to a subscription that costs more.", event: named("subscription_upgraded") },
  subscription_downgraded: { label: "Downgraded", hint: "Changed to a subscription that costs less.", event: named("subscription_downgraded") },
  subscription_canceled: { label: "Cancelled", hint: "Said that a subscription should end.", event: named("subscription_canceled") },
  subscription_ended: { label: "Subscription ended", hint: "Had a subscription that is over.", event: named("subscription_ended") },
  subscription_kept: { label: "Stayed after all", hint: "Took back that a subscription should end.", event: named("subscription_kept") },
} as const satisfies Record<string, Meaning> & Record<(typeof LIFECYCLE)[number], Meaning>;
export type Word = keyof typeof MEANINGS;
export const isWord = (name: string): name is Word => Object.hasOwn(MEANINGS, name);
export const meaning = (name: string): Meaning | undefined => (isWord(name) ? MEANINGS[name] : undefined);

/** What payment providers call the money that they tell of. */
const PAYMENTS: readonly string[] = ["invoice_paid", "checkout_paid", "payment_received", "refund"];
/** Events that are about money, with everything that a subscription tells. In a visit an event goes by its own name, and never by what a word means. */
export const MONEY_EVENTS: readonly string[] = [...PAYMENTS, ...LIFECYCLE];
export const aboutMoney = (name: string): boolean => MONEY_EVENTS.includes(name);
/** The condition on a row of events that leaves those about money out, for somebody who may see visits and no customers. */
export const noMoney = (alias: string): string => `${alias}.name <> all('{${MONEY_EVENTS.join(",")}}')`;
/** The same for a part of a name, such as "paid" in "invoice_paid". */
export const maybeMoney = (part: string): boolean => MONEY_EVENTS.some(name => name.includes(part.toLowerCase()));
/** Whatever says that somebody paid or has a subscription, and not what only says that they have an account or sent a form. */
export const PAYING: ReadonlySet<string> = new Set([...MONEY_EVENTS, ...Object.keys(MEANINGS)].filter(name => name !== "signed_up" && name !== "lead"));
/** Whether a name says something about a customer or what they paid. Only those who may see customers can ask who reached it. */
export const aboutCustomers = (name: string): boolean => isWord(name) || aboutMoney(name);
/** Whether a name says who paid, or what became of a subscription. How many signed up or sent a lead is a sum that everybody with a key may read. */
export const tellsMoney = (name: string): boolean => aboutMoney(name) || !!meaning(name)?.event;
