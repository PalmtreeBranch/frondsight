import { runSoon } from "../chores/soon.ts";
import { Params, sql, tx, type Queryable } from "../core/db.ts";
import { siteById, type Site } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import type { Happens } from "./kinds.ts";
import { about, happenedSql, isNews, type Happening } from "./match.ts";
import { holdAlerts, put, putCount, tryAlerts, type Piece, type Target } from "./put.ts";
import { placesFor, waysOf, type Way } from "./where.ts";
import { sayHappened, type Head } from "./words.ts";

/**
 * From what waits in `alert_queue` to messages. An event stands there from the moment it was stored, in the same transaction,
 * so nothing is missed when this process ends in between. Whoever reads the list takes the events off it in the transaction
 * that writes the messages down, so nobody hears of one twice. Sending is another step, see due.ts.
 */
type HappensRule = Omit<Head, "kind" | "config"> & Happens & { created_at: Date };
type Row = { id: number; account_id: string | null; ts: Date; dedupe_key: string | null };
const AT_ONCE = 500;
/** An alert that cannot be worked out is tried again for so long. After that its events are given up, or they would stand in the way of all that come after them. */
const PATIENCE = 10 * 60_000;
/** What a subscription tells stands there once for each of them, also when its dates are put right later and the event is another one. */
const keyOf = (rule: HappensRule, { id, dedupe_key }: Row) => (rule.kind === "trial" && dedupe_key ? `${rule.config.what}:${dedupe_key.replace(/@[^@]*$/, "")}` : `e:${id}`);

const pieceOf = (site: Site, rule: HappensRule, key: string, it: Happening): Piece => ({ key, said: sayHappened(site, rule, it), account: it.account_id, event: it.id || null });

/** What a rule has to say about these events. Returns those that it is about. */
async function tell(db: Queryable, site: Site, rule: HappensRule, target: Target, asked: number[]): Promise<{ matched: number[]; messages: number }> {
  const params = new Params(), text = happenedSql(params, site, rule, "e.id, e.account_id, e.ts, e.dedupe_key", params => `e.id = any(${params.add(asked)}::bigint[]) and ${isNews(params, rule.created_at)}`);
  let found = (await db.query(`${text} order by e.ts, e.id`, params.values)).rows as unknown as Row[], messages = 0;
  const matched = found.map(row => row.id);
  if (rule.kind === "event" && rule.config.once) {
    // The history says who did it before. This says it too, for an account whose history was deleted for its age, or comes in the wrong order.
    const known = found.filter(row => row.account_id !== null), fresh = new Set(known.length ? (await db.query(
      "insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since, delivered_at) select $1, $2, t.account, 'once', min(t.ts), now() from unnest($3::text[], $4::timestamptz[]) as t (account, ts) group by t.account on conflict do nothing returning account_id",
      [rule.id, site.id, known.map(row => row.account_id), known.map(row => row.ts)])).rows.map(row => row.account_id as string) : []);
    found = found.filter(row => row.account_id === null || fresh.delete(row.account_id));
  }
  if (rule.kind === "trial" && found.length) {
    // One that was told before would take the place, and the count, of what is new.
    const known = new Set((await db.query("select distinct key from frondsight.sent where site_id = $1 and key = any($2::text[])", [site.id, found.map(row => `${rule.id}:${keyOf(rule, row)}`)])).rows.map(row => row.key as string));
    found = found.filter(row => { const key = `${rule.id}:${keyOf(rule, row)}`, fresh = !known.has(key); known.add(key); return fresh; });
  }
  // Where nobody may look at single visits, a message for each of them would be the same by another way.
  const counted = rule.kind === "event" && !site.single_visits ? found.filter(row => row.account_id === null) : [];
  if (counted.length) {
    found = found.filter(row => row.account_id !== null);
    const it = (await about(db, site.id, [counted[0].id])).get(counted[0].id);
    if (it) { const { event, path } = sayHappened(site, rule, it); await putCount(db, site, rule, counted.length, target, String(event), path); }
  }
  if (found.length) {
    const first = found.slice(0, 2), known = await about(db, site.id, first.map(row => row.id));
    messages = await put(db, site, rule, first.flatMap(row => { const it = known.get(row.id); return it ? [pieceOf(site, rule, keyOf(rule, row), it)] : []; }), target, { total: found.length });
  }
  return { matched, messages };
}

