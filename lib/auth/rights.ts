import { isUuid, one, sql } from "../core/db.ts";
import { siteById, type Site, type SiteSurface } from "../core/sites.ts";
import type { Workspace } from "../workspace/workspaces.ts";
import { can, type Right, type Role } from "./roles.ts";
import type { Member } from "./session.ts";

/**
 * Who may do what. The role is asked from the database every time, because it can be gone a second later. Nothing in here
 * tells somebody whether a site or a workspace exists that is not theirs: that reads the same as one that never was.
 */

export { can, type Right, type Role };
/** A member, with the role they have in the workspace at hand. */
export interface Insider extends Member { role: Role }

/** A site of one of their workspaces. The role comes first, so a stranger causes the same question for every id. */
export async function siteFor(memberId: string, siteId: string, fresh = false): Promise<{ site: Site; role: Role } | undefined> {
  if (typeof siteId !== "string") return undefined;
  const place = await one<{ role: Role }>(
    `select p.role from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id
     where s.id = $1 and p.member_id = $2 and (p.only_sites is null or s.id = any(p.only_sites))`, [siteId, memberId]);
  const site = place && (await siteById(siteId, fresh));
  return site && { site, role: place.role };
}

export interface SiteEntry { id: string; name: string; hostnames: string[]; workspace_id: string; workspace: string; role: Role; surface: SiteSurface; product_group: string | null }
/** All they may open, the oldest first. */
export const sitesFor = (memberId: string) => sql<SiteEntry>(`select s.id, s.name, s.hostnames, s.workspace_id, w.name as workspace, p.role, s.surface, s.product_group from frondsight.workspace_members p
  join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id
  where p.member_id = $1 and w.closed_at is null and s.closed_at is null and (p.only_sites is null or s.id = any(p.only_sites)) order by s.created_at, s.id`, [memberId]);

export async function workspaceFor(memberId: string, workspaceId: string): Promise<{ workspace: Workspace; role: Role; only_sites: string[] | null } | undefined> {
  if (!isUuid(workspaceId)) return undefined;
  const row = await one<Workspace & { role: Role; only_sites: string[] | null }>("select w.*, p.role, p.only_sites from frondsight.workspaces w join frondsight.workspace_members p on p.workspace_id = w.id where w.id = $1 and p.member_id = $2 and w.closed_at is null", [workspaceId, memberId]);
  if (!row) return undefined;
  const { role, only_sites, ...workspace } = row;
  return { workspace, role, only_sites };
}

/** All they are in, the oldest first. */
export const workspacesFor = (memberId: string) => sql<Workspace & { role: Role; only_sites: string[] | null; sites: number }>(`select w.*, p.role, p.only_sites,
  (select count(*) from frondsight.sites s where s.workspace_id = w.id and s.closed_at is null and (p.only_sites is null or s.id = any(p.only_sites))) as sites
  from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = $1 and w.closed_at is null order by w.created_at, w.id`, [memberId]);
