import { forKey, json, noRight, preflight } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { withOthers } from "@/lib/auth/roles.ts";
import { rowsOf } from "@/lib/workspace/rows.ts";

/** A page of raw rows, one JSON object in a line. The header x-after says where the next page begins, and is missing on the last. */
export const GET = (request: Request, { params }: { params: Promise<{ table: string }> }) => forProgram(request, async known => {
  const door = await forKey(request, "export", { known }); if (door instanceof Response) return door;
  const { site, opened } = door, missing = withOthers(["export"]).find(right => !opened.rights.includes(right));
  if (missing) return json({ error: noRight(opened, missing), code: "no_right" }, 403);
  const locked = await lockedOut(site.workspace_id); if (locked) return locked;
  const settings = new URL(request.url).searchParams; settings.delete("site");
  const { lines, after, places } = await rowsOf(site, (await params).table, settings);
  return new Response(lines as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", ...(after ? { "x-after": after } : {}),
    // A header holds letters of one byte only.
    ...(places.length ? { "x-places-from": places.join("; ").replace(/[^\x20-\x7e]/g, "") } : {}) } });
});
export const OPTIONS = preflight;
