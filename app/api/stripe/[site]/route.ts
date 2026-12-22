import { json, parse, readBody } from "@/lib/api/http.ts";
import { siteById } from "@/lib/core/sites.ts";
import { recordStripe, stripeSecret, verifyStripe } from "@/lib/ingest/stripe.ts";

export async function POST(request: Request, { params }: { params: Promise<{ site: string }> }) {
  const site = await siteById((await params).site), secret = site && stripeSecret(site);
  if (!site || !secret) return json({ error: "Stripe is not connected for this site." }, 404);
  const body = await readBody(request, 1_000_000);
  if (body === null || !verifyStripe(body, request.headers.get("stripe-signature"), secret)) return json({ error: "The signature does not match." }, 400);
  return json({ result: await recordStripe(site, parse(body)) });
}
