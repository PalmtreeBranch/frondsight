import { isRight, OLD_KEYS, type Right } from "../auth/roles.ts";
import type { Queryable } from "../core/db.ts";
import { ago, several } from "../format.ts";
import { hostOf } from "../hooks/hooks.ts";
import { nameOf, PATHS } from "../notes/sources.ts";
import type { SourceKind } from "../notes/types.ts";
import { asksAbout, does, named, type Left, type LeftKind, type Reach } from "./beyond.ts";

/**
 * Finds what the people of a workspace made and what goes on without them, and ends it or gives it to somebody else when one of
 * them goes or may do less. A thing whose maker nobody knows is in no list, because nobody goes with it.
 */

interface KeyRow { id: string; name: string; kind: "read" | "write" | "token"; rights: string[] | null; sites: string[] | null; site_id: string | null; made_with: string | null; at: Date | null; over: boolean; by: string | null }
interface Row { id: string; site_id: string; name: string; kind: string; at: Date | null; by: string }
const THEIRS = "select id from frondsight.sites where workspace_id = $1", OF = `in (${THEIRS})`;
/** An array, because beside an "or" the database would look through the keys of the whole service for what is in a question. */
const KEYS = `(k.workspace_id = $1 or k.site_id = any(array(${THEIRS})))`;

/** What each person made, by their id: keys first, then what shows, then what gets messages and notes. With `by`, only what this one made. */
export async function leftIn(db: Queryable, workspaceId: string, by: string | null = null, now = Date.now()): Promise<Map<string, Left[]>> {
  const ask = async <T>(text: string, ...more: unknown[]) => (await db.query(text, [workspaceId, ...more])).rows as T[], made = `created_by is not null and ($2::uuid is null or created_by = $2) and site_id ${OF}`;
  const sites = new Map((await ask<{ id: string; name: string; gone: boolean }>("select id, name, closed_at is not null as gone from frondsight.sites where workspace_id = $1")).map(site => [site.id, site]));
  const keys = await ask<KeyRow>(`select k.id, k.name, k.kind, k.rights, k.sites, k.site_id, k.made_with, k.last_used_at as at, coalesce(k.expires_at <= now(), false) as over, k.created_by as by from frondsight.api_keys k where ${KEYS} order by k.created_at, k.id`);
  const shares = await ask<Row>(`select id, site_id, name, kind, seen_at as at, created_by as by from frondsight.shares where ${made} and (expires_at is null or expires_at > now()) order by kind = 'widget', created_at, id`, by);
  const hooks = await ask<Row & { url_enc: string; enabled: boolean }>(`select id, site_id, name, url_enc, enabled, last_at as at, created_by as by from frondsight.hooks where ${made} order by created_at, id`, by);
  // The other sources only read what everybody can read.
  const notes = await ask<Row & { kind: SourceKind; settings: Parameters<typeof nameOf>[0]["settings"] }>(`select id, site_id, kind, settings, last_at as at, created_by as by from frondsight.note_sources where ${made} and kind = any($3) order by created_at, id`, by, Object.keys(PATHS));

  const found = new Map<string, Left[]>(), add = (maker: string, one: Left) => { const all = found.get(maker); if (all) all.push(one); else found.set(maker, [one]); };
  const called = (id: string) => { const site = sites.get(id); return site ? `${site.name}${site.gone ? " (deleted)" : ""}` : "a deleted site"; }, page = (id: string, path: string) => (sites.get(id)?.gone === false ? `/${id}/${path}` : null);
  const when = (at: Date | null, last: string, never: string) => (at ? `${last} ${ago(at, now).toLowerCase()}` : never);
  const byId = new Map(keys.map(key => [key.id, key])), with_ = new Map<string, number>();
  /** The keys that this one ends with, the nearest first. */
  const above = (key: KeyRow) => { const up: KeyRow[] = []; for (let next = byId.get(key.made_with ?? ""); next && !up.includes(next); next = byId.get(next.made_with ?? "")) up.push(next); return up; };
  for (const key of keys) if (!key.over) for (const { id } of above(key)) with_.set(id, (with_.get(id) ?? 0) + 1);
  for (const key of keys) {
    if (!key.by || (by && key.by !== by) || key.over) continue;
    const ids = key.kind === "token" ? key.sites : [key.site_id!], more = with_.get(key.id);
    add(key.by, {
      id: key.id, kind: "key", name: `Key “${key.name}”`, sites: ids, rights: key.rights ? key.rights.filter(isRight) : key.kind === "token" ? [] : [...OLD_KEYS[key.kind]], madeWith: above(key).find(up => up.by === key.by && !up.over)?.id ?? null,
      about: [ids ? named(ids.map(called)) : "every site", when(key.at, "last used", "never used"), more && `with ${several(more, "key")} made with it`].filter(Boolean).join(", "),
      href: key.kind === "token" ? `/workspace/${workspaceId}?tab=keys` : page(key.site_id!, `settings?tab=${key.kind === "read" ? "claude" : "install"}`),
    });
  }
  const share: Right[] = ["share"], other = (row: Row, kind: LeftKind, name: string, path: string, about: string) => add(row.by, { id: row.id, kind, name, about: `${called(row.site_id)}, ${about}`, href: page(row.site_id, path), sites: [row.site_id], rights: share, madeWith: null });
  for (const row of shares) if (row.kind === "widget") other(row, "widget", `Widget “${row.name}”`, "settings?tab=sharing", when(row.at, "last seen", "not seen yet")); else other(row, "link", `Link “${row.name}”`, "settings?tab=sharing", when(row.at, "last opened", "not opened yet"));
  for (const row of hooks) { const host = hostOf(row.url_enc); other(row, "address", `Address “${row.name}”${host && ` at ${host}`}`, "settings?tab=notifications", row.enabled ? when(row.at, "last sent", "nothing sent yet") : "switched off"); }
  for (const row of notes) other(row, "notes", `Notes from “${nameOf(row)}”`, "notes", when(row.at, "the last one", "none yet"));
  return found;
}

