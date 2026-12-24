import { sessionText } from "@/lib/auth/session.ts";
import { beginSignIn } from "@/lib/search/connection.ts";
import { isSearchProblem } from "@/lib/search/google.ts";
import { forMember } from "../../../access.ts";

/** A link and not a form, because our pages let no form lead to another site. It only asks at Google, and nothing changes before the person agrees there. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const go = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
  try { return go(await beginSignIn(site.id, { member: member.id, session: await sessionText() })); } catch (error) { if (!isSearchProblem(error)) throw error; return go(`/${site.id}/sources?view=search&search=${error.why}`); }
}, { right: "share" });
