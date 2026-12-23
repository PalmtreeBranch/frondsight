import { isUuid, one, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { decrypt, encrypt, hmac } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { dropEvents } from "../ingest/event.ts";
import { dropLeads } from "../ingest/leads.ts";
import { dropSubscriptions } from "../ingest/subscriptions.ts";
import { grown, sizeOf, storing, tally, tallyRoom } from "../usage/meter.ts";
import { roomFor } from "../workspace/caps.ts";
import { readAddress, tenantOf, writeAddress, type Place } from "./address.ts";
import { userOf } from "./check.ts";
import { compare, givenKeys } from "./compare.ts";
import { allowed, placeIn, sourceUrl, type Placed } from "./connection.ts";
import { lineKey, linesOf, parseMapping, type Kind, type Mapping } from "./mapping.ts";
import { open } from "./reading.ts";

/** What was chosen in the form. Without a place, a database that is connected already stays where it is. */
export interface Chosen { name: string; mapping: Mapping; place?: Place; /** The name of a setting, as `place` can say it too. */ url_env?: string }
export interface Removed { events: number; accounts: number; subscriptions: number; leads: number }

interface Row extends Placed { id: string; mapping: Mapping }
/** The sync waits for this lock between two pages, sees that the mapping is another one, and stops. */
const held = async (db: Queryable, siteId: string, id: string): Promise<Row | undefined> => (await db.query("select id, mapping, url_env, address_enc from frondsight.sources where site_id = $1 and id = $2 for update", [siteId, id])).rows[0] as Row | undefined;
const GONE = "This database was disconnected in the meantime.";

/* Where it is */

/** The same for one database, whoever signs in to it and with whatever password. Nobody can read the address out of it. */
function hashOf(place: Place): string | undefined {
  try {
    const address = readAddress("address" in place ? place.address : sourceUrl(place.env));
    return hmac(JSON.stringify([address.host, address.port, address.database, tenantOf(address), address.options ?? ""]), "source");
  } catch { return undefined; }
}
const same = (a: Place, b: Place) => ("env" in a && "env" in b ? a.env === b.env : hashOf(a) !== undefined && hashOf(a) === hashOf(b));
/** Where a connected one is, or nothing when its address cannot be read any more. */
function placeNow({ url_env, address_enc }: Placed): Place | undefined {
  if (url_env) return { env: url_env };
  const address = decrypt(address_enc);
  return address ? { address } : undefined;
}
const chosen = ({ place, url_env }: Chosen): Place | undefined => (place || url_env ? allowed(place ?? url_env!) : undefined);
const stored = (place: Place) => ("env" in place ? [place.env, null] : [null, encrypt(writeAddress(readAddress(place.address)))]);

/** An address is only kept for a user who can do nothing but read, whatever the form has shown before. */
async function onlyReads(place: Place, site: Site) {
  if ("env" in place) return;
  const { user, mighty } = await userOf(place, site);
  if (mighty) throw new Error(`${user} could also change your data, and an address is only kept here when its user can do nothing but read. Run the SQL from the preview in your database, and give the address with the user that it makes.`);
}
/** The same database twice would count everything twice. */
async function onlyOnce(db: Queryable, siteId: string, place: Place, id: string | null) {
  if (!hosted()) return;
  for (const row of (await db.query("select name, url_env, address_enc from frondsight.sources where site_id = $1 and id is distinct from $2", [siteId, id])).rows as (Placed & { name: string })[]) {
    const other = placeNow(row);
    if (other && same(other, place)) throw new Error(`This database is connected to this site already, as "${row.name}". Add to what is read there instead.`);
  }
}

interface Former { id: string; mapping: unknown; url_env: string | null; place_hash: string | null }
const FORMER = "select id, mapping, url_env, place_hash from frondsight.former_sources where site_id = $1 order by left_at desc";
/** The one that was connected in this place before. */
function formerIn(rows: Former[], place: Place): Former | undefined {
  const hash = hashOf(place);
  return rows.find(row => (row.url_env === null ? row.place_hash === hash : same({ env: row.url_env }, place)));
}
/** The choices of a database that was connected before in this place, and left what it brought. */
export async function formerMapping(siteId: string, place: string | Place): Promise<Mapping | undefined> {
  const row = formerIn(await sql<Former>(FORMER, [siteId]), placeIn(place));
  try { return row && parseMapping(row.mapping); } catch { return undefined; }
}

/* What it brought */

const leavesOut = (mapping: Mapping) => (mapping.accounts ?? []).some(stream => stream.exclude_when?.length);
const tellsWhere = (mapping: Mapping) => (mapping.accounts ?? []).some(stream => Object.keys(stream.attribution ?? {}).length);
/** What lines said about an account is written on the account itself: its properties, being left out of reports, and where it came from. Without any line that says so, it does not hold. */
async function takeBack(db: Queryable, siteId: string, id: string, before: Mapping, after: Mapping, props: string[]) {
  const others = (await db.query("select mapping from frondsight.sources where site_id = $1 and id <> $2", [siteId, id])).rows.map(row => row.mapping as Mapping), still = (says: (mapping: Mapping) => boolean) => [after, ...others].some(says);
  const given = new Set(others.flatMap(givenKeys)), keys = props.filter(key => !given.has(key));
  if (keys.length) {
    const { rows: [{ bytes }] } = await db.query(`with changed as (update frondsight.accounts a set props = props - $2::text[], trusted_keys = array(select k from unnest(trusted_keys) k where k <> all($2::text[])) where site_id = $1 and props ?| $2::text[] returning ${grown("accounts", "a", "before.id = a.id")})
      select coalesce(sum(grown), 0) as bytes from changed`, [siteId, keys]);
    tallyRoom(db, bytes);
  }
  if (leavesOut(before) && !still(leavesOut)) await db.query("update frondsight.accounts set excluded = false, excluded_by = null where site_id = $1 and excluded_by = 'sync'", [siteId]);
  if (tellsWhere(before) && !still(tellsWhere)) await db.query("update frondsight.accounts set channel = null, auto_channel = null, referrer_host = null, utm_source = null, utm_medium = null, utm_campaign = null, campaign_id = null, utm_content = null, utm_term = null, landing_path = null, attributed_by = null where site_id = $1 and attributed_by = 'sync'", [siteId]);
}

/** Takes back what whole lines brought, found by how its ids begin. */
async function takeOut(db: Queryable, siteId: string, from: Record<"subscriptions" | "leads" | "events", string[]>): Promise<Removed> {
  const ids = (await db.query("select id from frondsight.subscriptions where site_id = $1 and exists (select 1 from unnest($2::text[]) p where starts_with(line, p))", [siteId, from.subscriptions])).rows.map(row => row.id as string);
  await dropSubscriptions(db, siteId, ids);
  return { subscriptions: ids.length, leads: await dropLeads(db, siteId, from.leads), events: await removeEvents(db, siteId, from.events), accounts: 0 };
}

/** Deletes accounts or people, and the room that they took is free again. */
async function drop(db: Queryable, table: "accounts" | "users", where: string, values: unknown[]): Promise<string[]> {
  const { rows } = await db.query(`delete from frondsight.${table} x where ${where} returning id, ${sizeOf(table, "x")} as bytes`, values);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  return rows.map(row => row.id as string);
}
/** Takes events back, and the people who are known from nothing else. */
async function removeEvents(db: Queryable, siteId: string, prefixes: string[]): Promise<number> {
  if (!prefixes.length) return 0;
  const those = "site_id = $1 and source = 'sync' and exists (select 1 from unnest($2::text[]) p where starts_with(dedupe_key, p))", values = [siteId, prefixes];
  const people = (await db.query(`select distinct user_id as id from frondsight.events where ${those} and user_id is not null`, values)).rows.map(row => row.id as string), events = await dropEvents(db, those, values);
  if (people.length) await drop(db, "users", "x.site_id = $1 and x.id = any($2) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.user_id = x.id) and not exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.user_id = x.id)", [siteId, people]);
  return events;
}
/** Forgets how far lines got, or all of them. What a line left out is not missing any more once it is gone. */
async function dropPlaces(db: Queryable, id: string, streams: string[] | null) {
  const { rows } = await db.query("delete from frondsight.source_cursors where source_id = $1 and ($2::text[] is null or stream = any($2)) returning left_out->'days' as days", [id, streams]);
  for (const { days } of rows as { days: Record<string, number> | null }[]) for (const day in days) tally(db, new Date(day), { refused: days[day] }, -1);
}

/* Changing it */

async function siteOf(siteId: string): Promise<Site> {
  const site = await siteById(siteId, true);
  if (!site) throw new Error("This site no longer exists.");
  return site;
}
/** On a hosted install one change is made at a time. Whoever clicks twice hears it at once, and does not wait with a connection in hand. */
async function alone<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (!hosted()) return work();
  const done = await withLease(`source:${id}`, async () => ({ result: await work() }));
  if (!done) throw new Error("This database is being changed right now. Try again in a moment.");
  return done.result;
}
const WHOLE = { slow: true, together: true };
/** The background work of a hosted install reads what somebody asked for. Everywhere else `syncSoon` does it. */
const WANTED = () => (hosted() ? "now()" : "null");

