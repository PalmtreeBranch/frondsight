import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { lockedText, standing } from "../workspace/standing.ts";
import { NOT_OFFERED, type Workspace } from "../workspace/workspaces.ts";
import { siteFor, workspaceFor, type Insider, type Role } from "./rights.ts";
import { can, needs, type Right } from "./roles.ts";
import { requireMember } from "./session.ts";

export * from "./rights.ts";

/**
 * The way in for actions. Next runs an action that is posted to any address of the app, also where the page says that there is
 * nothing, and the ids of actions stand in public scripts. So one of these is the first line of every action, inside `run()`.
 */

/** For everything that only one kind of install has. */
export function onlyHosted(): void { if (!hosted()) throw new Error(NOT_OFFERED); }
export function onlySelfHosted(): void { if (hosted()) throw new Error(NOT_OFFERED); }

/** What is needed is a right from roles.ts, or everything that an admin has. */
type Needed = Right | "admin";
async function enter(workspaceId: string, role: Role, needed?: Needed, options?: { locked?: "fine" }) {
  if (needed && !(needed === "admin" ? role === "admin" : can(role, needed))) throw new Error(needed !== "admin" && needs(needed) === "editor" ? "Only an editor or an admin can do this." : "Only an admin can do this.");
  if (options?.locked === "fine") return;
  const now = await standing(workspaceId);
  if (!now.reports) throw new Error(lockedText(now));
}

/** Throws text for the reader. `locked: "fine"` also lets a locked workspace in, never a closed one. */
export async function openSite(siteId: string, needed?: Needed, options?: { locked?: "fine" }): Promise<{ member: Insider; site: Site }> {
  const member = await requireMember(), found = await siteFor(member.id, siteId, true);
  if (!found) throw new Error("This site no longer exists.");
  await enter(found.site.workspace_id, found.role, needed, options);
  return { member: { ...member, role: found.role }, site: found.site };
}
export async function openWorkspace(workspaceId: string, needed?: Needed, options?: { locked?: "fine" }): Promise<{ member: Insider; workspace: Workspace }> {
  const member = await requireMember(), found = await workspaceFor(member.id, workspaceId);
  if (!found) throw new Error("This workspace no longer exists.");
  await enter(found.workspace.id, found.role, needed, options);
  return { member: { ...member, role: found.role }, workspace: found.workspace };
}
