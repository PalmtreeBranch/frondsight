import { domainToUnicode } from "node:url";
import type { ReactNode } from "react";
import { linkReady } from "@/lib/accounts/signin.ts";
import { mayAddSite, sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import type { Member } from "@/lib/auth/session.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { FrameShell } from "./frame-shell";

/** The frame around the pages that belong to no site, with everything that is theirs. `workspace` is the id of the one that the page is about. */
export async function Frame({ member, workspace, children }: { member: Pick<Member, "id" | "email" | "password">; workspace?: string; children: ReactNode }) {
  const [workspaces, sites] = await Promise.all([workspacesFor(member.id), sitesFor(member.id)]);
  // Only what is shown goes to the browser. The row of a workspace also holds what the operator wrote down about it.
  const places = await Promise.all(workspaces.map(async ({ id, name, role, all }) => ({ id, name, adds: mayAddSite({ role, all }), role: ROLES[role].label, open: (await standing(id)).reports, sites: sites.filter(site => site.workspace_id === id).map(site => ({ id: site.id, name: site.name, icon: site.icon, hosts: site.hostnames.map(domainToUnicode) })) })));
  return <FrameShell email={member.email} password={member.password} mail={linkReady()} places={places} at={workspace}>{children}</FrameShell>;
}
