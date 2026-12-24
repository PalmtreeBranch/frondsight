import { domainToASCII } from "node:url";
import { one, sql, type Queryable } from "../core/db.ts";
import { sleeps } from "../core/env.ts";
import { randomToken, sha256 } from "../core/secret.ts";
import { siteById, sitesOf, type Site } from "../core/sites.ts";
import { isRight, OLD_KEYS, within, type Right, type Role } from "./roles.ts";

export type KeyKind = "write" | "read";
/** What a key for sending may do when that is not everything. One for "bots" tells about visits of bots and does nothing else: at Cloudflare it stands in an address that others in that account can read. One for "spend" sends what ads cost, from a script that everybody in the ad account can open. */
export type KeyRight = "bots" | "spend";

/** The key is shown once. Only its hash is stored. `by` is the member who made it, and from then on it does no more than they may, see openKey. For one site and without a choice; everything else is made in making.ts. */
export async function createKey(siteId: string, name: string, kind: KeyKind, by?: string, db?: Queryable, only?: KeyRight): Promise<string> {
  const { key, prefix, hash } = newSecret(kind), values = [siteId, name.trim().slice(0, 60) || `${kind} key`, kind, prefix, hash, by ?? null, only ? [only] : null];
  const text = "insert into frondsight.api_keys (site_id, name, kind, prefix, hash, created_by, rights) values ($1, $2, $3, $4, $5, $6, $7)";
  await (db ? db.query(text, values) : sql(text, values));
  return key;
}
/** How it begins says what it was made for, so that somebody who finds one knows what they found. */
export function newSecret(kind: KeyKind | "token"): { key: string; prefix: string; hash: string } {
  const key = `fs_${kind}_${randomToken(24)}`;
  return { key, prefix: key.slice(0, kind.length + 8), hash: sha256(key) };
}

/* Uses */

const holder = globalThis as unknown as { __frondsightUses?: Map<string, { more: number; told: number; timer?: NodeJS.Timeout }> };
const uses = () => (holder.__frondsightUses ??= new Map());
const MINUTE = 60_000;
/** Adds up in memory how often a key was used, and writes it down with the time: the first use at once, and what comes within the next minute at its end. */
async function used(id: string): Promise<void> {
  const own = uses().get(id) ?? { more: 0, told: 0 }; uses().set(id, own); own.more++;
  if (!sleeps() && Date.now() - own.told < MINUTE) { own.timer ??= setTimeout(() => void tell(id, own).catch(() => {}), MINUTE - (Date.now() - own.told)).unref(); return; }
  await tell(id, own);
}
async function tell(id: string, own: { more: number; told: number; timer?: NodeJS.Timeout }) {
  const { more } = own; clearTimeout(own.timer); Object.assign(own, { more: 0, told: Date.now(), timer: undefined });
  if (uses().size > 10_000) for (const [other, { more: open }] of uses()) if (!open && other !== id) uses().delete(other);
  if (more) try { await sql("update frondsight.api_keys set last_used_at = now(), uses = uses + $2 where id = $1", [id, more]); } catch (error) { own.more += more; throw error; }
}
/** Writes down what is only in memory so far, for whoever has to know it now. */
export const usesWritten = async () => { for (const [id, own] of [...uses()]) if (own.more) await tell(id, own); };

/* Opening */

/** What a key or a connected app opens at this very moment. */
export interface Opened {
  kind: "key" | "app"; id: string; name: string; workspaceId: string; /** Whose it is. Null for a key from before this was kept. */ person: string | null;
  /** The ids of its sites. Null is every site of the workspace, also those to come. */ reach: string[] | null;
  /** Whether its sites were ticked one by one, and are not simply all that its maker may open. */ chosen: boolean;
  /** What it may do now. */ rights: Right[]; /** What it was made for, which can be more when its maker may do less by now. */ named: readonly Right[];
  /** One for sending from before keys had rights. It goes on changing alerts and segments as it did. */ old: boolean;
}
interface Row { id: string; name: string; workspace_id: string; site_id: string | null; sites: string[] | null; rights: string[] | null; person: string | null; role: Role | null; only_sites: string[] | null }

/** What an app was let in to that named no rights, before there was a choice. */
export const OLD_APPS: readonly Right[] = ["read", "visits", "money"];
const bearer = (headers: Headers) => /^Bearer\s+(fs_\S+)$/i.exec(headers.get("authorization") || "")?.[1];

/**
 * The one place that says what a key or a connected app may do, and where: what was ticked for it, as far as whoever made it
 * may do that themselves at this moment. With their role or their place in the workspace goes what their keys open, without
 * anybody touching a key. A key for one site whose maker nobody knows goes on as keys did before that was kept.
 */
