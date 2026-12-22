import { json } from "@/lib/api/http.ts";
import { sql } from "@/lib/core/db.ts";

export const dynamic = "force-dynamic";
/** With `?host` it also says under which name the request arrived, so a form that was refused can tell why. */
export async function GET(request: Request) {
  const { headers } = request, host = new URL(request.url).searchParams.has("host") ? { host: headers.get("x-forwarded-host") ?? headers.get("host") } : {};
  try { await sql("select 1"); return json({ ok: true, ...host }); }
  catch (error) { console.error("[frondsight] health check failed:", error instanceof Error ? error.message : error); return json({ ok: false }, 503); }
}
