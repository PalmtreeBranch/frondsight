import { forMember } from "@/app/api/app/access.ts";
import { json, readBody } from "@/lib/api/http.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { takePiece } from "@/lib/history/store.ts";
import { inLine } from "@/lib/ingest/lines.ts";

/** Longer than any piece that our page cuts, in characters of up to four bytes. */
const MOST = 4_000_000;

/** One piece of a file with history, as sums by day. One that is there already is fine, so a page that heard nothing sends it again. */
export async function PUT(request: Request, { params }: { params: Promise<{ site: string; id: string; n: string }> }): Promise<Response> {
  // The cookie is not enough to store something: it has to be our own page that asks.
  if (!["same-origin", null].includes(request.headers.get("sec-fetch-site")) || request.headers.get("content-type") !== "text/csv") return json({ error: "Only the page of the imports can send this." }, 403);
  const { id, n } = await params;
  return forMember(params, async site => {
    const text = await readBody(request, MOST);
    if (text === null) return json({ error: "This piece is too large." }, 413);
    return inLine("long", site, async () => {
      // What is wrong with a piece is said in plain words. Anything of the database stays in the log.
      try { await takePiece(site, /^\d{1,9}$/.test(id) ? Number(id) : 0, /^\d{1,5}$/.test(n) ? Number(n) : -1, text); }
      catch (error) { if (error instanceof Error && !isBusy(error) && !(error instanceof TypeError) && !("code" in error) && !("severity" in error)) return json({ error: error.message }, 422); throw error; }
      return json({ ok: true });
    });
  }, { right: "share", free: true });
}
