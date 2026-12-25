import { endSearch } from "../search/connection.ts";
import { prove } from "../auth/proof.ts";
import { mayAddSite, ownerOf, refusedText, siteFor, sitesFor, workspaceFor, type Role } from "../auth/rights.ts";
import { can, isRole, type Right } from "../auth/roles.ts";
import { isUuid, pool, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetSite } from "../core/sites.ts";
import { Wrong } from "../reports/wrong.ts";
import { supportEmail } from "../operator.ts";
import { forgetWidget } from "../share/widget.ts";
import { asksAbout, everywhere, reaches, sitesNext, type Left, type Reach } from "../workspace/beyond.ts";
import { leftIn, settle, type Settled } from "../workspace/left.ts";
import { writeToAdmins } from "../workspace/notices.ts";
import { standing } from "../workspace/standing.ts";
import { checkWorkspaceName } from "../workspace/workspaces.ts";
import { mustBeHosted } from "./links.ts";
import { afterAnswer, type Later } from "./mails.ts";

/**
 * The people of a workspace. Every change holds the row of the workspace first and looks at the roles after that, so two at
 * once happen one after the other, and at least one admin always stays. All of it also works while a workspace is locked.
 */

export interface Person { id: string; email: string; role: Role; /** Null for every site. The id of a site that is deleted can still stand here. */ sites: string[] | null; since: Date }
/** The longest there is first. */
export const peopleOf = (workspaceId: string) => sql<Person>("select m.id, m.email, p.role, p.only_sites as sites, p.created_at as since from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at, m.email", [workspaceId]);