interface Looked { left: boolean; messages: number }
async function lookAt(site: Site): Promise<Looked> {
  const waiting = await sql("select 1 from frondsight.alert_rules where site_id = $1 and enabled and awaits <> '{}' limit 1", [site.id]), ways: Way[] = waiting.length ? await waysOf(site) : [];
  return tx(async db => {
    if (!(await tryAlerts(db, site.id))) return { left: false, messages: 0 };
    const rows = (await db.query("select id, event_id, key, told, at from frondsight.alert_queue where site_id = $1 and done_at is null order by id limit $2 for update skip locked", [site.id, AT_ONCE])).rows as { id: number; event_id: number; key: string | null; told: string[]; at: Date }[];
    if (!rows.length) return { left: false, messages: 0 };
    const rules = (await db.query("select * from frondsight.alert_rules where site_id = $1 and enabled and awaits <> '{}' order by created_at, id", [site.id])).rows as unknown as HappensRule[], told = new Map(rows.map(row => [row.id, new Set(row.told)]));
    const again = new Set<number>();
    let messages = 0;
    for (const rule of rules) {
      // An event that is stored anew, such as a lead that gets its account, is told by those that did not tell it yet.
      const asked = rows.filter(row => !told.get(row.id)!.has(rule.id));
      if (!asked.length) continue;
      // What goes wrong with one alert silences none of the others.
      await db.query("savepoint one_rule");
      try {
        const { matched, messages: more } = await tell(db, site, rule, placesFor(ways, rule.to_whom), asked.map(row => row.event_id)), hit = new Set(matched);
        messages += more;
        for (const row of asked) if (hit.has(row.event_id)) told.get(row.id)!.add(rule.id);
        await db.query("release savepoint one_rule");
      } catch (error) {
        await db.query("rollback to savepoint one_rule");
        console.error(`[frondsight] the alert ${rule.id} of ${site.id} could not look at what happened:`, (error as Error).message);
        for (const row of asked) if (Date.now() - row.at.getTime() < PATIENCE) again.add(row.id);
      }
    }
    // Only what can come again under the same key has to be remembered, and only when somebody heard of it.
    const kept = rows.filter(row => again.has(row.id) || (row.key !== null && told.get(row.id)!.size)), gone = rows.filter(row => !kept.includes(row));
    if (kept.length) await db.query("update frondsight.alert_queue q set done_at = case when not t.again then now() end, told = t.told from jsonb_to_recordset($1::jsonb) as t (id bigint, told uuid[], again boolean) where q.id = t.id", [JSON.stringify(kept.map(row => ({ id: row.id, told: [...told.get(row.id)!], again: again.has(row.id) })))]);
    if (gone.length) await db.query("delete from frondsight.alert_queue where id = any($1::bigint[])", [gone.map(row => row.id)]);
    return { left: rows.length === AT_ONCE && !again.size, messages };
  });
}

/** Whatever has come in since the last look, for the site that waits longest first. Says whether something is left when `signal` ends it. */
export async function tellWhatHappened(signal?: AbortSignal): Promise<boolean> {
  const ids = (await sql("select site_id from frondsight.alert_queue where done_at is null group by site_id order by min(id) limit 300")).map(row => row.site_id as string);
  let messages = 0, over = false;
  for (const id of ids) {
    const site = await siteById(id), open = !!site && (await standing(site.workspace_id)).reports;
    // A message about a site that is closed or locked would lead to pages that nobody can open.
    if (!open) { await sql("delete from frondsight.alert_queue where site_id = $1 and done_at is null", [id]); continue; }
    // What goes wrong at one site holds up nobody else, and is tried again in the next round, for as long as it is news.
    try { for (let left = true; left && !(over = !!signal?.aborted);) { const looked = await lookAt(site); left = looked.left; messages += looked.messages; } }
    catch (error) { console.error(`[frondsight] the alerts of ${id} could not look at what happened:`, (error as Error).message); }
    if (over) break;
  }
  if (messages) await runSoon("messages", null);
  return over;
}

/** Trials that end within three days, once for every end. Those that somebody has cancelled end anyway. `stale`: a connected database was not read for hours, so nobody knows what became of the trials in it. Returns how many there are. */
export async function trialsEnding(site: Site, rule: HappensRule, target: Target, stale = false): Promise<number> {
  const params = new Params(), text = happenedSql(params, site, rule, "e.dedupe_key, coalesce(e.account_id, '') as account_id, e.ts", params => `${isNews(params, rule.created_at)}${stale ? " and e.source <> 'sync'" : ""}`);
  if (!(await sql(`select 1 from (${text}) x limit 1`, params.values)).length) return 0;
  return tx(async db => {
    await holdAlerts(db, site.id);
    const found = (await db.query(`${text} order by e.ts, e.dedupe_key limit ${AT_ONCE}`, params.values)).rows as { dedupe_key: string; account_id: string; ts: Date }[];
    const fresh = new Set((await db.query("insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since, delivered_at) select $1, $2, t.account, t.key, t.ts, now() from unnest($3::text[], $4::text[], $5::timestamptz[]) as t (account, key, ts) on conflict do nothing returning dedupe",
      [rule.id, site.id, found.map(row => row.account_id), found.map(row => row.dedupe_key), found.map(row => row.ts)])).rows.map(row => row.dedupe as string)), told = found.filter(row => fresh.has(row.dedupe_key));
    if (!told.length) return 0;
    const first = told.slice(0, 2), known = await about(db, site.id, first.map(row => row.dedupe_key));
    await put(db, site, rule, first.flatMap(({ dedupe_key }) => { const it = known.get(dedupe_key); return it ? [pieceOf(site, rule, `t:${dedupe_key}`, it)] : []; }), target, { total: told.length });
    return told.length;
  });
}
