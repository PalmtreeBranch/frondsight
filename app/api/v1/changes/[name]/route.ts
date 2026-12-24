import { forKey, json, noRight, parse, preflight, readBody } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { everyChange } from "@/lib/reports/all.ts";
import { BEFORE, changeByName, runChange } from "@/lib/reports/changes.ts";
import { byOf, placeChangeBy, placeOf } from "@/lib/reports/manage.ts";
import { didYouMean } from "@/lib/reports/wrong.ts";

/** What a program changes, one thing at a time, with JSON. No numbers are in the answers, because a key for changing something need not read any. */
export const POST = (request: Request, { params }: { params: Promise<{ name: string }> }) => forProgram(request, async known => {
  const { name } = await params, whole = placeChangeBy(name);
  if (whole) {
    if (!known.rights.includes(whole.right)) return json({ error: noRight(known, whole.right), code: "no_right" }, 403);
    const locked = whole.evenLocked ? null : await lockedOut(known.workspaceId); if (locked) return locked;
    const body = await bodyOf(request); return body instanceof Response ? body : json(await runChange(whole, await placeOf(known), body, byOf(known), known.rights));
  }
  const change = changeByName(name), all = everyChange(), names = all.map(({ name }) => name);
  if (!change) return json({ error: `There is no such change.${didYouMean(name, names)}`, code: "unknown_name", known: names, changes: all.map(({ name, description, input }) => ({ name, description, fields: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  // A key for sending from before keys had rights goes on changing what it could then.
  const door = await forKey(request, change.right, { known, may: ({ old, rights }) => old && rights.includes("send") && BEFORE.includes(change) }); if (door instanceof Response) return door;
  const { site, opened } = door;
  const body = await bodyOf(request); if (body instanceof Response) return body;
  return inLine("short", site, async () => {
    const locked = change.evenLocked ? null : await lockedOut(site.workspace_id); if (locked) return locked;
    return json(await runChange(change, site, body, byOf(opened), opened.rights));
  });
});
async function bodyOf(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await readBody(request, 64_000);
  if (text === null) return json({ error: "The body is larger than 64 kB.", code: "too_large" }, 413);
  const body = parse(text);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : json({ error: "The body must be one JSON object.", code: "not_json" }, 400);
}
export const OPTIONS = preflight;
