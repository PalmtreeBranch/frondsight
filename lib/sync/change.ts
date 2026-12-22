import { tx, type Queryable } from "../core/db.ts";
import { compare, givenKeys } from "./compare.ts";
import { parseMapping, type Mapping } from "./mapping.ts";

interface Row { id: string; mapping: Mapping; url_env: string }
/** Every event from a database carries the name of its line in the key that keeps it from being stored twice. */
const keyOf = (source: string, stream = "") => `y:${source}:${stream ? `${stream}:` : ""}`;
/** The sync waits for this lock between two pages, sees that the mapping is another one, and stops. */
const held = async (db: Queryable, siteId: string, id: string): Promise<Row | undefined> => (await db.query("select id, mapping, url_env from frondsight.sources where site_id = $1 and id = $2 for update", [siteId, id])).rows[0] as Row | undefined;

export interface Removed { events: number; accounts: number }

const leavesOut = (mapping: Mapping) => (mapping.accounts ?? []).some(stream => stream.exclude_when?.length);
const tellsWhere = (mapping: Mapping) => (mapping.accounts ?? []).some(stream => Object.keys(stream.attribution ?? {}).length);
/** What lines said about an account is written on the account itself: its properties, being left out of reports, and where it came from. Without any line that says so, it does not hold. */
async function takeBack(db: Queryable, siteId: string, id: string, before: Mapping, after: Mapping, props: string[]) {
  const others = (await db.query("select mapping from frondsight.sources where site_id = $1 and id <> $2", [siteId, id])).rows.map(row => row.mapping as Mapping), still = (says: (mapping: Mapping) => boolean) => [after, ...others].some(says);
  const given = new Set(others.flatMap(givenKeys)), keys = props.filter(key => !given.has(key));
  if (keys.length) await db.query("update frondsight.accounts set props = props - $2::text[], trusted_keys = array(select k from unnest(trusted_keys) k where k <> all($2::text[])) where site_id = $1 and props ?| $2::text[]", [siteId, keys]);
  if (leavesOut(before) && !still(leavesOut)) await db.query("update frondsight.accounts set excluded = false, excluded_by = null where site_id = $1 and excluded_by = 'sync'", [siteId]);
  if (tellsWhere(before) && !still(tellsWhere)) await db.query("update frondsight.accounts set channel = null, auto_channel = null, referrer_host = null, utm_source = null, utm_medium = null, utm_campaign = null, campaign_id = null, utm_content = null, utm_term = null, landing_path = null, attributed_by = null where site_id = $1 and attributed_by = 'sync'", [siteId]);
}

/** Takes events back, and the people who are known from nothing else. */
async function removeEvents(db: Queryable, siteId: string, prefixes: string[]): Promise<number> {
  if (!prefixes.length) return 0;
  const [row] = (await db.query(`with gone as (delete from frondsight.events where site_id = $1 and source = 'sync' and exists (select 1 from unnest($2::text[]) p where starts_with(dedupe_key, p)) returning user_id)
    select count(*)::int as events, coalesce(array_agg(distinct user_id) filter (where user_id is not null), '{}') as people from gone`, [siteId, prefixes])).rows as { events: number; people: string[] }[];
  if (row.people.length) await db.query(`delete from frondsight.users u where u.site_id = $1 and u.id = any($2) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.user_id = u.id) and not exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.user_id = u.id)`, [siteId, row.people]);
  return row.events;
}

/** Saves a new mapping and makes what was read before follow it. `forget` also takes back what the lines that are gone brought. */
export async function changeSource(siteId: string, id: string, next: { name: string; url_env: string; mapping: Mapping }, forget = false): Promise<Removed> {
  return tx(async db => {
    const source = await held(db, siteId, id);
    if (!source) throw new Error("This database was disconnected in the meantime.");
    let before: Mapping = {};
    try { before = parseMapping(source.mapping); } catch { /* Written by hand and never valid. Then nothing was read either. */ }
    const { gone, again, other, props, stale } = compare(before, next.mapping);
    await db.query("update frondsight.sources set name = $2, url_env = $3, mapping = $4, last_error = null, warnings = '[]', version = version + 1, last_started_at = now() where id = $1", [id, next.name, next.url_env, JSON.stringify(next.mapping)]);
    const events = await removeEvents(db, siteId, [...other, ...(forget ? gone : [])].map(stream => keyOf(id, stream)));
    await db.query("delete from frondsight.source_cursors where source_id = $1 and stream = any($2)", [id, [...gone, ...other]]);
    // Another address is another database, or a copy of the same one. Either way every row is looked at once more.
    await db.query("update frondsight.source_cursors set cursor_ts = null where source_id = $1 and ($2::boolean or stream = any($3))", [id, source.url_env !== next.url_env, again]);
    // A line that is gone leaves what it said the way it was, unless that is taken back as well.
    const changed = { accounts: before.accounts?.filter(stream => forget || !gone.includes(stream.name)) };
    await takeBack(db, siteId, id, changed, next.mapping, [...props, ...(forget ? stale : [])]);
    return { events, accounts: 0 };
  }, { slow: true });
}

/** Stops reading from a database. `forget` also takes back its events, and the accounts that nothing else ever spoke of. */
export async function removeSource(siteId: string, id: string, forget = false): Promise<Removed> {
  return tx(async db => {
    const removed: Removed = { events: 0, accounts: 0 };
    const source = await held(db, siteId, id);
    if (!source) return removed;
    if (forget) {
      removed.events = await removeEvents(db, siteId, [keyOf(id)]);
      const accounts = (await db.query(`delete from frondsight.accounts a where a.site_id = $1 and a.made_by = $2 and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = a.id)
        and not exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id) and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.account_id = a.id) returning id`, [siteId, id])).rows.map(row => row.id as string);
      if (accounts.length) await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = any($2)", [siteId, accounts]);
      removed.accounts = accounts.length;
      let said: Mapping = {};
      try { said = parseMapping(source.mapping); } catch { /* Never valid, so it never said anything. */ }
      await takeBack(db, siteId, id, said, {}, givenKeys(said));
    }
    await db.query("delete from frondsight.sources where site_id = $1 and id = $2", [siteId, id]);
    return removed;
  }, { slow: true });
}