const STORED: Record<LeftKind, { table: string; id: "uuid" | "text" }> = { key: { table: "api_keys", id: "uuid" }, link: { table: "shares", id: "text" }, widget: { table: "shares", id: "text" }, address: { table: "hooks", id: "uuid" }, notes: { table: "note_sources", id: "uuid" } };
/** Keys that go on, with the ones that were made with them. */
function withTheirs(all: Left[], kept: Left[]): Left[] {
  const ids = new Set(kept.map(one => one.id));
  for (let had = -1; had !== ids.size;) { had = ids.size; for (const { id, madeWith } of all) if (madeWith && ids.has(madeWith)) ids.add(id); }
  return all.filter(one => one.kind === "key" && ids.has(one.id));
}

export interface Settled { /** What is over. */ ended: Left[]; /** What goes on in somebody else's name. */ kept: Left[] }
/**
 * Settles what somebody made, in the transaction that takes their place away or makes it smaller. It looks again at what there
 * is, so something that was made while the question stood open ends as well: it was in nobody's list. `keep` says what goes on,
 * and `to` whose it is from then on. Without a `next` place nothing of theirs keeps their name.
 */
export async function settle(db: Queryable, workspaceId: string, person: string, { before, next, keep, to }: { before: Reach; next: Reach | null; keep: (one: Left) => boolean; to: string | null }): Promise<Settled> {
  const all = (await leftIn(db, workspaceId, person)).get(person) ?? [], asked = asksAbout(all, before, next), kept = asked.filter(keep), ended = asked.filter(one => !kept.includes(one));
  for (const [kind, { table, id }] of Object.entries(STORED)) {
    const over = ended.filter(one => one.kind === kind).map(one => one.id), stays = kept.filter(one => one.kind === kind).map(one => one.id);
    if (over.length) await db.query(`delete from frondsight.${table} where id = any($1::${id}[]) and created_by = $2`, [over, person]);
    if (stays.length && kind !== "key") await db.query(`update frondsight.${table} set created_by = $3 where created_by = $2 and id = any($1::${id}[])`, [stays, person, to]);
  }
  // A key does what its maker may do, and whoever has it in their name from now on may do more. Whoever goes still knows the key, so it gets no more out of that than it could do before.
  for (const key of withTheirs(all, kept)) {
    const had = does(key, before);
    if (had) await db.query("update frondsight.api_keys set created_by = $3, rights = case when $4 then rights else $5::text[] end, sites = case when kind = 'token' then $6::text[] end where id = $1 and created_by = $2", [key.id, person, to, had.rights.length === key.rights.length, had.rights, had.sites]);
  }
  if (!next) {
    // Whoever got a new day for a key that is over would open it for somebody who is gone. The rest that nobody was asked about, a link that is over or a feed, does nothing for them.
    await db.query(`delete from frondsight.api_keys k where k.created_by = $2 and ${KEYS}`, [workspaceId, person]);
    for (const table of ["shares", "hooks", "note_sources"]) await db.query(`update frondsight.${table} set created_by = $3 where created_by = $2 and site_id ${OF}`, [workspaceId, person, to]);
  }
  return { ended, kept };
}
