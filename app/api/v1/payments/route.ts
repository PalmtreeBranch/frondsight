import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { takeList } from "@/lib/payments/list.ts";
import { dropAsked } from "@/lib/reports/payment-changes.ts";
import { recordPayments } from "@/lib/payments/server.ts";

/** Payments and refunds from your own server, whoever took the money. */
export const POST = (request: Request) => takeList(request, "payments", recordPayments);

/** Takes payments out again: one by its id, those of a visit or an account, or all between two moments. */
export async function DELETE(request: Request) {
  const site = await siteForKey(request.headers, "write", "delete");
  if (!site) return noKey("write", request);
  if (!limits.erase.allow(limitKey(site))) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  return inLine("long", site, async () => { const { status, ...answer } = await dropAsked(site, new URL(request.url).searchParams); return json(answer, status); });
}
