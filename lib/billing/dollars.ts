/**
 * What the plans cost in dollars, about. Prices are in euros, and many who read them think in dollars.
 *
 * It stands on pages that are open to everybody, so the rate is kept: the database is asked at most once an hour, and nobody
 * waits for it longer than half a second. Without a rate of the last days nothing is said.
 */
import { setTimeout as wait } from "node:timers/promises";
import { day } from "../legal/shape.ts";
import { rateNow } from "../money/rates.ts";
import { listed } from "../sync/words.ts";
import { plans } from "./plans.ts";

/** Said below a list with sizes that nobody can buy yet. */
export const UNTRIED = "We sell a size once we have tried it under full load.";

type Rate = Awaited<ReturnType<typeof rateNow>>;
const holder = globalThis as unknown as { __frondsightDollar?: { rate: Rate; until: number } };

/** Whoever comes while it is asked reads what was known before. When asking fails, it is tried again after a minute. */
async function dollar(): Promise<Rate> {
  const kept = (holder.__frondsightDollar ??= { rate: null, until: 0 });
  if (performance.now() < kept.until) return kept.rate;
  kept.until = performance.now() + 60_000;
  const asked = rateNow("USD").then(rate => { kept.rate = rate; if (rate) kept.until = performance.now() + 3_600_000; }, () => {});
  await Promise.race([asked, wait(500, undefined, { ref: false })]);
  return kept.rate;
}

export async function inDollars(): Promise<string> {
  const now = await dollar();
  return now ? `About ${listed(plans.map(plan => `$${(plan.month * Number(now.rate)).toFixed(2)}`), "and")} a month at the rate of ${day(new Date(now.from))}. The exact price is shown at checkout.` : "";
}
