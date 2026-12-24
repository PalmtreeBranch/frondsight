/** What is new at the payment providers, for somebody who is looking right now. */
import { runSoon } from "../chores/soon.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { kept } from "../core/kept.ts";
import { siteById } from "../core/sites.ts";
import { hide } from "../stripe/client.ts";
import { readStripe } from "../stripe/run.ts";
import { refusal } from "../usage/meter.ts";
import { PAYMENTS, SELDOM } from "./names.ts";

/** How far the payments of a site go. */
export interface PaidUntil { /** Every provider has said what came in until then. Null as long as one of them never answered. */ at: string | null; /** What happened before is still coming in for the first time, and what is new comes after it. */ first: boolean }

/** Once a minute, however many people look and however many processes there are. Whatever failed, or is being read anyway, keeps to its own time. */
const DUE = "where site_id = $1 and $2 and error is null and stage is null and not counts ? 'next' and asked_at < now() - interval '55 seconds'";
const HOW = "stage is not null and not counts ? 'again' as first";

/**
 * Asks the providers of a site for the newest payments, at most once a minute, and says how fresh they are. It never waits for an
 * answer from outside: what comes in is there the next time somebody asks. `later` starts what an install of one's own does
 * itself, for example after the answer to a page has been sent. Null where no provider is connected with a key.
 */
export const askPaymentsSoon = (siteId: string, later: (work: () => Promise<unknown>) => void = work => void work()): Promise<PaidUntil | null> => kept(siteId, "payments until", 5, async () => {
  const site = await siteById(siteId), open = !!site && !(await refusal(site, "payments"));
  const { stripe, others, n, never, ...until } = (await one<{ stripe: number; others: number; n: number; never: boolean; at: Date | null; first: boolean }>(
    `with stripe as (update frondsight.stripe_connections set asked_at = null ${DUE} returning 1), others as (update frondsight.payment_connections set asked_at = null, counts = counts || '{"look": true}' ${DUE} and provider <> all($3::text[]) returning 1),
       each as (select ok_at as at, ${HOW} from frondsight.stripe_connections where site_id = $1 union all select greatest(ok_at, heard_at), ${HOW} from frondsight.payment_connections where site_id = $1)
     select (select count(*)::int from stripe) as stripe, (select count(*)::int from others) as others, count(*)::int as n, coalesce(bool_or(at is null), true) as never, min(at) as at, coalesce(bool_or(first), false) as first from each`, [siteId, open, hosted() ? SELDOM : []]))!;
  // A service asks in the background, where every customer has a turn.
  if (stripe && !hosted()) later(() => readStripe(siteId, { forMs: 20_000 }).catch(error => console.error(`[frondsight] ${siteId}: asking Stripe failed:`, hide(error instanceof Error ? error.message : String(error)))));
  if (others) await runSoon(PAYMENTS, siteId);
  return n ? { at: never ? null : until.at!.toISOString(), first: until.first } : null;
});
