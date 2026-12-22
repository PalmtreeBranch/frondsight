import { json, parse, readBody } from "@/lib/api/http.ts";
import { siteById } from "@/lib/core/sites.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { recordStripe, stripeSecret, verifyStripe } from "@/lib/ingest/stripe.ts";

export async function POST(request: Request, { params }: { params: Promise<{ site: string }> }) {
  const site = await siteById((await params).site), secret = site && stripeSecret(site);
  if (!site || !secret) return json({ error: "Stripe is not connected for this site." }, 404);
  // Stripe sends again after a refusal, so nothing is lost when a burst is slowed down.
  if (!limits.stripe.allow(site.id)) return json({ error: "Too many requests." }, 429, { "retry-after": "30" });
  const body = await readBody(request, 1_000_000);
  if (body === null || !verifyStripe(body, request.headers.get("stripe-signature"), secret)) return json({ error: "The signature does not match." }, 400);
  const result = await recordStripe(site, parse(body));
  // Shown next to the failed delivery in Stripe.
  if (result === "thin") return json({ error: "This endpoint sends the payload format Thin, which holds no amounts. Make a new one with the format Snapshot." }, 400);
  return json({ result });
}
