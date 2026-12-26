/**
 * What is sold, and every number that a page, a mail or a legal text names. The code that enforces a number takes it from
 * here too, so what we say and what we do cannot drift apart. This file imports nothing, so everything can import it.
 */

export type PlanId = "starter" | "growth" | "scale";
export type Interval = "month" | "year";
/** Prices are in euros without VAT. A year costs ten months. */
export interface Plan { id: PlanId; name: string; /** A month. */ events: number; month: number; year: number }

/** From the smallest to the largest paid plan. */
export const plans: readonly Plan[] = [
  { id: "starter", name: "Starter", events: 100_000, month: 7, year: 70 },
  { id: "growth", name: "Growth", events: 500_000, month: 15, year: 150 },
  { id: "scale", name: "Scale", events: 1_000_000, month: 29, year: 290 },
];
export const planById = (id: string | null | undefined): Plan | undefined => plans.find(plan => plan.id === id);

/** The permanent Free plan for very small projects: monthly events, hard ceiling multiple, and months of retention. */
export const FREE_EVENTS = 10_000, FREE_CEILING = 1, FREE_HISTORY_MONTHS = 6;
/** A trial (when granted by the operator), and the events a month that go with it. */
export const TRIAL_DAYS = 14, TRIAL_EVENTS = 1_000_000;
/** Collecting stops at so many times a paid plan, and after `lift` at so many. */
export const CEILING = 3, LIFTED = 10;
/** How long visits and events are kept on paid plans. As many months of the plan is what fits in of the time before somebody came to us. */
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
/** How long a browser stays signed in. */
export const SESSION_DAYS = 30;
/** How long the links in mails work: signing up or a new address, a new password, an invitation. */
export const LINK_HOURS = 24, RESET_HOURS = 1, INVITE_DAYS = 7;
