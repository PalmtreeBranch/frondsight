import { stillMay } from "../auth/rights.ts";
import { one, sql, tx } from "../core/db.ts";
import { hashPassword, hmac, randomId, safeEqual, verifyPassword } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { roomFor } from "../workspace/caps.ts";
import { standing } from "../workspace/standing.ts";
import { shareView, type Viewer } from "./view.ts";
import { forgetWidget } from "./widget.ts";

/**
 * Links to a page with the numbers of a site, for people without an account. Whoever has the address sees the page, so the
 * address is long and random. It shows sums and nothing about single people, and amounts of money only when that was chosen.
 */
export const SHARE_COOKIE = "frondsight_share", SHARE_DAYS = 30;
/** How long a link can work. */
export const ENDS = { "7": "One week", "30": "30 days", "90": "90 days", "365": "One year", never: "Until I end it" } as const;

export interface Share { id: string; name: string; money: boolean; password: boolean; ends: string | null; ended: boolean; views: number; seen: string | null; created: string }
export async function listShares(siteId: string): Promise<Share[]> {
  const rows = await sql("select id, name, shows, password_hash is not null as password, expires_at, coalesce(expires_at <= now(), false) as ended, views, seen_at, created_at from frondsight.shares where site_id = $1 and kind = 'page' order by created_at desc, id", [siteId]);
  return rows.map(row => ({ id: row.id, name: row.name, money: row.shows.includes("money"), password: row.password, ends: row.expires_at?.toISOString() ?? null, ended: row.ended, views: Number(row.views), seen: row.seen_at?.toISOString() ?? null, created: row.created_at.toISOString() }));
}

export async function makeShare(siteId: string, by: string, wanted: { name: string; money: boolean; password: string; ends: string }): Promise<string> {
  const id = randomId(22), hash = wanted.password ? await hashPassword(wanted.password) : null, days = wanted.ends === "never" ? null : Number(wanted.ends);
  await tx(async db => {
    await stillMay(db, siteId, by, "share");
    await roomFor("shares", siteId, db);
    await db.query("insert into frondsight.shares (id, site_id, name, shows, password_hash, expires_at, created_by) values ($1, $2, $3, $4, $5, now() + $6::int * interval '1 day', $7)", [id, siteId, wanted.name, ["web", ...(wanted.money ? ["money"] : [])], hash, days, by]);
  });
  return id;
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

/** What stands behind an address: the page, the question for its password, or nothing. Nothing says why. */
export async function openShare(id: string, proof?: string): Promise<{ open: true; id: string; site: Site; viewer: Viewer } | { open: false } | undefined> {
  const found = await working(id);
  if (!found) return;
  if (found.row.password_hash && !(proof && safeEqual(proof, proofOf(found.row)))) return { open: false };
  return { open: true, id, site: found.site, viewer: shareView(found.row.shows) };
}
/** The proof for the right password. */
export async function giveProof(id: string, password: string): Promise<string | undefined> {
  const found = await working(id);
  return found?.row.password_hash && password.length <= 200 && (await verifyPassword(password, found.row.password_hash)) ? proofOf(found.row) : undefined;
}
export const wasSeen = (id: string) => sql("update frondsight.shares set views = views + 1, seen_at = now() where id = $1", [id]);
