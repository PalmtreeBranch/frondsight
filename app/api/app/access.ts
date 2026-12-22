import { currentMember } from "@/lib/auth/session.ts";
import { siteById, type Site } from "@/lib/core/sites.ts";
import { json } from "@/lib/api/http.ts";

/** Reads for the dashboard itself. They need a signed-in member and never redirect. */
export async function forMember(params: Promise<{ site: string }>, work: (site: Site) => Promise<unknown>): Promise<Response> {
  if (!(await currentMember())) return json({ error: "Sign in again." }, 401);
  const site = await siteById((await params).site);
  if (!site) return json({ error: "This site no longer exists." }, 404);
  try { return json(await work(site)); }
  catch (error) { console.error("[frondsight] read failed:", error); return json({ error: "The data could not be read." }, 500); }
}
