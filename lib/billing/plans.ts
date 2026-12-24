/**
 * What is sold, and every number that a page, a mail or a legal text names. The code that enforces a number takes it from
 * here too, so what we say and what we do cannot drift apart. This file imports nothing, so everything can import it.
 */

export type PlanId = "starter" | "growth" | "scale" | "m2" | "m5" | "m10";
export type Interval = "month" | "year";
/** Every plan has everything, so it is called by the events that it holds. The id is for the database and for Stripe. Prices are in euros without VAT. A year costs ten months. */
export interface Plan { id: PlanId; /** A month. */ events: number; month: number; year: number }

/** What can be bought, from the smallest to the largest. */
export const plans: readonly Plan[] = [
  { id: "starter", events: 100_000, month: 5, year: 50 },
  { id: "growth", events: 500_000, month: 12, year: 120 },
  { id: "scale", events: 1_000_000, month: 19, year: 190 },
];
/**
 * Sizes that have a price and cannot be bought yet, because nobody has tried them under full load. `scripts/try-size.ts` does
 * that on a server like the one of the service. When a size has passed, its line moves up to the others, and `billing setup`
 * makes its prices at Stripe. docs/service.md says how.
 */
export const LARGER: readonly Plan[] = [
  { id: "m2", events: 2_000_000, month: 29, year: 290 },
  { id: "m5", events: 5_000_000, month: 59, year: 590 },
  { id: "m10", events: 10_000_000, month: 99, year: 990 },
];
/** All that have a price, whether they can be bought or not. */
export const sizes: readonly Plan[] = [...plans, ...LARGER];
export const planById = (id: string | null | undefined): Plan | undefined => sizes.find(plan => plan.id === id);
/** What somebody has who pays a price at Stripe that does not say how many events it is for. */
export const UNKNOWN_EVENTS = 1_000_000;

/** A trial, and the events a month that go with it. */
export const TRIAL_DAYS = 14, TRIAL_EVENTS = 1_000_000;
/** Collecting stops at so many times the plan, and after `lift` at so many. */
export const CEILING = 3, LIFTED = 10;
/**
 * A launch that goes well: once in so many months what browsers send goes on by itself up to `LIFTED` times the plan, though
 * not beyond so many events. Without it the best day of a small plan would be cut off in the middle.
 */
export const LAUNCH_MONTHS = 12, LAUNCH_EVENTS = 10_000_000;
/** How long visits and events are kept. As many months of the plan is what fits in of the time before somebody came to us. */
export const HISTORY_MONTHS = 24;
/** After a payment failed, there is so much time to pay it. */
export const PAST_DUE_DAYS = 14;
/** Counted from the end of a trial or a plan: until then events are still taken in, and until then the data is kept. */
export const COLLECT_DAYS = 14, KEEP_DAYS = 60;
/** So long before anything is deleted for its age, the admins have been told. */
export const WARN_DAYS = 7;
/** A site or workspace that somebody deleted can be brought back for so long. */
export const CLOSE_DAYS = 7;
/** An account without any workspace is deleted after this. */
export const ALONE_DAYS = 90;
/** How long the agreement is kept after its workspace is gone, and how long a trial is remembered. */
export const AGREEMENT_YEARS = 10, TRIALS_MONTHS = 24;
/** How long a browser stays signed in after it was used last. */
export const SESSION_DAYS = 30;
/** How long the links in mails work: signing up or a new address, a new password, an invitation. */
export const LINK_HOURS = 24, RESET_HOURS = 1, INVITE_DAYS = 7;
/** A mail that signs somebody in, or that asks once more before a large step: how long its link and its digits work, and how many tries the digits have. */
export const CODE_MINUTES = 15, CODE_TRIES = 5;
/** The way to Google and back. */
export const GOOGLE_MINUTES = 10;
/** For how long a browser remembers who has signed in with it, and how many of them. */
export const KNOWN_MONTHS = 12, KNOWN_PEOPLE = 5;
