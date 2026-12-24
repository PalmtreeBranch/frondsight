import { after } from "next/server";
import { parseCost, type Cost } from "@/lib/ads/costs.ts";
import { costsCame } from "@/lib/ads/quiet.ts";
import { loneChannels } from "@/lib/ads/names.ts";
import { doubledBy, saveCosts } from "@/lib/ads/save.ts";
import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { hosted } from "@/lib/core/env.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { applyRulesSoon } from "@/lib/core/rules.ts";
import { inLine, isLost } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { refusal, written } from "@/lib/usage/meter.ts";

/** Ad spend from a script or a workflow tool. The same day and campaign again replaces the amount, and 0 takes it away. */
export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write", "spend");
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
    // A script that found nothing to send says with an empty list that it still runs.
    if (!given.length && typeof body.source !== "string") return json({ error: "There are no rows in the body." }, 400);
    const rows: Cost[] = [], errors: { index: number; error: string }[] = [];
    given.forEach((row, index) => { try { rows.push(parseCost(row, site)); } catch (error) { errors.push({ index, error: (error as Error).message }); } });
    const no = rows.length || !given.length ? await refusal(site, "key") : undefined;
    if (no) return json({ error: no.text }, 402);
    try {
      const { added, changed, same, removed, sort, notes } = await saveCosts(site.id, rows), overlaps = rows.length ? await doubledBy(site.id, rows) : [];
      // The costs are saved by now, so nothing that goes wrong here may look as if they were not.
      const alone = added + changed ? await loneChannels(site.id, rows).catch(() => null) : null; if (alone) notes.push(alone);
      for (const source of new Set(rows.length ? rows.map(row => row.source) : [String(body.source)])) void costsCame(site.id, source);
      if (sort) after(() => applyRulesSoon(site.id).catch(error => console.error("[frondsight] channel rules were not applied:", error.message)));
      return json({ saved: added + changed + same, ...(removed && { removed }), errors: errors.slice(0, 100), ...(notes.length && { notes }), ...(overlaps.length && { overlaps }) }, rows.length || !given.length ? 200 : 400);
    } catch (error) {
      // A plain sentence is for whoever sent this, such as that a site has room for so many campaigns with a name.
      if (!hosted() || !(error instanceof Error) || error.name !== "Error" || "code" in error || isBusy(error) || isLost(error)) throw error;
      return json({ error: error.message }, 400);
    }
  });
}
