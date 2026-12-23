import { isUuid, one, pool, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById, type Site } from "../core/sites.ts";
import type { Workspace } from "../workspace/workspaces.ts";
import { can, onlyFor, type Right, type Role } from "./roles.ts";
import type { Member } from "./session.ts";

/**
 * Who may do what. The role is asked from the database every time, because it can be gone a second later. Nothing in here
 * tells somebody whether a site or a workspace exists that is not theirs: that reads the same as one that never was.
 */

export type { Role } from "./roles.ts";
/** What somebody is in a workspace. `all`: they are in for every site of it, also for those to come. Otherwise nothing of the workspace itself is theirs to see or to change. */
export interface Seat { role: Role; all: boolean }
/** A member, with the place they have in the workspace at hand. */
export interface Insider extends Member, Seat {}

/**
 * Whether a place in a workspace reaches a site. Every question that leads from somebody to a site has this in it, and always
 * together with the workspace: `p` is the place and `s` the site. No list means every site, and an id in a list opens nothing by itself.
 */
export const REACHES = "(p.only_sites is null or s.id = any(p.only_sites))";

/** A site of one of their workspaces. The place comes first, so a stranger causes the same question for every id. */
export async function siteFor(memberId: string, siteId: string, fresh = false): Promise<(Seat & { site: Site }) | undefined> {
  if (typeof siteId !== "string") return undefined;
  const place = await one<Seat>(`select p.role, p.only_sites is null as "all" from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id where s.id = $1 and p.member_id = $2 and ${REACHES}`, [siteId, memberId]);
  const site = place && (await siteById(siteId, fresh));
  return site && { site, ...place };
}
/**
 * Asks once more whether somebody may do this to a site, first in the transaction that stores what goes on without them: a link,
 * an address for messages, their account at Google. It holds the workspace, as every change of its people does. So whoever takes
 * them out at that moment either finds it there, or was first and this is refused. A key needs none of it, see siteForKey.
 */
export async function stillMay(db: Queryable, siteId: string, memberId: string, needed: Right): Promise<void> {
  const [home] = (await db.query("select workspace_id as id from frondsight.sites where id = $1", [siteId])).rows;
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [home?.id]);
  const [place] = (await db.query(`select p.role from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id where s.id = $1 and p.member_id = $2 and ${REACHES}`, [siteId, memberId])).rows;
  if (!place) throw new Error("This site no longer exists.");
  if (!can(place.role, needed)) throw new Error(await refusedText(home.id, needed, db));
}

export interface SiteEntry extends Seat { id: string; name: string; hostnames: string[]; timezone: string; currency: string; created_at: Date; workspace_id: string; workspace: string; /** When its picture was fetched, which makes its address a new one. Null for a site without. */ icon: number | null }
/** The ids of sites as somebody put them in order, see orderSites. Whatever else stands there is no order. */
const ORDER = "(select case when jsonb_typeof(prefs->'order') = 'array' then array(select jsonb_array_elements_text(prefs->'order')) end from frondsight.members where id = $1)";
/** All they may open, in the order they gave them. What came since stands at the end, the oldest first. */
export const sitesFor = (memberId: string) => sql<SiteEntry>(`select s.id, s.name, s.hostnames, s.timezone, s.currency, s.created_at, s.workspace_id, w.name as workspace, p.role, p.only_sites is null as "all",
    (select extract(epoch from i.asked_at)::float8 from frondsight.site_icons i where i.site_id = s.id and i.host = s.hostnames[1] and i.type is not null) as icon from frondsight.workspace_members p
  join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id where p.member_id = $1 and ${REACHES} and w.closed_at is null and s.closed_at is null order by array_position(${ORDER}, s.id), s.created_at, s.id`, [memberId]);

export async function workspaceFor(memberId: string, workspaceId: string): Promise<(Seat & { workspace: Workspace }) | undefined> {
  if (!isUuid(workspaceId)) return undefined;
  const row = await one<Workspace & Seat>(`select w.*, p.role, p.only_sites is null as "all" from frondsight.workspaces w join frondsight.workspace_members p on p.workspace_id = w.id where w.id = $1 and p.member_id = $2 and w.closed_at is null`, [workspaceId, memberId]);
  if (!row) return undefined;
  const { role, all, ...workspace } = row;
  return { workspace, role, all };
}

