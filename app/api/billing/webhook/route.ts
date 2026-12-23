import { callerOf, json, parse, readBody } from "@/lib/api/http.ts";
import { takeEvent } from "@/lib/billing/billing.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { billingReady, billingSettings } from "@/lib/operator.ts";
import { verifyStripe } from "@/lib/stripe/record.ts";

/** Stripe tells us here that something happened to a plan. What it says is only a reason to ask, so nothing of it is stored. */
export async function POST(request: Request) {
  const { webhookSecret } = billingSettings();
  if (!billingReady() || !webhookSecret) return json({ error: "No plans are sold here." }, 404);
  const body = await readBody(request, 1_000_000);
  if (body === null || !verifyStripe(body, request.headers.get("stripe-signature"), webhookSecret)) {
    if (!limits.badKey.allow(callerOf(request))) return json({ error: "Too many tries with a wrong signature." }, 429, { "retry-after": "60" });
    return json({ error: "The signature does not match. Is BILLING_STRIPE_WEBHOOK_SECRET the secret of this endpoint?" }, 400);
  }
  const event = parse(body);
  if (String(event?.object).startsWith("v2.core.event")) return json({ error: "This endpoint sends the payload format Thin, which does not say whose plan it is about. Make a new one with the format Snapshot, or run `billing setup`." }, 400);
  try { await takeEvent(event); }
  catch (error) {
    // Stripe comes back with everything that was not answered with 200, for three days.
    console.error(`[frondsight] event ${String(event?.id).slice(0, 80)} about a plan failed:`, error);
    return json({ error: "That did not work on our side. Send it again." }, 500);
  }
  return json({ received: true });
}
