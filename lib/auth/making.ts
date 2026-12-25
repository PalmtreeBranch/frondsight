import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { standing } from "../workspace/standing.ts";
import { roomFor } from "../workspace/caps.ts";
import { newSecret } from "./keys.ts";
import { can, FOR_ALL, isRight, needs, OLD_KEYS, RIGHTS, ROLES, within, withOthers, type Right, type Role } from "./roles.ts";

/**
 * Making, changing, renewing and ending keys. Everybody makes them for themselves, with what they may do and see themselves,
 * and `openKey` asks again at every use. Whoever has the right `keys` looks after those of others as well.
 */

/** Whoever does it: somebody with their place in the workspace, or a key that has the right `keys`, and then nothing goes beyond that key either. */
export interface Hand { person: string; role: Role; /** Null for every site. */ sites: string[] | null; key?: { id: string; rights: readonly Right[] } }
/** When a key ends. A number of days from now, a day that it still opens, or null for never. */
export type Ends = number | string | null;
export interface Wanted { name: string; rights: Right[]; /** Null for every site, also new ones. */ sites: string[] | null; /** Left out, a change keeps the day there is. */ ends?: Ends }
export const OLD_FOR = { now: 0, day: 1, week: 7 } as const;
export type OldFor = keyof typeof OLD_FOR;

const GONE = "This key no longer exists.", NOT_ITS = "This key was not made with yours, so yours can only end it. Make a new one in its place.", DAY = 86_400_000;
const mayDo = (hand: Hand): readonly Right[] => { const own = (ROLES[hand.role].rights as readonly Right[]).filter(right => right !== "plan"); return hand.key ? own.filter(right => hand.key!.rights.includes(right)) : own; };
export const nameOf = (value: unknown) => { const name = String(value ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim(); if (!name) throw new Error("Give the key a name."); if (name.length > 60) throw new Error("A name can have up to 60 characters."); return name; };
function rightsOf(given: unknown): Right[] {
  if (!Array.isArray(given) || !given.length) throw new Error("Tick at least one thing that the key may do.");
  const strange = given.find(right => !isRight(right) || right === "plan");
  if (strange !== undefined) throw new Error(`No key can have a right called ${JSON.stringify(String(strange).slice(0, 40))}.`);
  return withOthers(given);
}
function endOf(ends: Ends): Date | null {
  if (ends === null) return null;
  const at = typeof ends === "number" ? new Date(Number.isInteger(ends) ? Date.now() + ends * DAY : NaN) : /^\d{4}-\d{2}-\d{2}$/.test(String(ends)) && new Date(`${ends}T00:00:00Z`).toJSON()?.startsWith(ends) ? new Date(Date.parse(`${ends}T00:00:00Z`) + DAY) : new Date(NaN);
  if (!(at.getTime() > Date.now())) throw new Error("Choose a day to come for the end, or none.");
  if (at.getTime() > Date.now() + 3_660 * DAY) throw new Error("A key can end within ten years, or never.");
  return at;
}
/** The sites of a list, all of them there and open to whoever chooses them. */
async function sitesIn(db: Queryable, workspaceId: string, given: unknown): Promise<string[] | null> {
  if (given === null) return null;
  if (!Array.isArray(given) || !given.length) throw new Error("Tick at least one site.");
  const ids = [...new Set(given.map(String))], { rows } = await db.query("select id from frondsight.sites where workspace_id = $1 and id = any($2) and closed_at is null order by created_at, id", [workspaceId, ids]);
  if (rows.length !== ids.length) throw new Error("One of these sites no longer exists. Load the page again.");
  return rows.map(({ id }) => id);
}
/** What bounds whoever does it. With `role` a refusal can tell a key that has too little from a person who has. */
const boundsOf = (hand: Hand) => ({ rights: mayDo(hand), sites: hand.sites, role: hand.role });
/** Throws when something goes beyond whoever it is bound by. `whose` is the address of somebody else, whose key it is. */
function bound(rights: readonly Right[], sites: string[] | null, most: { rights: readonly Right[]; sites: string[] | null; role?: Role }, whose?: string): void {
  const more = rights.find(right => !most.rights.includes(right));
  if (more && most.role && (ROLES[most.role].rights as readonly Right[]).includes(more)) throw new Error(`The key that does this may not do it itself, so it cannot give it to another: ${RIGHTS[more].label.toLowerCase()}. Give it that right first, under Settings, API and assistants.`);
  if (more) throw new Error(whose ? `${whose} may not do this: ${RIGHTS[more].label.toLowerCase()}. Take the key over first.` : `You may not do this yourself, so your key cannot either: ${RIGHTS[more].label.toLowerCase()}. It is for ${needs(more) === "editor" ? "an editor or an admin" : "an admin"}.`);
  if (most.sites && (!sites || sites.some(id => !most.sites!.includes(id)))) throw new Error(whose ? `${whose} does not see every one of these sites. Take the key over first.` : "Tick only sites that you can open yourself.");
}
const forAll = (rights: readonly Right[], sites: string[] | null) => { const right = sites && rights.find(one => FOR_ALL.includes(one)); if (right) throw new Error(`Only a key for all sites can do this: ${RIGHTS[right].label.toLowerCase()}.`); };
/** Keys for one site stand with that site, all others with the workspace. */
const placeOf = (workspaceId: string, sites: string[] | null, rights: readonly Right[]) => (sites?.length === 1 ? { kind: rights.every(right => OLD_KEYS.read.includes(right)) ? "read" as const : "write" as const, site: sites[0], workspace: null, sites } : { kind: "token" as const, site: null, workspace: workspaceId, sites });
/** Keys that open several sites have room of their own, so that an agency is not stopped by the keys of its first sites. */
async function room(db: Queryable, workspaceId: string, site: string | null): Promise<void> {
  if (site) return roomFor("keys", site, db);
  if (!hosted()) return;
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [workspaceId]);
  const most = (await standing(workspaceId)).state === "trial" ? 10 : 50, { rows: [{ n }] } = await db.query("select count(*)::int as n from frondsight.api_keys where workspace_id = $1", [workspaceId]);
  if (n >= most) throw new Error(`A workspace has room for ${most} keys that open several sites. Remove what you no longer need.`);
}

