import { endSearch } from "../search/connection.ts";
import { mayAddSite, ownerOf, refusedText, sitesFor, workspaceFor, type Role } from "../auth/rights.ts";
import { can, isRole, type Right } from "../auth/roles.ts";
import { isUuid, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetSite } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import { checkWorkspaceName } from "../workspace/workspaces.ts";
import { mustBeHosted } from "./links.ts";

/**
 * The people of a workspace. Every change holds the row of the workspace first and looks at the roles after that, so two at
 * once happen one after the other, and at least one admin always stays. All of it also works while a workspace is locked.
 */

export interface Person { id: string; email: string; role: Role; since: Date }
/** The longest there is first. */
export const peopleOf = (workspaceId: string) => sql<Person>("select m.id, m.email, p.role, p.created_at as since from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at, m.email", [workspaceId]);
export interface MadeKey { id: string; name: string; kind: "read" | "write"; prefix: string; site_id: string; site: string; made_by: string | null }
/** The keys of all sites of a workspace. They go on working when whoever made them goes, because servers use them, so the question before that names them. */
export const keysOf = (workspaceId: string) => sql<MadeKey>("select k.id, k.name, k.kind, k.prefix, k.site_id, s.name as site, k.created_by as made_by from frondsight.api_keys k join frondsight.sites s on s.id = k.site_id where s.workspace_id = $1 and s.closed_at is null order by s.created_at, s.id, k.created_at", [workspaceId]);

/** Where somebody goes who has just come into a workspace or made one: to its first site, to adding one, or to what the workspace says about itself. "/" would open the first one they are in. */
export async function wayIn(memberId: string, workspaceId: string): Promise<string> {
  const found = await workspaceFor(memberId, workspaceId);
  if (!found) return "/";
  const { workspace: { id } } = found, open = (await standing(id)).reports, site = open && (await sitesFor(memberId)).find(site => site.workspace_id === id);
  return site ? `/${site.id}` : open && mayAddSite(found) ? `/new?workspace=${id}` : `/workspace/${id}`;
}

export interface Place { id: string; name: string; role: Role }
/**
 * Holds the workspace for a change by one of its people, and gives back their place in it. Never `for update`: every event that
 * is counted needs the row. The role is asked once more after the wait, and a stranger holds nothing. Use the id that comes
 * back, because the same id can be written in more than one way.
 */
export async function hold(db: Queryable, workspaceId: unknown, memberId: string, needed?: Right): Promise<Place> {
  const mine = "exists (select 1 from frondsight.workspace_members p where p.workspace_id = w.id and p.member_id = $2)";
  const held = isUuid(workspaceId) && (await db.query(`select 1 from frondsight.workspaces w where w.id = $1 and w.closed_at is null and ${mine} for no key update`, [workspaceId, memberId])).rows.length;
  const [place] = held ? (await db.query("select w.id, w.name, p.role from frondsight.workspaces w join frondsight.workspace_members p on p.workspace_id = w.id where w.id = $1 and p.member_id = $2", [workspaceId, memberId])).rows : [];
  if (!place) throw new Error("This workspace no longer exists.");
  if (needed && !can(place.role, needed)) throw new Error(await refusedText(place.id, needed, db));
  return place;
}
/** Holds somebody's own account, and gives back its address. It always comes before a workspace, or two tabs of one person could each wait for the other. */
export async function holdMe(db: Queryable, memberId: string): Promise<string> {
  const [me] = (await db.query("select email from frondsight.members where id = $1 for no key update", [memberId])).rows;
  if (!me) throw new Error("Sign in again.");
  return me.email;
}
/** Holds an account and every workspace it is in, in the order of their ids, for what changes something in all of them. */
export async function holdMine(db: Queryable, memberId: string): Promise<{ email: string; workspaces: string[] }> {
  const email = await holdMe(db, memberId), places = "select workspace_id from frondsight.workspace_members where member_id = $1";
  await db.query(`select 1 from frondsight.workspaces where id in (${places}) order by id for no key update`, [memberId]);
  // Asked again, because somebody can have removed them from one while this waited.
  return { email, workspaces: (await db.query(places, [memberId])).rows.map(row => row.workspace_id) };
}

const personIn = async (db: Queryable, place: Place, id: unknown): Promise<{ id: string; email: string } | undefined> => (isUuid(id) ? (await db.query("select m.id, m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = $2", [place.id, id])).rows[0] : undefined);
/** Nobody changes their own role, and whoever changes one is an admin, so one always stays. The invitations of somebody who is no admin any more end with it, and come back here by address. `role` is empty when they were taken out in the meantime. */
export async function changeRole(memberId: string, workspaceId: string, id: string, role: Role): Promise<{ role: Role | null; withdrawn: string[] }> {
  return tx(async db => {
    const place = await hold(db, workspaceId, memberId, "people"), person = await personIn(db, place, id), next = isRole(role) ? role : "viewer";
    if (person?.id === memberId) throw new Error("Another admin has to change your role.");
    if (!person) return { role: null, withdrawn: [] };
    await db.query("update frondsight.workspace_members set role = $3 where workspace_id = $1 and member_id = $2", [place.id, person.id, next]);
    const withdrawn = can(next, "people") ? [] : (await db.query("delete from frondsight.invitations where workspace_id = $1 and invited_by = $2 returning email", [place.id, person.id])).rows;
    return { role: next, withdrawn: withdrawn.map(row => row.email) };
  });
}

