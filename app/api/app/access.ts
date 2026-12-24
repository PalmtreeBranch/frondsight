import { json } from "@/lib/api/http.ts";
import { refusedText, siteFor, type Insider } from "@/lib/auth/rights.ts";
import { can, type Right } from "@/lib/auth/roles.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { Busy, isBusy } from "@/lib/core/gate.ts";
import type { Site } from "@/lib/core/sites.ts";
import { whileWaited } from "@/lib/core/waits.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { busyText } from "@/lib/query/busy.ts";
import { SegmentGone } from "@/lib/segments.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

/** `free` does not count towards the limit, for a number that every open tab asks for all the time. */
interface Options { locked?: "fine"; right?: Right; free?: boolean; /** For what is only read: it ends when whoever asked has gone. */ reader?: Request }

/** Reads for the dashboard itself. They need a member who may see the site, and never redirect. */
export async function forMember(params: Promise<{ site: string }>, work: (site: Site, member: Insider) => Promise<unknown>, options: Options = {}): Promise<Response> {
  const member = await currentMember();
  if (!member) return json({ error: "Sign in again." }, 401);
  const found = await siteFor(member.id, (await params).site);
  if (!found) return json({ error: "This site no longer exists." }, 404);
  const { site, role, all } = found;
  if (options.right && !can(role, options.right)) return json({ error: await refusedText(site.workspace_id, options.right) }, 403);
  try {
    const now = await standing(site.workspace_id);
    if (!now.reports && options.locked !== "fine") return json({ error: lockedText(now) }, 402);
    if (hosted() && !options.free && !limits.pages.allow(site.workspace_id)) throw new Busy();
    const run = () => work(site, { ...member, role, all }), result = await (options.reader ? whileWaited(options.reader.signal, run) : run());
    return result instanceof Response ? result : json(result);
  } catch (error) {
    // Nobody reads this answer any more.
    if (options.reader?.signal.aborted) return new Response(null, { status: 499 });
    if (isBusy(error)) return json({ error: error.message }, 503, { "retry-after": "10" });
    const said = busyText(error);
    if (said) return json({ error: said }, 422);
    if (error instanceof SegmentGone) return json({ error: error.message }, 410);
    console.error("[frondsight] read failed:", error); return json({ error: "The data could not be read." }, 500);
  }
}
