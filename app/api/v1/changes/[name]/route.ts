import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { RIGHTS } from "@/lib/auth/roles.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { inLine, isLost } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { changeByName, changes, runChange } from "@/lib/reports/changes.ts";
import { exclusionChanges } from "@/lib/reports/exclusions.ts";
import { paymentRemovals } from "@/lib/reports/payment-changes.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

/** A sentence for whoever sent it, and nothing that only the log should know. */
const isPlain = (error: unknown): error is Error => error instanceof Error && error.name === "Error" && !("code" in error) && !("severity" in error) && !isBusy(error) && !isLost(error);

/** What a program changes, one thing at a time, with JSON. No numbers are in the answers, because a write key reads none. */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.spend.allow(limitKey(site))) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  const change = changeByName((await params).name);
  if (!change) return json({ error: "There is no such change.", changes: changes.map(({ name, description, input }) => ({ name, description, fields: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  // What removes for good, and what is not counted from now on, is not among what every key for sending may do.
  if ([...exclusionChanges, ...paymentRemovals].includes(change) && !await siteForKey(request.headers, "write", change.right)) return json({ error: `This key may not do that. It needs the right “${RIGHTS[change.right].label}”.` }, 403);
  const text = await readBody(request, 64_000);
  if (text === null) return json({ error: "The body is larger than 64 kB." }, 413);
  return inLine("short", site, async () => {
    const now = await standing(site.workspace_id);
    if (!now.reports) return json({ error: lockedText(now) }, 402);
    const body = parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "The body must be one JSON object." }, 400);
    try { return json(await runChange(change, site, body, { kind: "key", id: "", name: "" })); }
    catch (error) { if (!isPlain(error)) throw error; return json({ error: error.message }, 400); }
  });
}
