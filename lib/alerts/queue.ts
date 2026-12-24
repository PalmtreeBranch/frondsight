import type { Queryable } from "../core/db.ts";
import { lastKnown } from "../core/sites.ts";
import { among } from "../query/conditions.ts";
import { PAYMENT } from "./kinds.ts";

/**
 * The way from an event to a message begins here. Whoever stores an event calls `waits` in the same transaction, and when a
 * rule of the site names the event, it is put on a list that lib/alerts/happen.ts goes through a moment later. So nothing is
 * told that was not stored, and nothing is missed, also when a slow transaction ends after a quick one that began later.
 */

/** What is older has lost its news: a history that is read, an import, a server that sends last week again. */
export const FRESH = 86_400_000;

export interface Happened { siteId: string; name: string; ts: Date; path?: string | null; revenue?: number | null; dedupe?: string | null }

/**
 * Whether one of the names can be about this event. A word such as "paid" can mean everything with an amount, and which of them it
 * does mean is looked up with the rule. A page is written as it is stored, and with a star it stands for everything that begins like it.
 */
export const names = (awaited: readonly string[], { name, path, revenue }: Pick<Happened, "name" | "path" | "revenue">): boolean =>
  awaited.some(word => { const one = word === PAYMENT ? null : among(word); return word === name || (one === null ? !!revenue : one === name); })
  || (name === "$pageview" && !!path && awaited.some(page => page.startsWith("/") && (page.endsWith("*") ? `${path}/`.startsWith(page.slice(0, -1)) : page === path)));

/**
 * The names stand with the site, which whoever stores something has looked up a moment ago, so a site without such a rule pays
 * nothing. An event with a key is found by it, also when it is written anew later. `events` were all written just now.
 */
export async function waits(db: Queryable, ...events: Happened[]): Promise<void> {
  if (!events.length) return;
  const siteId = events[0].siteId, awaited = lastKnown(siteId)?.awaited
    ?? (await db.query("select distinct a.name from frondsight.alert_rules r, unnest(r.awaits) as a (name) where r.site_id = $1 and r.enabled", [siteId])).rows.map(row => row.name as string);
  if (!awaited.length) return;
  const since = Date.now() - FRESH, wanted = events.filter(event => event.ts.getTime() > since && names(awaited, event)), keys = wanted.flatMap(event => event.dedupe ?? []);
  // Of those with a key, only what this transaction wrote. One that stood there already says nothing new. A lead gets another key when your server gives it an id, and stays on the list under its first one.
  if (keys.length) await db.query(`insert into frondsight.alert_queue (site_id, event_id, key) select e.site_id, e.id, coalesce((select q.key from frondsight.alert_queue q where q.event_id = e.id limit 1), e.dedupe_key) from frondsight.events e
      where e.site_id = $1 and e.dedupe_key = any($2) and e.ts > now() - interval '1 day' and e.xmin = pg_current_xact_id()::xid order by e.id
    on conflict (site_id, key) do update set event_id = excluded.event_id, done_at = null`, [siteId, keys]);
  // Without a key there is only ever one at a time, and its number is the last that was given out here.
  if (wanted.length > keys.length) await db.query("insert into frondsight.alert_queue (site_id, event_id) values ($1, currval(pg_get_serial_sequence('frondsight.events', 'id')))", [siteId]);
}
