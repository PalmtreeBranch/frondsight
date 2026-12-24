import { siteFor } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { currentMember, sessionText } from "@/lib/auth/session.ts";
import { finishSignIn } from "@/lib/search/connection.ts";
import { standing } from "@/lib/workspace/standing.ts";

/** Google sends people back to here, with a code that is good once. The browser is sent on at once, because every page could read it in this address. */
export async function GET(request: Request) {
  const member = await currentMember(), go = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
  if (!member) return go("/login");
  const { siteId, why } = await finishSignIn(new URL(request.url).searchParams, { member: member.id, session: await sessionText() }, async id => {
    const found = await siteFor(member.id, id);
    return found && can(found.role, "share") && (await standing(found.site.workspace_id)).reports ? found.site : null;
  });
  return go(siteId ? `/${siteId}/sources?view=search${why ? `&search=${why}` : ""}` : "/");
}
