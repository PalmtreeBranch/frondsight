import { after } from "next/server";
import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { hosted } from "@/lib/core/env.ts";
import { recordLeads } from "@/lib/ingest/leads.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { firstSkipped } from "@/lib/ingest/skipped.ts";
import { written } from "@/lib/usage/meter.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.events.allow(limitKey(site))) return json({ error: "Too many requests. Send leads in batches of up to 100." }, 429, { "retry-after": "5" });
  const text = await readBody(request, 1_000_000);
  if (text === null) return json({ error: "The body is larger than 1 MB." }, 413);
  if (hosted()) after(() => written());
  return inLine("short", site, async () => {
    const body = parse(text);
    if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
    const leads = Array.isArray(body) ? body : Array.isArray(body.leads) ? body.leads : [body];
    if (leads.length > 100) return json({ error: "Send up to 100 leads at a time." }, 400);
    if (!leads.length) return json({ error: "There are no leads in the body." }, 400);
    const { refused, ...result } = await recordLeads(site, leads), none = result.added + result.updated + result.erased === 0;
    const rest = firstSkipped();
    if (rest) after(rest);
    return none && refused ? json({ error: refused }, 402) : json(result, none && result.errors.length ? 400 : 200);
  });
}