/** All they are in, the oldest first, each with how many of its sites they may open. */
export const workspacesFor = (memberId: string) => sql<Workspace & Seat & { sites: number }>(`select w.*, p.role, p.only_sites is null as "all", (select count(*) from frondsight.sites s where s.workspace_id = w.id and ${REACHES} and s.closed_at is null) as sites
  from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = $1 and w.closed_at is null order by w.created_at, w.id`, [memberId]);

/**
 * Takes sites that are about to be deleted out of every list, in the transaction that deletes them. A list with nothing left in
 * it must never come to mean every site: somebody keeps the last id and sees no site, which an admin sees in the list of
 * people, and an invitation, a key or a connected app ends. Holds the workspaces first, like every change to their people.
 */
export async function outOfLists(db: Queryable, sites: string[]): Promise<void> {
  await db.query("select 1 from frondsight.workspaces where id in (select workspace_id from frondsight.sites where id = any($1)) order by id for no key update", [sites]);
  const rest = (list: string) => `array(select id from unnest(${list}) as id where id <> all($1))`;
  await db.query(`update frondsight.workspace_members set only_sites = coalesce(nullif(${rest("only_sites")}, '{}'), only_sites[1:1]) where only_sites && $1`, [sites]);
  for (const [table, list] of [["invitations", "only_sites"], ["api_keys", "sites"], ["oauth_grants", "sites"]]) {
    await db.query(`delete from frondsight.${table} where ${list} && $1 and ${list} <@ $1`, [sites]);
    await db.query(`update frondsight.${table} set ${list} = ${rest(list)} where ${list} && $1`, [sites]);
  }
}

/** Who adds a site is who runs sites, and is in for every one of them. Somebody who is in for some would not see the new one. */
export const mayAddSite = ({ role, all }: Seat): boolean => all && can(role, "manage");
export const ADDS = "Only an editor or an admin who is in for every site can add one.";
/** On an install of one's own an address can lead to the machines beside it, and only an admin names such a one. A service asks nobody but the internet, whoever wants it. */
export const staysOutside = ({ role }: Seat): true | undefined => (!hosted() && !can(role, "plan")) || undefined;
/** On an install of one's own the settings of the server name the databases of all its sites, so choosing one is for whoever is in for every site. */
export const CONNECTS = "Only an editor or an admin who is in for every site can connect a database here.";

/** Who may get something about a site: everybody who may open it, whoever is in longest first. Asked when something is sent, not when somebody was chosen, because a place can be gone since. */
export const readersOf = async (siteId: string, db: Queryable = pool()): Promise<{ id: string; email: string }[]> => (await db.query(`select m.id, m.email from frondsight.sites s join frondsight.workspace_members p on p.workspace_id = s.workspace_id join frondsight.members m on m.id = p.member_id
  where s.id = $1 and ${REACHES} order by p.created_at, m.email`, [siteId])).rows;

/**
 * Whoever a workspace belongs to: the one who is written down, as long as they are an admin there, or else whoever has been an
 * admin the longest. Undefined for one without any admin. `without` is somebody who does not count, because they go.
 */
export const ownerOf = async (workspaceId: string, db: Queryable = pool(), without: string | null = null): Promise<{ id: string; email: string } | undefined> => (await db.query(`select m.id, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id join frondsight.workspaces w on w.id = p.workspace_id
  where p.workspace_id = $1 and p.role = 'admin' and p.member_id is distinct from $2::uuid order by p.member_id is not distinct from w.owner_id desc, p.created_at, m.email limit 1`, [workspaceId, without])).rows[0];
/** Whom to ask who may not do something: the owner alone, because somebody who is in for one site need not learn who else works there. */
export const whomToAsk = async (workspaceId: string, db?: Queryable): Promise<string> => { const owner = await ownerOf(workspaceId, db); return owner ? ` Ask ${owner.email}.` : ""; };
/** What an action, a route and a page say to somebody whose role does not reach this far. */
export const refusedText = async (workspaceId: string, right: Right, db?: Queryable): Promise<string> => `${onlyFor(right)}${await whomToAsk(workspaceId, db)}`;
