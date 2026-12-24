import { forKey, json, parse, readBody } from "@/lib/api/http.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { inLine, isLost } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { BEFORE, changeByName, changes, runChange } from "@/lib/reports/changes.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

/** A sentence for whoever sent it, and nothing that only the log should know. */
const isPlain = (error: unknown): error is Error => error instanceof Error && error.name === "Error" && !("code" in error) && !("severity" in error) && !isBusy(error) && !isLost(error);

/** What a program changes, one thing at a time, with JSON. No numbers are in the answers, because a key for changing something need not read any. */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const name = (await params).name, change = changeByName(name);
  // A key for sending from before keys had rights goes on changing what it could then.
  const door = await forKey(request, change?.right ?? "manage", { may: ({ old, rights }) => old && rights.includes("send") && (!change || BEFORE.includes(change)) }); if (door instanceof Response) return door;
  const { site, opened } = door;
  if (!limits.spend.allow(limitKey(site))) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  if (!change) return json({ error: "There is no such change.", changes: changes.map(({ name, description, input }) => ({ name, description, fields: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const text = await readBody(request, 64_000);
  if (text === null) return json({ error: "The body is larger than 64 kB." }, 413);
  return inLine("short", site, async () => {
    const now = await standing(site.workspace_id);
    if (!now.reports) return json({ error: lockedText(now) }, 402);
    const body = parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "The body must be one JSON object." }, 400);
    try { return json(await runChange(change, site, body, { kind: "key", id: opened.id, name: opened.name })); }
    catch (error) { if (!isPlain(error)) throw error; return json({ error: error.message }, 400); }
  });
}