/**
 * Saves a new mapping and makes what was read before follow it. `forget` also takes back what the lines that are gone brought.
 * Subscriptions leave with their line either way: nobody would say any more when one ends, and it would count for ever.
 */
export async function changeSource(siteId: string, id: string, next: Chosen, forget = false): Promise<Removed> {
  const place = chosen(next), site = await siteOf(siteId), source = isUuid(id) ? await one<Placed>("select url_env, address_enc from frondsight.sources where site_id = $1 and id = $2", [siteId, id]) : undefined;
  if (!source) throw new Error(GONE);
  if (hosted() && source.url_env && !place) throw new Error("This database is connected through a setting of this server, and what is read from it cannot be changed that way. Paste its address to go on.");
  return alone(id, async () => {
    if (place) await onlyReads(place, site);
    return storing(site, db => change(db, siteId, id, next, place, forget), WHOLE);
  });
}

/** Connects a database. One that was there before carries on as the same one, so what it left behind follows the new choices and never stands there twice. */
export async function addSource(siteId: string, next: Chosen, forget = false): Promise<string> {
  const place = chosen(next), site = await siteOf(siteId);
  if (!place) throw new Error(hosted() ? "Paste the address of your database." : "Choose the setting that holds the address of your database.");
  await onlyReads(place, site);
  return storing(site, async db => {
    await roomFor("databases", siteId, db);
    await onlyOnce(db, siteId, place, null);
    const found = formerIn((await db.query(FORMER, [siteId])).rows, place);
    // Two at once can both find it, and only one of them gets it.
    const former = found && (await db.query("delete from frondsight.former_sources where id = $1", [found.id])).rowCount ? found : undefined;
    const [{ id }] = (await db.query(`insert into frondsight.sources (id, site_id, name, mapping, url_env, address_enc, wanted_at) values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, ${WANTED()}) returning id`,
      [former?.id ?? null, siteId, next.name, JSON.stringify(former?.mapping ?? next.mapping), ...stored(place)])).rows as { id: string }[];
    if (former) await change(db, siteId, id, next, undefined, forget);
    return id;
  }, WHOLE);
}

