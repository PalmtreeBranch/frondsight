import { after } from "next/server";
import { callerOf, json, readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { siteById } from "@/lib/core/sites.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { providerBy } from "@/lib/payments/all.ts";
import { connection, linkOf } from "@/lib/payments/connect.ts";
import { hear } from "@/lib/payments/read.ts";
import { refusal, written } from "@/lib/usage/meter.ts";

/** Where Polar, Paddle and the others say that somebody paid. All of them send again after a refusal. */
export async function POST(request: Request, { params }: { params: Promise<{ site: string; provider: string }> }) {
  const { site: id, provider: name } = await params, provider = providerBy(name), site = provider ? await siteById(id) : undefined, few = () => !site || limits.stripe.allow(limitKey(site)), busy = () => json({ error: "Too many requests." }, 429, { "retry-after": "30" });
  if (!hosted() && !few()) return busy();
  const body = await readBody(request, 1_000_000), row = site && provider && body !== null ? await connection(site.id, provider.id) : undefined, link = row && linkOf(row), message = { headers: request.headers, body: body ?? "" };
  if (link && provider!.hook.greets?.(message)) return json({ ok: true });
  const known = link?.secret ? provider!.verify(message, link) : null;
  // Whether there is such a site, and whether it is connected, is nobody's business.
  if (!site || !provider || !row || !link || !known) {
    if (hosted() && !limits.badKey.allow(callerOf(request))) return json({ error: "Too many tries with a wrong signature." }, 429, { "retry-after": "60" });
    return json({ error: "The signature does not match." }, 400);
  }
  if (hosted() && !few()) return busy();
  // What a closed workspace misses is read with the key once it is open again.
  if (hosted() && await refusal(site, "payments")) return json({ ok: true, stored: false });
  if (hosted()) after(() => written());
  return inLine("short", site, async () => { await hear(site, provider, row, link, message, known); return json({ ok: true }); });
}
