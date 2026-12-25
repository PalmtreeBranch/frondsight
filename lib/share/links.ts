import { stillMay } from "../auth/rights.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hashPassword, hmac, randomId, safeEqual, verifyPassword } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { Wrong } from "../reports/wrong.ts";
import { roomFor } from "../workspace/caps.ts";
import { standing } from "../workspace/standing.ts";
import { knownShows, type Shows } from "./shows.ts";
import { shareView, type Viewer } from "./view.ts";
import { forgetWidget } from "./widget.ts";

/**
 * Links to a page with the numbers of a site, for people without an account. Whoever has the address sees the page, so the
 * address is long and random. It shows sums and nothing about single people, and amounts of money only when that was chosen.
 */
export const SHARE_COOKIE = "frondsight_share", SHARE_DAYS = 30;
/** How long a link can work. */
export const ENDS = { "7": "One week", "30": "30 days", "90": "90 days", "365": "One year", never: "Until I end it" } as const;

export interface Share { id: string; name: string; shows: Shows[]; password: boolean; ends: string | null; ended: boolean; views: number; seen: string | null; created: string }
export async function listShares(siteId: string): Promise<Share[]> {
  const rows = await sql("select id, name, shows, password_hash is not null as password, expires_at, coalesce(expires_at <= now(), false) as ended, views, seen_at, created_at from frondsight.shares where site_id = $1 and kind = 'page' order by created_at desc, id", [siteId]);
  return rows.map(row => ({ id: row.id, name: row.name, shows: knownShows(row.shows), password: row.password, ends: row.expires_at?.toISOString() ?? null, ended: row.ended, views: Number(row.views), seen: row.seen_at?.toISOString() ?? null, created: row.created_at.toISOString() }));
}

/** What a link can be called, or why not. */
export const NAMELESS = "Give the link a name. Only your team sees it.";
/** A password for a link. None at all is one as well. */
export function linkPassword(value: string): string { if (value && (value.length < 8 || value.length > 200)) throw new Error("A password needs 8 characters or more."); return value; }

/** From now on, or null for as long as nobody ends it. */
const daysOf = (ends: string) => (ends === "never" ? null : Number(ends));
export async function makeShare(siteId: string, by: string, wanted: { name: string; shows: Shows[]; password: string; ends: string }, /** For a program, which can run twice: a name that a link has already makes no second one. */ once = false): Promise<string> {
  const id = randomId(22), hash = wanted.password ? await hashPassword(wanted.password) : null;
  await tx(async db => {
    await stillMay(db, siteId, by, "share");
    if (once) await nameFree(db, siteId, wanted.name);
    await roomFor("shares", siteId, db);
    await db.query("insert into frondsight.shares (id, site_id, name, shows, password_hash, expires_at, created_by) values ($1, $2, $3, $4, $5, now() + $6::int * interval '1 day', $7)", [id, siteId, wanted.name, wanted.shows, hash, daysOf(wanted.ends), by]);
  });
  return id;
}
/** `stillMay` holds the workspace before this is asked, so two at once cannot both find the name free. A link that ended shows nothing, so its name is free. */
export async function nameFree(db: Queryable, siteId: string, name: string): Promise<void> {
  const { rows: [there] } = await db.query("select id from frondsight.shares where site_id = $1 and kind = 'page' and name = $2 and (expires_at is null or expires_at > now()) limit 1", [siteId, name]);
  if (there) throw new Wrong("taken", `There is a link called ${JSON.stringify(name)} already. change_share changes it.`, { field: "name", known: [{ id: there.id, name }] });
}
/** Changes a link, which keeps its address. What is null stays as it is, and an empty password takes the old one away. */
export async function changeShare(siteId: string, by: string, id: string, wanted: { name: string | null; shows: Shows[] | null; password: string | null; ends: string | null }): Promise<void> {
  const hash = wanted.password ? await hashPassword(wanted.password) : null;
  await tx(async db => {
    await stillMay(db, siteId, by, "share");
    const { rowCount } = await db.query(`update frondsight.shares set name = coalesce($3::text, name), shows = coalesce($4::text[], shows), password_hash = case when $5 then $6 else password_hash end, expires_at = case when $7 then now() + $8::int * interval '1 day' else expires_at end
      where site_id = $1 and id = $2 and kind = 'page'`, [siteId, id, wanted.name, wanted.shows, wanted.password !== null, hash, wanted.ends !== null, wanted.ends === null ? null : daysOf(wanted.ends)]);
    if (!rowCount) throw new Error("This link is not there any more.");
  });
}
/** Ends a link or a widget. */
export const endShare = async (siteId: string, id: string) => { await sql("delete from frondsight.shares where site_id = $1 and id = $2", [siteId, id]); forgetWidget(id); };

interface Row { id: string; site_id: string; shows: string[]; password_hash: string | null }
/** A link that works right now, with its site. Not one that ended, and none of a site or a workspace that is closed. */
async function working(id: string): Promise<{ row: Row; site: Site } | undefined> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return;
  const row = await one<Row>("select id, site_id, shows, password_hash from frondsight.shares where id = $1 and kind = 'page' and (expires_at is null or expires_at > now())", [id]), site = row && (await siteById(row.site_id));
  return row && site && (await standing(site.workspace_id)).reports ? { row, site } : undefined;
}
/** What a browser keeps once it gave the password. A new password makes it worthless. */
const proofOf = (row: Row) => hmac(`${row.id} ${row.password_hash}`, "share");

/** A link that is open for whoever asks. */
export interface Opened { open: true; id: string; site: Site; viewer: Viewer; shows: Shows[]; /** Whether it has a password. */ secret: boolean }
/** What stands behind an address: the page, the question for its password, or nothing. Nothing says why. */
export async function openShare(id: string, proof?: string): Promise<Opened | { open: false } | undefined> {
  const found = await working(id);
  if (!found) return;
  if (found.row.password_hash && !(proof && safeEqual(proof, proofOf(found.row)))) return { open: false };
  return { open: true, id, site: found.site, viewer: shareView(found.row.shows), shows: knownShows(found.row.shows), secret: found.row.password_hash !== null };
}
/** The proof for the right password. */
export async function giveProof(id: string, password: string): Promise<string | undefined> {
  const found = await working(id);
  return found?.row.password_hash && password.length <= 200 && (await verifyPassword(password, found.row.password_hash)) ? proofOf(found.row) : undefined;
}
export const wasSeen = (id: string) => sql("update frondsight.shares set views = views + 1, seen_at = now() where id = $1", [id]);
