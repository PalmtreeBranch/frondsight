import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { takeList } from "@/lib/payments/list.ts";
import { dropSubscription, recordSubscriptions } from "@/lib/payments/server-subs.ts";

/** What your subscriptions and trials look like now, whenever one changes or all of them every night. */
export const POST = (request: Request) => takeList(request, "subscriptions", recordSubscriptions);

/** Takes one out with everything that it told. */
export async function DELETE(request: Request) {
  const site = await siteForKey(request.headers, "write", "delete");
  if (!site) return noKey("write", request);
  if (!limits.erase.allow(limitKey(site))) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  const id = new URL(request.url).searchParams.get("id")?.trim() ?? "";
  if (!id || id.length > 200) return json({ error: "Say which subscription, as ?id=." }, 400);
  return inLine("long", site, async () => { const { status, message } = await dropSubscription(site, id); return json(status === 200 ? { ok: true, deleted: 1 } : { error: message }, status); });
}
