import { after } from "next/server";
import { callerOf, json, parse, readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { siteById } from "@/lib/core/sites.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { recordStripe, stripeSecret, verifyStripe } from "@/lib/stripe/record.ts";
import { written } from "@/lib/usage/meter.ts";

export async function POST(request: Request, { params }: { params: Promise<{ site: string }> }) {
  const site = await siteById((await params).site), secret = site && stripeSecret(site);
  // Stripe sends again after a refusal, so nothing is lost when a burst is slowed down.
  const few = () => !site || limits.stripe.allow(limitKey(site)), busy = () => json({ error: "Too many requests." }, 429, { "retry-after": "30" });
  if (!hosted() && !few()) return busy();
  const body = await readBody(request, 1_000_000);
  // Whether there is such a site, and whether Stripe is connected, is nobody's business.
  if (!site || !secret || body === null || !verifyStripe(body, request.headers.get("stripe-signature"), secret)) {
    if (hosted() && !limits.badKey.allow(callerOf(request))) return json({ error: "Too many tries with a wrong signature." }, 429, { "retry-after": "60" });
    return json({ error: "The signature does not match." }, 400);
  }
  // The id of a site is public. Where strangers share the server, only what Stripe has signed uses up what a customer may send.
  if (hosted() && !few()) return busy();
  if (hosted()) after(() => written());
  return inLine("short", site, async () => {
    const result = await recordStripe(site, parse(body));
    // Shown next to the failed delivery in Stripe.
    if (result === "thin") return json({ error: "This endpoint sends the payload format Thin, which holds no amounts. Make a new one with the format Snapshot." }, 400);
    return json({ result });
  });
}