export interface Made { key: string; id: string; rights: Right[]; sites: string[] | null; endsAt: Date | null }
/** Makes a key. It is shown once, and only its hash is stored. With `dry` everything is checked and nothing is made. */
export const makeKey = (hand: Hand, workspaceId: string, wanted: Wanted, dry = false): Promise<Made> => tx(async db => {
  const name = nameOf(wanted.name), rights = rightsOf(wanted.rights), sites = await sitesIn(db, workspaceId, wanted.sites), endsAt = endOf(wanted.ends ?? null);
  forAll(rights, sites); bound(rights, sites, boundsOf(hand));
  if (hand.key) await notLonger(db, hand.key.id, endsAt);
  const at = placeOf(workspaceId, sites, rights), { key, prefix, hash } = newSecret(at.kind);
  await room(db, workspaceId, at.site);
  if (dry) return { key: "", id: "", rights, sites, endsAt };
  const { rows: [{ id }] } = await db.query("insert into frondsight.api_keys (site_id, workspace_id, sites, name, kind, prefix, hash, created_by, rights, expires_at, made_with) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id",
    [at.site, at.workspace, at.sites, name, at.kind, prefix, hash, hand.person, rights, endsAt, hand.key?.id ?? null]);
  return { key, id, rights, sites, endsAt };
});
/** What a key makes ends with it, at the latest. */
async function notLonger(db: Queryable, id: string, endsAt: Date | null): Promise<void> {
  const { rows: [above] } = await db.query("select expires_at from frondsight.api_keys where id = $1 for share", [id]);
  if (above?.expires_at && (!endsAt || endsAt > above.expires_at)) throw new Error(`The key that does this ends on ${above.expires_at.toISOString().slice(0, 10)}, so nothing that it makes can go on for longer.`);
}

interface Stored { id: string; name: string; kind: "read" | "write" | "token"; site_id: string | null; sites: string[] | null; rights: string[] | null; expires_at: Date | null; person: string | null; email: string | null; role: Role | null; only_sites: string[] | null; prefix: string }
const namedIn = ({ rights, kind }: Pick<Stored, "rights" | "kind">): Right[] => (rights ? rights.filter(isRight) : kind === "token" ? [] : [...OLD_KEYS[kind]]);
/** Whether a key was made with `top`, or with one that was. */
const isBelow = async (db: Queryable, id: string, top: string): Promise<boolean> => (await db.query("with recursive up as (select made_with from frondsight.api_keys where id = $1 union select k.made_with from frondsight.api_keys k join up on k.id = up.made_with) select from up where made_with = $2", [id, top])).rows.length > 0;
/** A key that this hand may touch, held until the transaction is over. Any other is answered like one that does not exist. */
async function touched(db: Queryable, hand: Hand, workspaceId: string, id: string | null, ends = false): Promise<Stored> {
  const { rows: [key] } = await db.query(`select k.id, k.name, k.kind, k.site_id, k.sites, k.rights, k.expires_at, k.prefix, k.created_by as person, m.email, p.role, p.only_sites from frondsight.api_keys k left join frondsight.sites s on s.id = k.site_id
    left join frondsight.workspace_members p on p.workspace_id = $1 and p.member_id = k.created_by left join frondsight.members m on m.id = p.member_id where k.id = $2 and coalesce(k.workspace_id, s.workspace_id) = $1 for update of k`, [workspaceId, id]) as { rows: Stored[] };
  if (!key) throw new Error(GONE);
  if (hand.key) {
    // A key looks after those that do no more than it does and end no later, and never after itself or one that it was made with.
    const own = mayDo(hand), { rows: [above] } = await db.query("select expires_at from frondsight.api_keys where id = $1", [hand.key.id]);
    if (key.id === hand.key.id || !namedIn(key).every(right => own.includes(right)) || !key.person || (above?.expires_at && (!key.expires_at || key.expires_at > above.expires_at)) || await isBelow(db, hand.key.id, key.id)) throw new Error(GONE);
    // Others it can only end. A new secret or more rights for one of those would still be good after somebody has revoked this key because it leaked.
    if (!ends && !await isBelow(db, key.id, hand.key.id)) throw new Error(NOT_ITS);
  } else if (key.person !== hand.person && !mayDo(hand).includes("keys")) throw new Error(GONE);
  return key;
}

