/** What the words in a table of subscriptions mean, and what its dates say about today. Runs in the browser too, so the form can show what is understood. */
import type { Status } from "../ingest/subscriptions.ts";
import { intervalOf } from "../stripe/amounts.ts";
import type { Means } from "./mapping.ts";
import { snake } from "./names.ts";

const said = (means: Means, words: string) => words.split(" ").map((word): [string, Means] => [word, means]);
const STATUS = new Map<string, Means>([
  ...said("trial", "trial trials trialing trialling in_trial on_trial free_trial trial_active trial_started trial_period"),
  // Somebody who canceled and is paid up until the end of the month still has it. So does one whose first day is known already.
  ...said("active", "active live current paying paid subscribed running ongoing enabled started open renewed true yes t y free non_renewing canceling cancelling pending_cancellation pending_cancelation pending_cancel cancel_pending cancel_scheduled cancel_at_period_end scheduled_for_cancellation scheduled upcoming future not_started"),
  ...said("late", "late past_due overdue payment_failed payment_due grace grace_period in_grace_period on_grace_period dunning delinquent billing_issue"),
  ...said("paused", "paused on_hold hold suspended unpaid frozen"),
  ...said("ended", "ended canceled cancelled expired churned terminated closed lapsed revoked inactive disabled deactivated stopped deleted archived finished trial_expired trial_ended false no f n"),
  ...said("skip", "pending draft incomplete incomplete_expired awaiting_payment waiting_for_payment created new initiated processing failed rejected declined abandoned requested quote test"),
]);
/** What somebody said that a word means. Every object already has a "constructor", and that is nobody's word. */
const given = <T>(means: Record<string, T> | undefined, word: string): T | undefined => (means && Object.hasOwn(means, word) ? means[word] : undefined);
/** What a status says: your own word for it first, then the usual ones. Nothing when it could be anything. */
export const statusIn = (word: string, means?: Record<string, Means>): Means | undefined => given(means, word) ?? STATUS.get(snake(word));

export const ONCE = "once";
const UNITS: [RegExp, number, string][] = [
  [/^(d|days?|daily)$/, 1, "day"], [/^(w|wk|weeks?|weekly)$/, 1, "week"], [/^(fortnights?|fortnightly|bi_?weekly)$/, 2, "week"], [/^(m|mo|mon|mos|mths?|months?|monthly)$/, 1, "month"], [/^(q|qtr|quarters?|quarterly)$/, 3, "month"],
  [/^(half_years?|half_yearly|semi_?annual|semi_?annually|semi_?yearly|bi_?annual|bi_?annually)$/, 6, "month"], [/^(y|yrs?|years?|yearly|annual|annually|annum)$/, 12, "month"],
];
/** A column with only a number counts months, unless the number is how many days such a period has. */
const DAYS: Record<number, [number, string]> = { 7: [1, "week"], 14: [2, "week"], 28: [4, "week"], 30: [1, "month"], 31: [1, "month"], 60: [2, "month"], 90: [3, "month"], 91: [3, "month"], 180: [6, "month"], 182: [6, "month"], 360: [12, "month"], 365: [12, "month"], 366: [12, "month"], 730: [24, "month"] };
const spoken = (count: number, unit: string) => (unit === "month" && count % 12 === 0 ? intervalOf({ interval: "year", interval_count: count / 12 }) : intervalOf({ interval: unit, interval_count: count }));

/** How long a period is, always in the same words: "month", "3 months", "year", or "once" for what is paid a single time. Nothing when it is not known. */
export function intervalIn(word: string, means?: Record<string, string>): string | undefined {
  const text = snake(given(means, word) ?? word).replace(/^(per|every|each|billed|paid|pay)_/, "");
  if (/^(once|one_time|onetime|one_off|single|life_?time|forever)$/.test(text)) return ONCE;
  if (/^\d{1,3}$/.test(text)) { const number = Number(text), days = DAYS[number]; return days ? spoken(...days) : number >= 1 && number <= 60 ? spoken(number, "month") : undefined; }
  // Also "3_months", "12m" and the ISO way, "P1Y".
  const [, count = "1", name] = /^p?(?:(\d{1,3})_?)?([a-z][a-z_]*)$/.exec(text) ?? [], unit = UNITS.find(([test]) => test.test(name ?? ""));
  return unit && Number(count) > 0 ? spoken(Number(count) * unit[1], unit[2]) : undefined;
}

/** A word that says that nobody ever paid. */
export const neverPaid = (word: string) => /^trial_(expired|ended|over)$/.test(snake(word));

export interface RowDates { started: Date; /** The first day that is paid for. */ paid: Date | null; trial: Date | null; canceled: Date | null; ends: Date | null; ended: Date | null }
export interface State {
  status: Status; trialEndsAt: Date | null; endsAt: Date | null; /** Nothing when it is over and nobody knows since when. */ endedAt: Date | null;
  /** Nobody will say when its trial or its start has come, so the dates have to be believed. */
  byDates: boolean;
  /** Only the last change of the row says when it ended. */
  guessed: boolean;
}

/**
 * What a row says about today. A date that has come wins over the word next to it, because nobody changes a status at midnight.
 * `unpaid` is for a row that would say so if anybody had paid. Without a trial, one that is over then never was a subscription.
 */
export function stateOf(word: Exclude<Means, "skip"> | null, dates: RowDates, { unpaid, touched }: { unpaid: boolean; /** When the row was last changed. */ touched: Date | null }, now: Date): State | null {
  const { started, paid, trial, canceled } = dates, past = (date: Date | null): date is Date => !!date && date <= now;
  // An end that lies ahead is a plan.
  const ends = dates.ended && !past(dates.ended) ? dates.ended : dates.ends;
  let ended = past(dates.ended) ? dates.ended : past(ends) ? ends : null, status: Status = ended ? "ended" : word === "ended" && ends ? "active" : word ?? "active", byDates = !word || started > now, guessed = false;
  if (!ended && !ends && (status === "ended" || !word) && past(canceled)) { ended = canceled; status = "ended"; }
  if (status === "ended" && !ended) { ended = touched; guessed = true; }

  let trialEndsAt = paid ?? trial;
  if (status === "ended") {
    // A trial that ran out, or an order that came to nothing.
    if (unpaid) { if (!trial) return null; trialEndsAt = ended && ended > trial ? ended : trial; }
  } else if (paid) { if (paid > now) { status = "trial"; byDates = true; } else if (status === "trial") status = "active"; }
  else if (trial && trial > now ? status === "active" || status === "late" : !word && unpaid) { status = "trial"; byDates = !unpaid; }
  return { status, trialEndsAt: trialEndsAt && trialEndsAt > started ? trialEndsAt : null, endsAt: ends, endedAt: ended, byDates: byDates && !(unpaid && status === "trial"), guessed };
}
