import { json } from "@/lib/api/http.ts";
import { can, siteFor, type Insider, type Right } from "@/lib/auth/rights.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { Busy, isBusy } from "@/lib/core/gate.ts";
import type { Site } from "@/lib/core/sites.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

/** `free` does not count towards the limit, for a number that every open tab asks for all the time. */
interface Options { locked?: "fine"; role?: "admin"; right?: Right; free?: boolean }

/** Reads for the dashboard itself. They need a member who may see the site, and never redirect. */
export async function forMember(params: Promise<{ site: string }>, work: (site: Site, member: Insider) => Promise<unknown>, options: Options = {}): Promise<Response> {
  const member = await currentMember();
  if (!member) return json({ error: "Sign in again." }, 401);
  const found = await siteFor(member.id, (await params).site);
  if (!found) return json({ error: "This site no longer exists." }, 404);
  const { site, role } = found;
  if (options.role === "admin" && role !== "admin") return json({ error: "Only an admin can do this." }, 403);
  if (options.right && !can(role, options.right)) return json({ error: "You do not have permission to do this." }, 403);
  try {
    const now = await standing(site.workspace_id);
    if (!now.reports && options.locked !== "fine") return json({ error: lockedText(now) }, 402);
    if (hosted() && !options.free && !limits.pages.allow(site.workspace_id)) throw new Busy();
    const result = await work(site, { ...member, role });
    return result instanceof Response ? result : json(result);
  } catch (error) {
    if (isBusy(error)) return json({ error: error.message }, 503, { "retry-after": "10" });
    console.error("[frondsight] read failed:", error); return json({ error: "The data could not be read." }, 500);
  }
}
