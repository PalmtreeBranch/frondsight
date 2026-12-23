import { one, sql, type Queryable } from "../core/db.ts";
import { randomToken, sha256 } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { REACHES } from "./rights.ts";
import { can, OLD_KEYS, type Right, type Role } from "./roles.ts";

export type KeyKind = "write" | "read";
/** What a key for sending may do when that is not everything. One for "bots" tells about visits of bots and does nothing else: at Cloudflare it stands in an address that others in that account can read. One for "spend" sends what ads cost, from a script that everybody in the ad account can open. */
export type KeyRight = "bots" | "spend";
export interface ApiKey { id: string; site_id: string; name: string; kind: KeyKind; prefix: string; created_at: Date; last_used_at: Date | null; /** Who made it. Empty for a key from before this was kept, and when their account is gone. */ created_by: string | null; /** Their address, as long as they are in the workspace. What it is after that is nobody's business here. */ maker: string | null }

export const listKeys = (siteId: string) => sql<ApiKey>(`select k.id, k.site_id, k.name, k.kind, k.prefix, k.created_at, k.last_used_at, k.created_by, m.email as maker from frondsight.api_keys k join frondsight.sites s on s.id = k.site_id
  left join frondsight.workspace_members p on p.workspace_id = s.workspace_id and p.member_id = k.created_by left join frondsight.members m on m.id = p.member_id where k.site_id = $1 order by k.created_at desc`, [siteId]);

/** The key is shown once. Only its hash is stored. `by` is the member who made it: keys go on working when somebody leaves, so it has to be known which ones were theirs. */
export async function createKey(siteId: string, name: string, kind: KeyKind, by?: string, db?: Queryable, only?: KeyRight): Promise<string> {
  const key = `fs_${kind}_${randomToken(24)}`, values = [siteId, name.trim().slice(0, 60) || `${kind} key`, kind, key.slice(0, kind.length + 8), sha256(key), by ?? null, only ? [only] : null];
  const text = "insert into frondsight.api_keys (site_id, name, kind, prefix, hash, created_by, rights) values ($1, $2, $3, $4, $5, $6, $7)";
  await (db ? db.query(text, values) : sql(text, values));
  return key;
}

/**
 * The site that a key belongs to, for whoever takes what `right` names. A key that may do only one thing opens nothing else.
 * None does more than its maker may do at this very moment: with their role or their place in the workspace goes what their
 * keys open, without anybody touching a key. One whose maker nobody knows goes on as it did.
 */
export async function siteForKey(headers: Headers, kind: KeyKind, right: Right = kind === "read" ? "read" : "send"): Promise<Site | undefined> {
  const token = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") || "")?.[1];
  if (!token?.startsWith(`fs_${kind}_`)) return undefined;
  const row = await one<{ id: string; site_id: string; rights: string[] | null; stale: boolean; created_by: string | null; role: Role | null }>(`select k.id, k.site_id, k.rights, (k.last_used_at is null or k.last_used_at < now() - interval '1 minute') as stale, k.created_by, p.role
    from frondsight.api_keys k join frondsight.sites s on s.id = k.site_id left join frondsight.workspace_members p on p.workspace_id = s.workspace_id and p.member_id = k.created_by and ${REACHES} where k.hash = $1 and k.kind = $2`, [sha256(token), kind]);
  if (!row || !(row.rights ?? OLD_KEYS[kind]).includes(right) || (row.created_by && !(row.role && can(row.role, right)))) return undefined;
  if (row.stale) await sql("update frondsight.api_keys set last_used_at = now() where id = $1", [row.id]);
  return siteById(row.site_id);
}
