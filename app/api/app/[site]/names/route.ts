import { can } from "@/lib/auth/roles.ts";
import { lookWhileWatched, namesShown } from "@/lib/domain/shown.ts";
import { forMember } from "../../access.ts";

/** What the tab "Custom domain" asks for every ten seconds while a name is on its way. When whoever can change something there watches, we look right then. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  if (can(member.role, "share")) await lookWhileWatched(site.id);
  return namesShown(site);
}, { locked: "fine" });