/** The site that a path of ours begins with. */
export const siteIn = (path: string): string => { try { return decodeURIComponent(path.split(/[/?#]/)[1] ?? ""); } catch { return ""; } };
/**
 * Where somebody goes who has just come into a workspace or made one: to the page that their invitation opens, to its first
 * site, to adding one, or to what the workspace says about itself. "/" would open the first one they are in. `website` is the
 * one that they wrote down before they signed up, and it stands in the form when they add it.
 */
export async function wayIn(memberId: string, workspaceId: string, opens: string | null = null, website?: string): Promise<string> {
  const found = await workspaceFor(memberId, workspaceId);
  if (!found) return "/";
  const { workspace: { id } } = found, open = (await standing(id)).reports;
  if (open && opens && (await siteFor(memberId, siteIn(opens)))?.site.workspace_id === id) return opens;
  const site = open && (await sitesFor(memberId)).find(site => site.workspace_id === id);
  return site ? `/${site.id}` : open && mayAddSite(found) ? `/new?${new URLSearchParams({ workspace: id, ...(website ? { site: website } : {}) })}` : `/workspace/${id}`;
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
  if (!place) throw new Error(hosted() ? "This workspace no longer exists." : "Sign in again.");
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

interface Theirs extends Reach { id: string; email: string }
/** Somebody else was quicker, or they left. There is no place to change any more, and whoever wanted to change it has to know. */
const OUT = "This person no longer has access.";
const personIn = async (db: Queryable, place: { id: string }, id: unknown): Promise<Theirs | undefined> => (isUuid(id) ? (await db.query("select m.id, m.email, p.role, p.only_sites as sites from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = $2", [place.id, id])).rows[0] : undefined);
/** All sites of a workspace, the oldest first. One that is deleted can come back, so it still counts for who is in for it. */
const sitesOf = async (db: Queryable, workspaceId: string): Promise<{ id: string; open: boolean }[]> => (await db.query("select id, closed_at is null as open from frondsight.sites where workspace_id = $1 order by created_at, id", [workspaceId])).rows;
/**
 * The sites that somebody is let in for, out of what a browser sent. Null is every site, and only null: whatever else is no list
 * of open sites of this very workspace is refused. An id of somebody else's site reads like one that never was.
 */
export async function sitesFrom(db: Queryable, workspaceId: string, role: Role, chosen: unknown, before: string[] | null = null): Promise<string[] | null> {
  if (everywhere(role) || chosen === null) return null;
  const all = await sitesOf(db, workspaceId), open = all.filter(site => site.open).map(site => site.id), ids = Array.isArray(chosen) ? chosen : [];
  if (!ids.length) throw new Error("Tick at least one site.");
  if (!ids.every(id => open.includes(id))) throw new Error("One of these sites no longer exists. Load the page again.");
  return sitesNext(before && before.filter(id => all.some(site => site.id === id)), ids, open);
}

/** What the owner is called where nobody needs the name of the workspace: an install of one's own has only one, and does not use the word. */
const calledHere = (place: Place) => (hosted() ? place.name : "this install");
/** What everybody else reads who wants to do something to the owner. Whoever runs the server can do it by hand, also when the owner is long gone. */
async function ownsText(place: Place, email: string, db: Queryable, memberId: string): Promise<string> {
  const support = supportEmail(), [me] = hosted() ? [] : (await db.query("select email from frondsight.members where id = $1", [memberId])).rows;
  return `${email} owns ${calledHere(place)} and is the only one who can hand it over.${me ? ` If they are gone, make yourself the owner on the server: node scripts/frondsight.ts owner ${me.email}` : support ? ` If they are gone, write to ${support}.` : ""}`;
}
/** Refuses a change to somebody else when they own the workspace. */
async function notTheOwner(db: Queryable, place: Place, person: Theirs, memberId: string): Promise<void> { if ((await ownerOf(place.id, db))?.id === person.id) throw new Error(await ownsText(place, person.email, db, memberId)); }

/** Takes an address off the messages of these sites, or puts another one in its place: of all sites of some workspaces, or only of `among`. Gives back the sites it changed, for `forgetSite` once that is stored. */
export const swapAddress = async (db: Queryable, workspaces: string[], email: string, next: string | null = null, among: string[] | null = null): Promise<string[]> => (await db.query(
  `update frondsight.sites set alert_emails = case when $3::text is null or $3 = any(alert_emails) then array_remove(alert_emails, $2) else array_replace(alert_emails, $2, $3) end
   where workspace_id = any($1::uuid[]) and $2 = any(alert_emails) and ($4::text[] is null or id = any($4)) returning id`, [workspaces, email, next, among])).rows.map(row => row.id);
/**
 * Ends what comes to somebody about sites that they lose: mails, alerts that name them, and their phones. An alert with nobody
 * left in it keeps its empty list, because without one it would go to everybody. Gives back the sites it changed, for `forgetSite`.
 */
async function endMessages(db: Queryable, workspaceId: string, person: { id: string; email: string }, sites: string[]): Promise<string[]> {
  await db.query(`update frondsight.alert_rules set to_whom = to_whom || jsonb_strip_nulls(jsonb_build_object('members', (to_whom->'members') - $2::text, 'phones', (to_whom->'phones') - $2::text))
    where site_id = any($1) and ((to_whom->'members') ? $2::text or (to_whom->'phones') ? $2::text)`, [sites, person.id]);
  return swapAddress(db, [workspaceId], person.email, null, sites);
}
/** Once it is stored: nothing of this process goes on showing what is over. */
function forget({ sites, ended }: { sites: string[]; ended: Left[] }): void { sites.forEach(forgetSite); for (const { id, kind } of ended) if (kind === "widget") forgetWidget(id); }
/** What a browser sent of the things that go on. */
const keeping = (keep: unknown) => { const ids: unknown[] = Array.isArray(keep) ? keep : []; return ({ id }: Left) => ids.includes(id); };

/** `withdrawn`: whose invitations ended with it. `ended`: what of theirs is over. */
export interface Changed { role: Role; withdrawn: string[]; ended: { id: string; name: string }[]; /** What only a program is told: whom it was about, and what goes on. */ told?: { email: string; sites: string[] | null; kept: string[] } }
/** A program with a key, in place of an admin at a screen. It looks after viewers and editors. `keep`: whether all that is past their reach goes on, or none of it. With `dry` everything is done and taken back again, so the answer is what would really happen. */
export interface Program { dry: boolean; keep: boolean }
export const NOBODY = "Nobody here has that id. list_people gives the ids there are.";
/** Whoever made the key is an admin as well, so it cannot be turned against them either. */
function forProgram(person: Theirs | undefined): void {
  if (!person) throw new Wrong("not_found", NOBODY, { field: "id" });
  if (can(person.role, "people")) throw new Wrong("no_right", "A key changes and removes viewers and editors. Somebody has to do this for an admin in the app.", { field: "id" });
}
const BACK = new Error("This was only tried.");
/** A transaction that leaves nothing behind when it is only tried. */
async function tried<T>(dry: boolean, work: (db: Queryable) => Promise<T>): Promise<T> {
  let made: T;
  try { return await tx(async db => { made = await work(db); if (dry) throw BACK; return made; }); } catch (error) { if (error === BACK) return made!; throw error; }
}
/**
 * Gives somebody else another role, or other sites. It counts at once. Nobody changes their own place, and whoever changes one is
 * an admin, so one always stays. `sites` is null for every site. `keep`: what goes on of the things that are past their reach
 * from now on, in the name of whoever does this. The rest of those ends.
 */
export async function changePlace(memberId: string, workspaceId: string, id: string, wanted: { role: unknown; sites: unknown; keep?: unknown }, program?: Program): Promise<Changed> {
  const { role, withdrawn, ended, sites, told } = await tried(program?.dry === true, async db => {
    const place = await hold(db, workspaceId, memberId, "people"), person = await personIn(db, place, id); if (program) forProgram(person);
    // A program can leave out what stays as it is.
    const role = isRole(wanted.role) ? wanted.role : program && person ? person.role : "viewer", same = program && wanted.sites === undefined;
    if (person?.id === memberId) throw new Error((await ownerOf(place.id, db))?.id === memberId ? `You own ${calledHere(place)}, and nobody can change the role of its owner. Make another admin the owner first.` : "Another admin has to change your role.");
    if (!person) throw new Error(OUT);
    await notTheOwner(db, place, person, memberId);
    const next: Reach = { role, sites: same ? person.sites : await sitesFrom(db, place.id, role, wanted.sites, person.sites) }, lost = (await sitesOf(db, place.id)).map(site => site.id).filter(id => reaches(person, id) && !reaches(next, id));
    const { ended, kept } = await settle(db, place.id, person.id, { before: person, next, keep: program ? () => program.keep : keeping(wanted.keep), to: memberId });
    await db.query("update frondsight.workspace_members set role = $3, only_sites = $4 where workspace_id = $1 and member_id = $2", [place.id, person.id, role, next.sites]);
    const withdrawn = can(role, "people") ? [] : (await db.query("delete from frondsight.invitations where workspace_id = $1 and invited_by = $2 returning email", [place.id, person.id])).rows;
    if (lost.length) await endSearch(db, { member: person.id, of: lost });
    return { role, withdrawn: withdrawn.map(row => row.email), ended, told: { email: person.email, sites: next.sites, kept: kept.map(({ name }) => name) }, sites: lost.length ? await endMessages(db, place.id, person, lost) : [] };
  });
  if (!program?.dry) forget({ sites, ended });
  return { role, withdrawn, ended: ended.map(({ id, name }) => ({ id, name })), ...(program ? { told } : {}) };
}

/** Ends a place in a workspace, and with it what comes to this person from there. The invitations they sent end too, and one that is still open for their own address, which would be a way back in. */
async function endPlace(db: Queryable, place: { id: string }, person: { id: string; email: string }): Promise<{ withdrawn: string[]; sites: string[] }> {
  const sites = (await sitesOf(db, place.id)).map(site => site.id), withdrawn = (await db.query("delete from frondsight.invitations where workspace_id = $1 and (invited_by = $2 or email = $3) returning email", [place.id, person.id, person.email])).rows.map(row => row.email);
  // A connection to Search Console stands on the Google account of whoever made it, so it goes with them.
  await endSearch(db, { member: person.id, of: sites });
  await db.query("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [place.id, person.id]);
  return { withdrawn, sites: await endMessages(db, place.id, person, sites) };
}
/**
 * Takes somebody else out. What they made ends as well, apart from what stands in `keep`, which goes on in the name of whoever
 * does this. When hosted they keep their account, because it can be in other workspaces. Elsewhere there is one team, so the
 * account goes. It is no error when somebody else was faster.
 */
export async function removePerson(memberId: string, workspaceId: string, id: string, keep?: unknown, program?: Program): Promise<Omit<Changed, "role">> {
  const { withdrawn, ended, sites, told } = await tried(program?.dry === true, async db => {
    const place = await hold(db, workspaceId, memberId, "people"), person = await personIn(db, place, id); if (program) forProgram(person);
    if (person?.id === memberId) throw new Error("You cannot remove yourself.");
    if (!person) return { withdrawn: [], ended: [], sites: [], told: undefined };
    await notTheOwner(db, place, person, memberId);
    const { ended, kept } = await settle(db, place.id, person.id, { before: person, next: null, keep: program ? () => program.keep : keeping(keep), to: memberId }), gone = await endPlace(db, place, person);
    if (!hosted()) await db.query("delete from frondsight.members where id = $1", [person.id]);
    return { ...gone, ended, told: { email: person.email, sites: null, kept: kept.map(({ name }) => name) } };
  });
  if (!program?.dry) forget({ sites, ended });
  return { withdrawn, ended: ended.map(({ id, name }) => ({ id, name })), ...(program ? { told } : {}) };
}

/** An admin whose place nobody could take. `p` is the place that is looked at. */
export const ONLY_ADMIN = "(p.role = 'admin' and not exists (select 1 from frondsight.workspace_members o where o.workspace_id = p.workspace_id and o.role = 'admin' and o.member_id <> p.member_id))";
export const onlyAdmin = (names: string[]) => new Error(`You are the only admin of ${new Intl.ListFormat("en-GB").format(names.map(name => `“${name}”`))}. Make somebody else an admin there, or delete the workspace first.`);

/** Who gets the things of somebody who goes: the owner, or whoever becomes the owner because the owner goes. Nobody, where no admin is left. */
export async function heirOf(memberId: string, workspaceId: string, db?: Queryable): Promise<{ id: string; email: string; /** They become the owner with it. */ next: boolean } | undefined> {
  const owner = await ownerOf(workspaceId, db), heir = owner?.id === memberId ? await ownerOf(workspaceId, db, memberId) : owner;
  return heir && { ...heir, next: heir !== owner };
}
/** What goes with somebody who leaves, for the question before that. `rest`: how many links and addresses go over to `heir`. */
export interface Parting { keys: { id: string; name: string; about: string }[]; rest: number; heir?: { email: string; next: boolean } }
export async function partingFrom(memberId: string, workspaceId: string): Promise<Parting> {
  const [left, heir] = await Promise.all([leftIn(pool(), workspaceId, memberId), heirOf(memberId, workspaceId)]), all = asksAbout(left.get(memberId) ?? [], { role: "admin", sites: null }, null), keys = all.filter(({ kind }) => kind === "key");
  return { keys: keys.map(({ id, name, about }) => ({ id, name, about })), rest: all.length - keys.length, heir: heir && { email: heir.email, next: heir.next } };
}
/** What became of a place that somebody gave up by themselves. */
export interface Gone extends Settled { workspace: string; /** Nobody is told about one that is closed. */ open: boolean; by: string; heir?: { email: string; next: boolean }; sites: string[] }
/**
 * Ends one's own place in a workspace that is held. The keys end: whoever goes has copies of them. Links and addresses go over to
 * the owner, because others use them. When the owner goes, the admin who is in the longest is written down as the owner, or
 * somebody who comes back would find it theirs again.
 */
export async function goAway(db: Queryable, workspaceId: string, me: { id: string; email: string }): Promise<Gone> {
  const before = (await personIn(db, { id: workspaceId }, me.id))!, heir = await heirOf(me.id, workspaceId, db);
  const settled = await settle(db, workspaceId, me.id, { before, next: null, keep: ({ kind }) => kind !== "key", to: heir?.id ?? null }), { sites } = await endPlace(db, { id: workspaceId }, me);
  const [{ open }] = (await db.query("update frondsight.workspaces set owner_id = coalesce($2::uuid, owner_id) where id = $1 returning closed_at is null as open", [workspaceId, heir?.next ? heir.id : null])).rows;
  return { ...settled, workspace: workspaceId, open, by: me.email, heir, sites };
}
/** Once that is stored: tells the admins of these workspaces who left, what ended with it and what goes on. Whoever leaves does not wait for the mails. */
export function afterGoing(gone: Gone[], later: Later): void {
  gone.forEach(forget);
  const list = (some: Left[]) => JSON.stringify(some.map(({ name, about, href }) => ({ name, about, href })));
  for (const { workspace, open, by, heir, ended, kept } of gone) if (open && heir) afterAnswer(later, () => writeToAdmins(workspace, "left", { by, heir: heir.email, ...(heir.next ? { owner: "new" } : {}), ended: list(ended), kept: list(kept) }));
}
export async function leave(memberId: string, workspaceId: string, later: Later): Promise<{ workspace: string }> {
  mustBeHosted();
  const { name, gone } = await tx(async db => {
    const place = await hold(db, workspaceId, memberId), [me] = (await db.query(`select m.id, m.email, ${ONLY_ADMIN} as stays from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = $2`, [place.id, memberId])).rows;
    if (me.stays) throw onlyAdmin([place.name]);
    return { name: place.name, gone: await goAway(db, place.id, me) };
  });
  afterGoing([gone], later);
  return { workspace: name };
}

/**
 * Hands a workspace over. Only its owner does that, with a proof, because the new one can take them out. Only an admin can be
 * the owner. All admins are told, so that nobody can do it behind their backs.
 */
export async function makeOwner(memberId: string, workspaceId: string, id: string, proof: unknown, later: Later): Promise<{ email: string }> {
  await prove(memberId, "owner", proof);
  const { place, from, to } = await tx(async db => {
    const place = await hold(db, workspaceId, memberId, "people"), owner = await ownerOf(place.id, db), person = await personIn(db, place, id);
    if (owner!.id !== memberId) throw new Error(await ownsText(place, owner!.email, db, memberId));
    if (person?.id === memberId) throw new Error(`You own ${calledHere(place)} already.`);
    if (!person) throw new Error(OUT);
    if (person.role !== "admin") throw new Error(`${person.email} is no admin any more. Make them one first.`);
    await db.query("update frondsight.workspaces set owner_id = $2 where id = $1", [place.id, person.id]);
    return { place, from: owner!.email, to: person.email };
  });
  afterAnswer(later, () => writeToAdmins(place.id, "owner", { from, to }));
  return { email: to };
}

export async function rename(memberId: string, workspaceId: string, name: unknown): Promise<{ name: string }> {
  mustBeHosted();
  const given = checkWorkspaceName(name);
  await tx(async db => db.query("update frondsight.workspaces set name = $2 where id = $1", [(await hold(db, workspaceId, memberId, "plan")).id, given]));
  return { name: given };
}

/** What a session is made of. */
export interface Signed { id: string; email: string; session_epoch: number }
/** For an address that nobody signs in with yet. Of two at once the second one waits here, and finds the first. Without a password somebody comes in with Google, or by mail. */
export async function newMember(db: Queryable, email: string, passwordHash: string | null): Promise<Signed> {
  const [member] = (await db.query("insert into frondsight.members (email, password_hash) values ($1, $2) on conflict do nothing returning id, email, session_epoch", [email, passwordHash])).rows;
  if (!member) throw hasAccount(email);
  return member;
}
/** Only for whoever has shown with a link that the address is theirs. */
export const hasAccount = (email: string) => new Error(`There is an account for ${email} already. Sign in with it.`);
