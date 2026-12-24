import { forKey, json, parse, preflight, readBody } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { BEFORE, changeByName, changes, runChange } from "@/lib/reports/changes.ts";
import { didYouMean } from "@/lib/reports/wrong.ts";

/** What a program changes, one thing at a time, with JSON. No numbers are in the answers, because a key for changing something need not read any. */
export const POST = (request: Request, { params }: { params: Promise<{ name: string }> }) => forProgram(request, async known => {
  const { name } = await params, change = changeByName(name), names = changes.map(({ name }) => name);
  // A key for sending from before keys had rights goes on changing what it could then.
  const door = await forKey(request, change?.right ?? "manage", { known, may: ({ old, rights }) => !change || (old && rights.includes("send") && BEFORE.includes(change)) }); if (door instanceof Response) return door;
  const { site, opened } = door;
  if (!change) return json({ error: `There is no such change.${didYouMean(name, names)}`, code: "unknown_name", known: names, changes: changes.map(({ name, description, input }) => ({ name, description, fields: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const text = await readBody(request, 64_000);
  if (text === null) return json({ error: "The body is larger than 64 kB.", code: "too_large" }, 413);
  return inLine("short", site, async () => {
    const locked = await lockedOut(site.workspace_id); if (locked) return locked;
    const body = parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "The body must be one JSON object.", code: "not_json" }, 400);
    return json(await runChange(change, site, body, { kind: "key", id: opened.id, name: opened.name }));
  });
});
export const OPTIONS = preflight;