export async function openKey(headers: Headers): Promise<Opened | undefined> {
  const token = bearer(headers);
  if (!token) return undefined;
  const app = token.startsWith("fs_app_"), row = app ? await one<Row & { stale: boolean }>(`select g.id, c.name, g.workspace_id, g.site_id, g.sites, g.rights, g.member_id as person, p.role, p.only_sites, (not g.used or g.last_used_at is null or g.last_used_at < now() - interval '1 minute') as stale
      from frondsight.oauth_grants g join frondsight.oauth_clients c on c.id = g.client_id left join frondsight.workspace_members p on p.workspace_id = g.workspace_id and p.member_id = g.member_id where g.access_hash = $1 and g.access_expires_at > now()`, [sha256(token)])
    : await one<Row & { kind: KeyKind | "token" }>(`select k.id, k.name, k.kind, coalesce(k.workspace_id, s.workspace_id) as workspace_id, k.site_id, k.sites, k.rights, k.created_by as person, p.role, p.only_sites
      from frondsight.api_keys k left join frondsight.sites s on s.id = k.site_id left join frondsight.workspace_members p on p.workspace_id = coalesce(k.workspace_id, s.workspace_id) and p.member_id = k.created_by
      where (k.hash = $1 or (k.old_hash = $1 and k.old_until > now())) and (k.expires_at is null or k.expires_at > now())`, [sha256(token)]);
  if (!row) return undefined;
  const kind = "kind" in row ? row.kind as KeyKind | "token" : null, before: readonly Right[] = kind === null ? OLD_APPS : kind === "token" ? [] : OLD_KEYS[kind], named = row.rights ? row.rights.filter(isRight) : before;
  // The list of sites goes first: once a backup was put back, `site_id` can still be the one that somebody took away since.
  // One of a workspace always had a maker. Without one it opens nothing, and one for a site no more than keys could before.
  const rights = row.role ? within(named, row.role) : row.person || kind === "token" ? [] : named.filter(right => before.includes(right));
  const own = row.sites ?? (row.site_id ? [row.site_id] : null), theirs = row.role ? row.only_sites : null, reach = own && theirs ? own.filter(id => theirs.includes(id)) : own ?? theirs;
  if (!rights.length || reach?.length === 0) return undefined;
  if (!app) await used(row.id); else if ("stale" in row && row.stale) await sql("update frondsight.oauth_grants set last_used_at = now(), used = true where id = $1", [row.id]);
  return { kind: app ? "app" : "key", id: row.id, name: row.name, workspaceId: row.workspace_id, person: row.person, reach, chosen: own !== null, rights, named, old: !app && kind === "write" && !row.rights };
}

/** Why a request gets nothing, in the words and with the status that a program is told. */
export class Refused extends Error {
  readonly status: number; readonly code: string; readonly known?: object[];
  constructor(status: number, code: string, message: string, known?: object[]) { super(message); this.status = status; this.code = code; this.known = known; }
}
/** Its sites, in the order in which they were added. */
export const opensSites = async ({ workspaceId, reach }: Opened): Promise<Site[]> => (await sitesOf(workspaceId)).filter(({ id }) => !reach || reach.includes(id));
/** The site that is meant, by its id or by one of its domains. One that it does not open is answered like one that does not exist, and none is ever guessed. */
export function pickSite(sites: Site[], asked: string | null | undefined, one = "key"): Site {
  const known = sites.slice(0, 100).map(({ id, name }) => ({ id, name }));
  if (!asked) {
    if (sites.length === 1) return sites[0];
    throw sites.length ? new Refused(400, "which_site", `This ${one} opens ${sites.length} sites. Say which one with ?site= and its id or its domain.`, known) : new Refused(404, "unknown_site", "There is no site here yet.");
  }
  const byId = sites.find(({ id }) => id === asked), said = (asked.includes("://") ? URL.parse(asked)?.hostname ?? asked : asked).toLowerCase(), host = domainToASCII(said) || said, found = byId ? [byId] : sites.filter(({ hostnames }) => hostnames.includes(host));
  if (found.length > 1) throw new Refused(400, "which_site", `${found.length} sites have the domain ${host.slice(0, 80)}. Give the id of the one that is meant.`, found.map(({ id, name }) => ({ id, name })));
  if (!found.length) throw new Refused(404, "unknown_site", `This ${one} opens no site called ${JSON.stringify(asked.slice(0, 80))}.`, known);
  return found[0];
}
/** The same for a request, without asking for every site where one is enough: this runs for each event that arrives. */
export async function siteOf(opened: Opened, asked?: string | null): Promise<Site> {
  const { reach, workspaceId } = opened, id = asked || (reach?.length === 1 ? reach[0] : null), site = id && (!reach || reach.includes(id)) ? await siteById(id) : undefined;
  return site?.workspace_id === workspaceId ? site : pickSite(await opensSites(opened), asked);
}

/** The site of a key that opens one, for whoever takes what `right` names. */
export async function siteForKey(headers: Headers, kind: KeyKind, right: Right = kind === "read" ? "read" : "send"): Promise<Site | undefined> {
  const opened = await openKey(headers);
  if (opened?.kind !== "key" || !opened.rights.includes(right)) return undefined;
  try { return await siteOf(opened); } catch (error) { if (error instanceof Refused) return undefined; throw error; }
}
