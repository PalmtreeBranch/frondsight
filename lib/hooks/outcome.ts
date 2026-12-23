/**
 * What became of one message at one place, a phone or a chat or a web address. It fits a row of the table `sent`: `why` is our
 * own sentence for `last_error`, and never what the other side wrote. "later" is worth another try, after `wait` milliseconds
 * at the earliest. "refused" is not. "gone": nobody will ever read messages there again.
 */
export type Outcome = { state: "sent" } | { state: "later"; why: string; wait: number } | { state: "refused" | "gone"; why: string };

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** When a message is tried, counted from the first time: at once, after five minutes, one hour, six hours and a day. */
const AT = [0, 5 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR];
export const TRIES = AT.length;
/**
 * The next try, for `sent.try_at`. Null when nobody tries any more: it arrived, trying changes nothing, or this was the fifth
 * time. `attempts` counts the one that just failed. Not all at the same moment, or whoever was down is run over when it is back.
 */
export function nextTry(outcome: Outcome, attempts: number, now = Date.now()): Date | null {
  if (outcome.state !== "later" || attempts >= TRIES) return null;
  const pause = AT[Math.max(1, attempts)] - AT[Math.max(1, attempts) - 1];
  return new Date(now + Math.max(pause * (.95 + Math.random() / 10), Math.min(outcome.wait, 12 * HOUR)));
}
