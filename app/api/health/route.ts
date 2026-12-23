import { json } from "@/lib/api/http.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { lastRounds } from "@/lib/core/lease.ts";

export const dynamic = "force-dynamic";
/**
 * With `?host` it also says under which name the request arrived, so a form that was refused can tell why. With `?work` a hosted
 * install says when each loop of the background work last came round, and answers 503 when one is late. That is for whoever
 * watches the service: without it the answer is about this process alone, or a worker that stopped would take the pages along.
 */
export async function GET(request: Request) {
  const { headers } = request, asked = new URL(request.url).searchParams, host = asked.has("host") ? { host: headers.get("x-forwarded-host") ?? headers.get("host") } : {};
  try {
    if (!asked.has("work") || !hosted()) { await sql("select 1"); return json({ ok: true, ...host }); }
    const { work, late } = await lastRounds();
    return json({ ok: !late, work, ...host }, late ? 503 : 200);
  }
  catch (error) { console.error("[frondsight] health check failed:", error instanceof Error ? error.message : error); return json({ ok: false }, 503); }
}
