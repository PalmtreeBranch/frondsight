import { sql } from "../core/db.ts";
import { PAYMENTS } from "../payments/names.ts";
import { stripeMinutes } from "../stripe/run.ts";
import type { Chore } from "./types.ts";

/** What money and subscriptions are called, as far as an alert can wait for them, see `awaitsOf` in alerts/kinds.ts. */
const NAMES = ["$payment", "invoice_paid", "checkout_paid", "payment_received", "refund", "trial_started", "subscription_started", "subscription_resumed", "subscription_upgraded", "subscription_downgraded", "subscription_canceled", "subscription_ended"];
/** Its turn comes now, behind those that waited longer, and nobody reads on the page that it was asked at another time than it was: only a turn that is not due yet is brought forward. One that fails, or that still reads the past, keeps its own rhythm. */
const SOONER = "set asked_at = now() - $2::int * interval '1 minute' where site_id = $1 and error is null and stage is null and asked_at > now() - $2::int * interval '1 minute' and asked_at < now() - interval '4 minutes'";

/**
 * Whoever wants to hear that somebody paid should not hear it half an hour later. Where an alert is about money, Stripe and the
 * other payment companies are asked every five minutes what is new. One that sent a message itself in the last day is not,
 * because what it tells is here at once.
 */
export const paid: Chore = {
  id: "paid", everyMinutes: 5,
  sites: `select r.site_id from frondsight.alert_rules r where r.enabled and r.awaits && '{${NAMES.join(",")}}'
    and (exists (select 1 from frondsight.stripe_connections c where c.site_id = r.site_id) or exists (select 1 from frondsight.payment_connections c where c.site_id = r.site_id))`,
  async run(site) {
    const values = [site!.id, stripeMinutes()];
    await sql(`update frondsight.stripe_connections ${SOONER}`, values);
    if ((await sql(`update frondsight.payment_connections ${SOONER} and not (counts ? 'messages' and heard_at > now() - interval '1 day') returning 1`, values)).length)
      await sql("update frondsight.chores set next_at = least(next_at, now()) where id = $1 and site_id = $2 and failed = 0", [PAYMENTS, site!.id]);
  },
};
