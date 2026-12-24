import { after } from "next/server";
import { json, parse, readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { siteById } from "@/lib/core/sites.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { MOST, tooLarge, tooMany, unsigned } from "@/lib/payments/door.ts";
import { recordStripe, stripeSecret, verifyStripe } from "@/lib/stripe/record.ts";
import { readStripeTold } from "@/lib/stripe/run.ts";
import { written } from "@/lib/usage/meter.ts";

export async function POST(request: Request, { params }: { params: Promise<{ site: string }> }) {
  const body = await readBody(request, MOST);
  if (body === null) return tooLarge();
  const site = await siteById((await params).site), secret = site && stripeSecret(site);
  // The few addresses of Stripe send for every shop, so what is signed goes through, however many tries were wrong before.
  if (!site || !secret || !verifyStripe(body, request.headers.get("stripe-signature"), secret)) return unsigned(request);
  const wait = tooMany(site);
  if (wait) return wait;
  if (hosted()) after(() => written());
  return inLine("short", site, async () => {
    const result = await recordStripe(site, parse(body));
    // Shown next to the failed delivery in Stripe.
    if (result === "thin") return json({ error: "This endpoint sends the payload format Thin, which holds no amounts. Make a new one with the format Snapshot." }, 400);
    if (result === "read") after(() => readStripeTold(site.id));
    return json({ result });
  });
}
