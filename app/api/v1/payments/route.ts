import { forKey, json } from "@/lib/api/http.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { takeList } from "@/lib/payments/list.ts";
import { refusal } from "@/lib/reports/asked.ts";
import { dropAsked } from "@/lib/reports/payment-changes.ts";
import { recordPayments } from "@/lib/payments/server.ts";

/** Payments and refunds from your own server, whoever took the money. */
export const POST = (request: Request) => takeList(request, "payments", recordPayments);

/** Takes payments out again: one by its id, those of a visit or an account, or all between two moments. */
export async function DELETE(request: Request) {
  const door = await forKey(request, "remove"); if (door instanceof Response) return door;
  const { site, opened } = door;
  if (!limits.erase.allow(limitKey(site))) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  return inLine("long", site, async () => { try { const { status, ...answer } = await dropAsked(site, new URL(request.url).searchParams, opened.rights.includes("money")); return json(answer, status); } catch (error) { return refusal(error); } });
}
