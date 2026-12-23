import { after } from "next/server";
import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { hosted } from "@/lib/core/env.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { applyRulesSoon } from "@/lib/core/rules.ts";
import { inLine, isLost } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { parseSpend, saveSpend, type Spend } from "@/lib/spend.ts";
import { refusal, written } from "@/lib/usage/meter.ts";

/** Ad spend from a script or a workflow tool. The same day and campaign again replaces the amount. */
export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.spend.allow(limitKey(site))) return json({ error: "Too many requests. Send up to 1,000 rows at a time." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 1_000_000);
  if (text === null) return json({ error: "The body is larger than 1 MB." }, 413);
  if (hosted()) after(() => written());
  return inLine("long", site, async () => {
    const body = parse(text);
    if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
    const given: unknown[] = Array.isArray(body) ? body : Array.isArray(body.rows) ? body.rows : [body];
    if (given.length > 1_000) return json({ error: "Send up to 1,000 rows at a time." }, 400);
    if (!given.length) return json({ error: "There are no rows in the body." }, 400);
    const rows: Spend[] = [], errors: { index: number; error: string }[] = [];
    given.forEach((row, index) => { try { rows.push(parseSpend(row, site)); } catch (error) { errors.push({ index, error: (error as Error).message }); } });
    const no = rows.length ? await refusal(site, "key") : undefined;
    if (no) return json({ error: no.text }, 402);
    try {
      const { saved, sort } = await saveSpend(site.id, rows);
      if (sort) after(() => applyRulesSoon(site.id).catch(error => console.error("[frondsight] channel rules were not applied:", error.message)));
      return json({ saved, errors: errors.slice(0, 100) }, rows.length ? 200 : 400);
    } catch (error) {
      // A plain sentence is for whoever sent this, such as that a site has room for so many campaigns with a name.
      if (!hosted() || !(error instanceof Error) || error.name !== "Error" || "code" in error || isBusy(error) || isLost(error)) throw error;
      return json({ error: error.message }, 400);
    }
  });
}
