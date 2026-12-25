import { conversionsAsked, takeConversions } from "@/lib/ads/taking.ts";
import { forKey, json, noRight, preflight } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { withOthers } from "@/lib/auth/roles.ts";

/** The file that tells an ad account which clicks became customers. What there is to know about it stands in the header x-notes, because the file itself goes on to the platform as it is. */
export const GET = (request: Request) => forProgram(request, async known => {
  const door = await forKey(request, "export", { known }); if (door instanceof Response) return door;
  const { site, opened } = door, missing = withOthers(["export"]).find(right => !opened.rights.includes(right));
  if (missing) return json({ error: noRight(opened, missing), code: "no_right" }, 403);
  const locked = await lockedOut(site.workspace_id); if (locked) return locked;
  const settings = new URL(request.url).searchParams; settings.delete("site");
  const { name, type, text, signups, purchases, notes } = await takeConversions(site, conversionsAsked(site, settings));
  return new Response(text, { headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-conversions": String(signups + purchases), ...(notes.length ? { "x-notes": notes.join(" ").replace(/[^\x20-\x7e]/g, "") } : {}) } });
});
export const OPTIONS = preflight;