/** Gives a key another name, other rights, sites or another end. Its secret stays, and the next request goes by the new ones. What it had already is not asked about again, because it does no more than its maker may in any case. */
export const changeKey = (hand: Hand, workspaceId: string, id: string | null, wanted: Partial<Wanted>, dry = false): Promise<Omit<Made, "key">> => tx(async db => {
  const key = await touched(db, hand, workspaceId, id), before = namedIn(key), had = key.sites ?? (key.site_id ? [key.site_id] : null);
  if (!key.person || !key.role) throw new Error("Nobody knows who made this key. Take it over first.");
  const name = wanted.name === undefined ? key.name : nameOf(wanted.name), rights = wanted.rights === undefined ? before : rightsOf(wanted.rights), sites = wanted.sites === undefined ? had : await sitesIn(db, workspaceId, wanted.sites), endsAt = wanted.ends === undefined ? key.expires_at : endOf(wanted.ends);
  const newRights = rights.filter(right => !before.includes(right)), newSites = had && (sites ? sites.filter(one => !had.includes(one)) : null), theirs = key.person !== hand.person;
  forAll(rights, sites);
  for (const [most, whose] of [[boundsOf(hand), undefined], ...(theirs ? [[{ rights: ROLES[key.role].rights as readonly Right[], sites: key.only_sites }, key.email ?? "Whoever made it"] as const] : [])] as const) {
    bound(newRights, had === null || newSites?.length === 0 ? [] : newSites, most, whose);
  }
  if (hand.key) await notLonger(db, hand.key.id, endsAt);
  // One that opened several sites stays with the workspace, also when it opens one from now on.
  const at = key.kind === "token" ? { kind: "token", site: null, workspace: workspaceId, sites } : placeOf(workspaceId, sites, rights);
  if (at.kind === "token" && key.kind !== "token") await room(db, workspaceId, null);
  else if (at.site && at.site !== key.site_id) await room(db, workspaceId, at.site);
  // A key from before keys had rights goes on as it did for as long as nobody changes what it may do.
  const same = at.kind === key.kind && rights.length === before.length && rights.every(right => before.includes(right));
  if (!dry) await db.query("update frondsight.api_keys set name = $2, rights = $3, site_id = $4, workspace_id = $5, sites = $6, kind = $7, expires_at = $8 where id = $1", [key.id, name, same ? key.rights : rights, at.site, at.workspace, at.sites, at.kind, endsAt]);
  return { id: key.id, rights, sites, endsAt };
});

/** A new secret for the same key. The one from before goes on for as long as `old` says, and ends at once when somebody renews again. */
export const renewKey = (hand: Hand, workspaceId: string, id: string | null, old: OldFor, dry = false): Promise<{ key: string; id: string; oldUntil: Date | null }> => tx(async db => {
  if (!Object.hasOwn(OLD_FOR, old)) throw new Error("Say how long the old one goes on working: now, day or week.");
  const stored = await touched(db, hand, workspaceId, id), kind = (/^fs_(read|write|token)_/.exec(stored.prefix)?.[1] ?? stored.kind) as Stored["kind"], { key, prefix, hash } = newSecret(kind), days = OLD_FOR[old];
  if (dry) return { key: "", id: stored.id, oldUntil: null };
  const { rows: [{ old_until }] } = await db.query("update frondsight.api_keys set old_hash = case when $4::int > 0 then hash end, old_until = case when $4::int > 0 then now() + $4::int * interval '1 day' end, hash = $2, prefix = $3 where id = $1 returning old_until", [stored.id, hash, prefix, days]);
  return { key, id: stored.id, oldUntil: old_until };
});

