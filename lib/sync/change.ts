import { one, tx, type Queryable } from "../core/db.ts";
import { dropLeads } from "../ingest/leads.ts";
import { dropSubscriptions } from "../ingest/subscriptions.ts";
import { roomFor } from "../workspace/caps.ts";
import { compare, givenKeys } from "./compare.ts";
import { lineKey, linesOf, parseMapping, type Kind, type Mapping } from "./mapping.ts";

interface Row { id: string; mapping: Mapping; url_env: string }
export interface Chosen { name: string; url_env: string; mapping: Mapping }
/** The sync waits for this lock between two pages, sees that the mapping is another one, and stops. */
const held = async (db: Queryable, siteId: string, id: string): Promise<Row | undefined> => (await db.query("select id, mapping, url_env from frondsight.sources where site_id = $1 and id = $2 for update", [siteId, id])).rows[0] as Row | undefined;

export interface Removed { events: number; accounts: number; subscriptions: number; leads: number }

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

/** Takes back what whole lines brought, found by how its ids begin. */
async function takeOut(db: Queryable, siteId: string, from: Record<"subscriptions" | "leads" | "events", string[]>): Promise<Removed> {
  const ids = (await db.query("select id from frondsight.subscriptions where site_id = $1 and exists (select 1 from unnest($2::text[]) p where starts_with(line, p))", [siteId, from.subscriptions])).rows.map(row => row.id as string);
  await dropSubscriptions(db, siteId, ids);
  return { subscriptions: ids.length, leads: await dropLeads(db, siteId, from.leads), events: await removeEvents(db, siteId, from.events), accounts: 0 };
}

/** Takes events back, and the people who are known from nothing else. */
async function removeEvents(db: Queryable, siteId: string, prefixes: string[]): Promise<number> {
  if (!prefixes.length) return 0;
  const [row] = (await db.query(`with gone as (delete from frondsight.events where site_id = $1 and source = 'sync' and exists (select 1 from unnest($2::text[]) p where starts_with(dedupe_key, p)) returning user_id)
    select count(*)::int as events, coalesce(array_agg(distinct user_id) filter (where user_id is not null), '{}') as people from gone`, [siteId, prefixes])).rows as { events: number; people: string[] }[];
  if (row.people.length) await db.query(`delete from frondsight.users u where u.site_id = $1 and u.id = any($2) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.user_id = u.id) and not exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.user_id = u.id)`, [siteId, row.people]);
  return row.events;
}

/**
 * Saves a new mapping and makes what was read before follow it. `forget` also takes back what the lines that are gone brought.
 * Subscriptions leave with their line either way: nobody would say any more when one ends, and it would count for ever.
 */
export const changeSource = (siteId: string, id: string, next: Chosen, forget = false): Promise<Removed> => tx(db => change(db, siteId, id, next, forget), { slow: true });

/** The choices of a database that was connected before under this address, and left what it brought. */
export async function formerMapping(siteId: string, urlEnv: string): Promise<Mapping | undefined> {
  const row = await one<{ mapping: unknown }>("select mapping from frondsight.former_sources where site_id = $1 and url_env = $2 order by left_at desc limit 1", [siteId, urlEnv]);
  try { return row && parseMapping(row.mapping); } catch { return undefined; }
}

/** Connects a database. One that was there before carries on as the same one, so what it left behind follows the new choices and never stands there twice. */
export async function addSource(siteId: string, next: Chosen, forget = false): Promise<string> {
  return tx(async db => {
    await roomFor("databases", siteId, db);
    const [former] = (await db.query("delete from frondsight.former_sources where id = (select id from frondsight.former_sources where site_id = $1 and url_env = $2 order by left_at desc limit 1) returning id, mapping", [siteId, next.url_env])).rows as { id: string; mapping: Mapping }[];
    const [{ id }] = (await db.query("insert into frondsight.sources (id, site_id, name, url_env, mapping) values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5) returning id", [former?.id ?? null, siteId, next.name, next.url_env, JSON.stringify(former?.mapping ?? next.mapping)])).rows as { id: string }[];
    if (former) await change(db, siteId, id, next, forget);
    return id;
  }, { slow: true });
}

async function change(db: Queryable, siteId: string, id: string, next: Chosen, forget: boolean): Promise<Removed> {
  const source = await held(db, siteId, id);
  if (!source) throw new Error("This database was disconnected in the meantime.");
  let before: Mapping = {};
  try { before = parseMapping(source.mapping); } catch { /* Written by hand and never valid. Then nothing was read either. */ }
  const { gone, again, other, props, stale } = compare(before, next.mapping);
  await db.query("update frondsight.sources set name = $2, url_env = $3, mapping = $4, last_error = null, warnings = '[]', version = version + 1, last_started_at = now() where id = $1", [id, next.name, next.url_env, JSON.stringify(next.mapping)]);
  const of = (kind: Kind, too = forget) => linesOf(before).filter(line => line.kind === kind && [...other, ...(too ? gone : [])].includes(line.stream.name)).map(line => lineKey(id, line.stream.name));
  const removed = await takeOut(db, siteId, { subscriptions: of("subscriptions", true), leads: of("leads"), events: of("events") });
  await db.query("delete from frondsight.source_cursors where source_id = $1 and stream = any($2)", [id, [...gone, ...other]]);
  // Another address is another database, or a copy of the same one. Either way every row is looked at once more.
  await db.query("update frondsight.source_cursors set cursor_ts = null where source_id = $1 and ($2::boolean or stream = any($3))", [id, source.url_env !== next.url_env, again]);
  // A line that is gone leaves what it said the way it was, unless that is taken back as well.
  const changed = { accounts: before.accounts?.filter(stream => forget || !gone.includes(stream.name)) };
  await takeBack(db, siteId, id, changed, next.mapping, [...props, ...(forget ? stale : [])]);
  return removed;
}

/**
 * Stops reading from a database. `forget` also takes back its events and leads, and the accounts that nothing else ever spoke
 * of. Without that, what it read is remembered for when it is connected again.
 */
export async function removeSource(siteId: string, id: string, forget = false): Promise<Removed> {
  return tx(async db => {
    const source = await held(db, siteId, id);
    if (!source) return { events: 0, accounts: 0, subscriptions: 0, leads: 0 };
    const all = [lineKey(id)], removed = await takeOut(db, siteId, { subscriptions: all, leads: forget ? all : [], events: forget ? all : [] });
    if (forget) {
      await db.query("delete from frondsight.stripe_customers where site_id = $1 and made_by = $2", [siteId, id]);
      const other = ["events", "sessions", "stripe_customers", "subscriptions", "leads"].map(table => `and not exists (select 1 from frondsight.${table} x where x.site_id = $1 and x.account_id = a.id)`).join(" ");
      const accounts = (await db.query(`delete from frondsight.accounts a where a.site_id = $1 and a.made_by = $2 ${other} returning id`, [siteId, id])).rows.map(row => row.id as string);
      if (accounts.length) await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = any($2)", [siteId, accounts]);
      removed.accounts = accounts.length;
      let said: Mapping = {};
      try { said = parseMapping(source.mapping); } catch { /* Never valid, so it never said anything. */ }
      await takeBack(db, siteId, id, said, {}, givenKeys(said));
    } else await db.query("insert into frondsight.former_sources (id, site_id, url_env, mapping) values ($1, $2, $3, $4)", [id, siteId, source.url_env, JSON.stringify(source.mapping)]);
    await db.query("delete from frondsight.sources where site_id = $1 and id = $2", [siteId, id]);
    return removed;
  }, { slow: true });
}