/** Takes an address off the messages of all sites of these workspaces, or puts another one in its place. Gives back the sites it changed, for `forgetSite` once that is stored. */
export const swapAddress = async (db: Queryable, workspaces: string[], email: string, next: string | null = null): Promise<string[]> => (await db.query(
  `update frondsight.sites set alert_emails = case when $3::text is null or $3 = any(alert_emails) then array_remove(alert_emails, $2) else array_replace(alert_emails, $2, $3) end
   where workspace_id = any($1::uuid[]) and $2 = any(alert_emails) returning id`, [workspaces, email, next])).rows.map(row => row.id);
/** Keys ask each time what their maker may do, so those that go on working need one who is still there. */
const handOver = (db: Queryable, workspaceId: string, from: string, to: string | undefined) => db.query("update frondsight.api_keys k set created_by = $3 where created_by = $2 and (workspace_id = $1 or site_id in (select id from frondsight.sites where workspace_id = $1))", [workspaceId, from, to ?? null]);
/** Ends a place in a workspace, and with it the person's connections there. The invitations they sent end too, and one that is still open for their own address, which would be a way back in. */
async function endPlace(db: Queryable, place: Place, person: { id: string; email: string }): Promise<{ withdrawn: string[]; sites: string[] }> {
  const withdrawn = (await db.query("delete from frondsight.invitations where workspace_id = $1 and (invited_by = $2 or email = $3) returning email", [place.id, person.id, person.email])).rows.map(row => row.email);
  // A connection to Search Console stands on the Google account of whoever made it, so it goes with them.
  await endSearch(db, { member: person.id, workspace: place.id });
  await db.query("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [place.id, person.id]);
  return { withdrawn, sites: await swapAddress(db, [place.id], person.email) };
}
/** Takes somebody else out. When hosted they keep their account, because it can be in other workspaces. Elsewhere there is one team, so the account goes. It is no error when somebody else was faster. */
export async function removePerson(memberId: string, workspaceId: string, id: string): Promise<{ withdrawn: string[] }> {
  const { withdrawn, sites } = await tx(async db => {
    const place = await hold(db, workspaceId, memberId, "people"), person = await personIn(db, place, id);
    if (person?.id === memberId) throw new Error("You cannot remove yourself.");
    if (person) await handOver(db, place.id, person.id, memberId);
    if (person && hosted()) return endPlace(db, place, person);
    if (person) { await endSearch(db, { member: person.id }); await db.query("delete from frondsight.members where id = $1", [person.id]); }
    return { withdrawn: [], sites: [] };
  });
  sites.forEach(forgetSite);
  return { withdrawn };
}

/** An admin whose place nobody could take. `p` is the place that is looked at. */
export const ONLY_ADMIN = "(p.role = 'admin' and not exists (select 1 from frondsight.workspace_members o where o.workspace_id = p.workspace_id and o.role = 'admin' and o.member_id <> p.member_id))";
export const onlyAdmin = (names: string[]) => new Error(`You are the only admin of ${new Intl.ListFormat("en-GB").format(names.map(name => `“${name}”`))}. Make somebody else an admin there, or delete the workspace first.`);
export async function leave(memberId: string, workspaceId: string): Promise<{ workspace: string }> {
  mustBeHosted();
  const { name, sites } = await tx(async db => {
    const place = await hold(db, workspaceId, memberId), [me] = (await db.query(`select m.id, m.email, ${ONLY_ADMIN} as stays from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = $2`, [place.id, memberId])).rows;
    if (me.stays) throw onlyAdmin([place.name]);
    const { sites } = await endPlace(db, place, me);
    await handOver(db, place.id, me.id, (await ownerOf(place.id, db))?.id);
    return { name: place.name, sites };
  });
  sites.forEach(forgetSite);
  return { workspace: name };
}

export async function rename(memberId: string, workspaceId: string, name: unknown): Promise<{ name: string }> {
  mustBeHosted();
  const given = checkWorkspaceName(name);
  await tx(async db => db.query("update frondsight.workspaces set name = $2 where id = $1", [(await hold(db, workspaceId, memberId, "plan")).id, given]));
  return { name: given };
}

/** What a session is made of. */
export interface Signed { id: string; session_epoch: number }
/** For an address that nobody signs in with yet. Of two at once the second one waits here, and finds the first. */
export async function newMember(db: Queryable, email: string, passwordHash: string): Promise<Signed> {
  const [member] = (await db.query("insert into frondsight.members (email, password_hash) values ($1, $2) on conflict do nothing returning id, session_epoch", [email, passwordHash])).rows;
  if (!member) throw hasAccount(email);
  return member;
}
/** Only for whoever has shown with a link that the address is theirs. */
export const hasAccount = (email: string) => new Error(`There is an account for ${email} already. Sign in with its password.`);