/** Ends a key, and what was made with it. */
export const revokeKey = (hand: Hand, workspaceId: string, id: string | null, dry = false): Promise<{ id: string; name: string }> => tx(async db => {
  const { id: found, name } = await touched(db, hand, workspaceId, id, true);
  if (!dry) await db.query("delete from frondsight.api_keys where id = $1", [found]);
  return { id: found, name };
});

/** Puts a key into one's own name. It does no more than before: whoever had it still knows its secret, and must not get more out of it through somebody who may do more. */
export const takeOver = (hand: Hand, workspaceId: string, id: string | null): Promise<void> => tx(async db => {
  if (!mayDo(hand).includes("keys")) throw new Error("Only an admin can do this.");
  const key = await touched(db, hand, workspaceId, id);
  if (key.person === hand.person) return;
  const before = namedIn(key), now = key.role ? within(before, key.role) : before, sites = key.kind === "token" && key.only_sites ? (key.sites ? key.sites.filter(one => key.only_sites!.includes(one)) : key.only_sites) : key.sites;
  if (!now.length || sites?.length === 0) throw new Error("This key opens nothing any more. Revoke it, and make a new one.");
  await db.query("update frondsight.api_keys set created_by = $2, rights = $3, sites = $4 where id = $1", [key.id, hand.person, now.length === before.length ? key.rights : now, sites]);
});

/* Lists */

export interface Listed {
  id: string; name: string; prefix: string; rights: Right[]; /** Null for every site. */ sites: string[] | null; person: string | null; email: string | null; made: Date; used: Date | null; uses: number; ends: Date | null; over: boolean;
  /** Until when the secret from before opens too. */ old: Date | null; /** How many were made with it, those of theirs included. */ below: number; /** It opens nothing today, because whoever made it may do none of this any more, or is gone. */ idle: boolean;
}
/** The keys of a workspace that this hand may see: all of them for whoever looks after keys, and one's own for everybody else. With `site` only those that open it. Those whose maker nobody knows come first. */
export async function listKeys(hand: Pick<Hand, "person" | "role">, workspaceId: string, site?: string): Promise<Listed[]> {
  const rows = await sql<Stored & { made: Date; used: Date | null; uses: string; over: boolean; old: Date | null; below: number }>(`with recursive theirs as (select k.* from frondsight.api_keys k where k.workspace_id = $1 or k.site_id = any(array(select id from frondsight.sites where workspace_id = $1 and closed_at is null))),
      under as (select id as top, id from theirs union all select u.top, k.id from under u join theirs k on k.made_with = u.id)
    select k.id, k.name, k.kind, k.site_id, k.sites, k.rights, k.prefix, k.expires_at, k.created_by as person, m.email, p.role, p.only_sites, k.created_at as made, k.last_used_at as used, k.uses, coalesce(k.expires_at <= now(), false) as over, case when k.old_until > now() then k.old_until end as old,
      (select count(*)::int - 1 from under u where u.top = k.id) as below
    from theirs k left join frondsight.workspace_members p on p.workspace_id = $1 and p.member_id = k.created_by left join frondsight.members m on m.id = p.member_id
    where ($2 or k.created_by = $3) and ($4::text is null or k.site_id = $4 or $4 = any(k.sites) or (k.site_id is null and k.sites is null)) order by k.created_by is not null, k.created_at desc, k.id`, [workspaceId, can(hand.role, "keys"), hand.person, site ?? null]);
  return rows.map(row => {
    const rights = namedIn(row), known = !!row.role;
    return { id: row.id, name: row.name, prefix: row.prefix, rights, sites: row.sites ?? (row.site_id ? [row.site_id] : null), person: row.person, email: row.email, made: row.made, used: row.used, uses: Number(row.uses), ends: row.expires_at, over: row.over, old: row.old, below: row.below, idle: known ? !within(rights, row.role!).length : !!row.person || row.kind === "token" };
  });
}
/** The workspace of a key, for whoever is asked about it by its id alone. */
export const workspaceOfKey = async (id: string | null): Promise<string | undefined> => (await one<{ id: string }>("select coalesce(k.workspace_id, s.workspace_id) as id from frondsight.api_keys k left join frondsight.sites s on s.id = k.site_id where k.id = $1", [id]))?.id;

/** Keys that ended stay in the list for a month, so that somebody can give one a later day. */
export const dropOldKeys = () => sql("delete from frondsight.api_keys where expires_at < now() - interval '30 days'");
