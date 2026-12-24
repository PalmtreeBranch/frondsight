import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { inLine, isLost } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { addNote, type NoteInput } from "@/lib/notes/store.ts";
import { refusal } from "@/lib/usage/meter.ts";

const MOST = 100;
/** A sentence for whoever sent it, and nothing that only the log should know. */
const isPlain = (error: unknown): error is Error => error instanceof Error && error.name === "Error" && !("code" in error) && !("severity" in error) && !isBusy(error) && !isLost(error);

/** Notes from a build, a script or an assistant. One, or a list of up to 100. The same key again changes nothing. */
export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write", "notes");
  if (!site) return noKey("write", request);
  if (!limits.spend.allow(limitKey(site))) return json({ error: "Too many requests. Send several notes in one list." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 1_000_000);
  if (text === null) return json({ error: "The body is larger than 1 MB." }, 413);
  return inLine("short", site, async () => {
    const body = parse(text);
    if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
    const given: unknown[] = Array.isArray(body) ? body : [body];
    if (!given.length || given.length > MOST) return json({ error: `Send 1 to ${MOST} notes at a time.` }, 400);
    const no = await refusal(site, "key");
    if (no) return json({ error: no.text }, 402);
    const notes: { id: number | null; added: boolean }[] = [];
    for (const [index, one] of given.entries()) {
      // Whoever sends the list again after a mistake does no harm: what is there already is not written twice.
      try { const { note, added } = await addNote(site, (one && typeof one === "object" ? one : {}) as NoteInput, { kind: "key", id: "", name: "" }); notes.push({ id: note?.id ?? null, added }); }
      catch (error) { if (!isPlain(error)) throw error; return json({ error: error.message, ...(given.length > 1 ? { index } : {}), notes }, 400); }
    }
    return json({ notes });
  });
}
