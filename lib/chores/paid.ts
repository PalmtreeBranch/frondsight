import { askPaymentsSoon } from "../payments/soon.ts";
import type { Chore } from "./types.ts";

/** What money and subscriptions are called, as far as an alert can wait for them, see `awaitsOf` in alerts/kinds.ts. */
const NAMES = ["$payment", "invoice_paid", "checkout_paid", "payment_received", "refund", "trial_started", "subscription_started", "subscription_resumed", "subscription_upgraded", "subscription_downgraded", "subscription_canceled", "subscription_kept", "subscription_ended"];

/**
 * Whoever wants to hear that somebody paid should not hear it half an hour later. Where an alert is about money, Stripe and the
 * other payment companies are asked every five minutes what is new, each with one question.
 */
export const paid: Chore = {
  id: "paid", everyMinutes: 5,
  sites: `select r.site_id from frondsight.alert_rules r where r.enabled and r.awaits && '{${NAMES.join(",")}}'
    and (exists (select 1 from frondsight.stripe_connections c where c.site_id = r.site_id) or exists (select 1 from frondsight.payment_connections c where c.site_id = r.site_id))`,
  run: async site => { await askPaymentsSoon(site!.id); },
};
