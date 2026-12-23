import { redirect } from "next/navigation";
import { sitesFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
export default async function Home() {
  const sites = await sitesFor((await requireMember()).id);
  for (const site of sites) if ((await standing(site.workspace_id)).reports) redirect(`/${site.id}`);
  redirect(sites.length ? `/workspace/${sites[0].workspace_id}` : "/new");
}
