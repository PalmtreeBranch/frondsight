import { json } from "@/lib/api/http.ts";
import { sql } from "@/lib/core/db.ts";

export const dynamic = "force-dynamic";
export async function GET() {
  try { await sql("select 1"); return json({ ok: true }); }
  catch (error) { console.error("[frondsight] health check failed:", error instanceof Error ? error.message : error); return json({ ok: false }, 503); }
}
