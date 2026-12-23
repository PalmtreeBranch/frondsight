import { isUuid, one, pool, sql, type Queryable } from "../core/db.ts";
import { siteById, type Site } from "../core/sites.ts";
import type { Workspace } from "../workspace/workspaces.ts";
import { onlyFor, type Right, type Role } from "./roles.ts";
import type { Member } from "./session.ts";

/**
 * Who may do what. The role is asked from the database every time, because it can be gone a second later. Nothing in here
 * tells somebody whether a site or a workspace exists that is not theirs: that reads the same as one that never was.
 */

export type { Role } from "./roles.ts";
/** A member, with the role they have in the workspace at hand. */
export interface Insider extends Member { role: Role }

/** A site of one of their workspaces. The role comes first, so a stranger causes the same question for every id. */
export async function siteFor(memberId: string, siteId: string, fresh = false): Promise<{ site: Site; role: Role } | undefined> {
  if (typeof siteId !== "string") return undefined;
  const place = await one<{ role: Role }>("select p.role from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id where s.id = $1 and p.member_id = $2", [siteId, memberId]);
  const site = place && (await siteById(siteId, fresh));
  return site && { site, role: place.role };
}

export interface SiteEntry { id: string; name: string; hostnames: string[]; workspace_id: string; workspace: string; role: Role }
/** All they may open, the oldest first. */
export const sitesFor = (memberId: string) => sql<SiteEntry>(`select s.id, s.name, s.hostnames, s.workspace_id, w.name as workspace, p.role from frondsight.workspace_members p
  join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id where p.member_id = $1 and w.closed_at is null and s.closed_at is null order by s.created_at, s.id`, [memberId]);

export async function workspaceFor(memberId: string, workspaceId: string): Promise<{ workspace: Workspace; role: Role } | undefined> {
  if (!isUuid(workspaceId)) return undefined;
  const row = await one<Workspace & { role: Role }>("select w.*, p.role from frondsight.workspaces w join frondsight.workspace_members p on p.workspace_id = w.id where w.id = $1 and p.member_id = $2 and w.closed_at is null", [workspaceId, memberId]);
  if (!row) return undefined;
  const { role, ...workspace } = row;
  return { workspace, role };
}

/** All they are in, the oldest first. */
export const workspacesFor = (memberId: string) => sql<Workspace & { role: Role; sites: number }>(`select w.*, p.role, (select count(*) from frondsight.sites s where s.workspace_id = w.id and s.closed_at is null) as sites
  from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = $1 and w.closed_at is null order by w.created_at, w.id`, [memberId]);

/**
 * Whoever a workspace belongs to: the one who is written down, as long as they are an admin there, or else whoever has been an
 * admin the longest. Undefined for one without any admin.
 */
export const ownerOf = async (workspaceId: string, db: Queryable = pool()): Promise<{ id: string; email: string } | undefined> => (await db.query(`select m.id, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id join frondsight.workspaces w on w.id = p.workspace_id
  where p.workspace_id = $1 and p.role = 'admin' order by p.member_id is not distinct from w.owner_id desc, p.created_at, m.email limit 1`, [workspaceId])).rows[0];
/** Whom to ask who may not do something: the owner alone, because somebody who is in for one site need not learn who else works there. */
export const whomToAsk = async (workspaceId: string, db?: Queryable): Promise<string> => { const owner = await ownerOf(workspaceId, db); return owner ? ` Ask ${owner.email}.` : ""; };
/** What an action, a route and a page say to somebody whose role does not reach this far. */
export const refusedText = async (workspaceId: string, right: Right, db?: Queryable): Promise<string> => `${onlyFor(right)}${await whomToAsk(workspaceId, db)}`;