async function change(db: Queryable, siteId: string, id: string, next: Chosen, place: Place | undefined, forget: boolean): Promise<Removed> {
  const source = await held(db, siteId, id);
  if (!source) throw new Error(GONE);
  if (place) await onlyOnce(db, siteId, place, id);
  let before: Mapping = {};
  try { before = parseMapping(source.mapping); } catch { /* Written by hand and never valid. Then nothing was read either. */ }
  const { gone, again, other, props, stale } = compare(before, next.mapping), was = placeNow(source);
  await db.query(`update frondsight.sources set name = $2, mapping = $3, url_env = $4, address_enc = $5, last_error = null, warnings = '[]', version = version + 1, last_started_at = now(), wanted_at = ${WANTED()} where id = $1`,
    [id, next.name, JSON.stringify(next.mapping), ...(place ? stored(place) : [source.url_env, source.address_enc])]);
  const of = (kind: Kind, too = forget) => linesOf(before).filter(line => line.kind === kind && [...other, ...(too ? gone : [])].includes(line.stream.name)).map(line => lineKey(id, line.stream.name));
  const removed = await takeOut(db, siteId, { subscriptions: of("subscriptions", true), leads: of("leads"), events: of("events") });
  await dropPlaces(db, id, [...gone, ...other]);
  // Another address is another database, or a copy of the same one. Either way every row is looked at once more.
  await db.query("update frondsight.source_cursors set cursor_ts = null, cursor_id = '' where source_id = $1 and ($2::boolean or stream = any($3))", [id, !!place && !(was && same(was, place)), again]);
  await open(db, id);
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
  const nothing: Removed = { events: 0, accounts: 0, subscriptions: 0, leads: 0 };
  if (!isUuid(id) || !(await one("select 1 from frondsight.sources where site_id = $1 and id = $2", [siteId, id]))) return nothing;
  const site = await siteOf(siteId);
  return alone(id, () => storing(site, async db => {
    const source = await held(db, siteId, id);
    if (!source) return nothing;
    const all = [lineKey(id)], removed = await takeOut(db, siteId, { subscriptions: all, leads: forget ? all : [], events: forget ? all : [] });
    await dropPlaces(db, id, null);
    if (forget) {
      await db.query("delete from frondsight.stripe_customers where site_id = $1 and made_by = $2", [siteId, id]);
      const other = ["events", "sessions", "stripe_customers", "subscriptions", "leads"].map(table => `and not exists (select 1 from frondsight.${table} o where o.site_id = $1 and o.account_id = x.id)`).join(" ");
      const accounts = await drop(db, "accounts", `x.site_id = $1 and x.made_by = $2 ${other}`, [siteId, id]);
      if (accounts.length) await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = any($2)", [siteId, accounts]);
      removed.accounts = accounts.length;
      let said: Mapping = {};
      try { said = parseMapping(source.mapping); } catch { /* Never valid, so it never said anything. */ }
      await takeBack(db, siteId, id, said, {}, givenKeys(said));
    } else {
      const was = placeNow(source), hash = !source.url_env && was ? hashOf(was) : undefined;
      if (source.url_env || hash) await db.query("insert into frondsight.former_sources (id, site_id, url_env, place_hash, mapping) values ($1, $2, $3, $4, $5)", [id, siteId, source.url_env, hash ?? null, JSON.stringify(source.mapping)]);
    }
    await db.query("delete from frondsight.sources where site_id = $1 and id = $2", [siteId, id]);
    return removed;
  }, WHOLE));
}
