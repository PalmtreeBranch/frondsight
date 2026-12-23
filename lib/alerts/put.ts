import type { Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import type { Way } from "./where.ts";
import type { Head, Said } from "./words.ts";

/**
 * Turns what a rule found into rows of `sent`, one for each place. It never becomes a flood: the first message goes at once,
 * whatever follows within the minute is one message that says how many more there were, and after twenty in an hour the rest
 * is only counted, in one message when the hour is over. On the service a site has a day's worth as well.
 */
export const MINUTE = 60_000, HOUR = 3_600_000, HOURLY = 20, DAILY = 200;

export interface Piece { /** Names the occasion. Nobody hears of the same one twice. */ key: string; said: Said; account?: string | null; event?: number | null }
/** Where it goes, asked for before the transaction begins: the places, or why there are none. */
export interface Target { places: Way[]; none?: string }
interface Options { /** How many things happened. Only the first two have to be told in full, because the others are only counted. */ total?: number; /** Every piece is a message of its own at once, as for what is worked out every few minutes and names all it found. */ alone?: boolean }

/** What holds a site while its messages are written down, so that two processes together count what each of them sends. */
export const holdAlerts = async (db: Queryable, siteId: string): Promise<unknown> => db.query("select pg_advisory_xact_lock(hashtextextended('alerts:' || $1, 0))", [siteId]);
/** The same, but whoever comes second goes on with something else. */
export const tryAlerts = async (db: Queryable, siteId: string): Promise<boolean> => (await db.query("select pg_try_advisory_xact_lock(hashtextextended('alerts:' || $1, 0)) as mine", [siteId])).rows[0].mine;

const placesOf = ({ places, none }: Target) => (places.length ? { to: places.map(way => way.place), why: null } : { to: ["none"], why: none ?? "There is no place that it could go to." });
/** Only counts, in one message for each hour or day, whose words are made when it goes: only then it is known how many there were. */
async function count(db: Queryable, site: Pick<Site, "id">, rule: Head, n: number, target: Target, what: "held" | "counted", unit: "hour" | "day" = "hour", path = `/${encodeURIComponent(site.id)}/alerts?tab=sent${unit === "day" ? "" : `&rule=${rule.id}`}`, event?: string): Promise<void> {
  const { to, why } = placesOf(target), whole = unit === "day";
  await db.query(`insert into frondsight.sent as s (site_id, rule_id, rule, kind, key, place, about, events, try_at, last_error)
    select $1, $2::uuid, $3, $4, coalesce($2::uuid::text || ':', '') || $5::text || ':' || to_char(now() at time zone 'UTC', ${whole ? "'YYYY-MM-DD'" : `'YYYY-MM-DD"T"HH24'`}), p, $6::jsonb, $7, case when p <> 'none' then (date_trunc($8::text, now() at time zone 'UTC') + ('1 ' || $8::text)::interval) at time zone 'UTC' end, $9
    from unnest($10::text[]) as p on conflict (site_id, key, place) do update set events = s.events + excluded.events`,
    [site.id, whole ? null : rule.id, whole ? null : rule.name, whole ? "alerts" : rule.kind, what, JSON.stringify({ [what]: true, type: `alert.${what}`, path, ...(event ? { event } : {}), facts: whole ? {} : { rule: { id: rule.id, name: rule.name } } }), n, unit, why, to]);
}
/** What happened to nobody in particular, on a site where visits may not be looked at one by one: how often, once an hour. */
export const putCount = (db: Queryable, site: Pick<Site, "id">, rule: Head, n: number, target: Target, event: string, path: string) => count(db, site, rule, n, target, "counted", "hour", path, event);

/** Returns how many messages were begun. */
export async function put(db: Queryable, site: Pick<Site, "id">, rule: Head, pieces: Piece[], target: Target, { total = pieces.length, alone = false }: Options = {}): Promise<number> {
  if (!pieces.length) return 0;
  const { to, why } = placesOf(target), usual = "x.place <> 'before' and coalesce(not (x.about ? 'held' or x.about ? 'counted'), true)";
  const { rows: [state] } = await db.query(`select
      (select x.key from frondsight.sent x where x.rule_id = $1 and x.at > now() - interval '5 minutes' and ${usual} and case when x.place = 'none' then x.at > now() - interval '1 minute' else x.attempts = 0 and x.try_at > now() + interval '5 seconds' end order by x.id desc limit 1) as open,
      (select extract(epoch from now() - max(coalesce(x.delivered_at, x.at)))::float8 from frondsight.sent x where x.rule_id = $1 and x.at > now() - interval '5 minutes' and ${usual}) as ago,
      (select count(distinct x.key)::int from frondsight.sent x where x.rule_id = $1 and x.at > now() - interval '1 hour' and ${usual}) as hour,
      ${hosted() ? `(select count(distinct x.key)::int from frondsight.sent x where x.site_id = $2 and x.rule_id is not null and x.at > now() - interval '1 day' and ${usual})` : "0"} as day`, [rule.id, ...(hosted() ? [site.id] : [])]);
  let { hour, day } = state as { hour: number; day: number }, messages = 0;
  const add = async ({ key, said, account, event }: Piece, n: number, wait: number) => {
    if (hosted() && day >= DAILY) return count(db, site, rule, n, target, "held", "day");
    if (hour >= HOURLY) return count(db, site, rule, n, target, "held");
    const { rowCount } = await db.query(`insert into frondsight.sent (site_id, rule_id, rule, kind, key, place, account_id, event_id, about, events, try_at, last_error)
      select $1, $2::uuid, $3, $4, $2::uuid::text || ':' || $5::text, p, $6, $7, $8::jsonb, $9, case when p <> 'none' then now() + $10::int * interval '1 millisecond' end, $11 from unnest($12::text[]) as p on conflict do nothing`,
      [site.id, rule.id, rule.name, rule.kind, key, account ?? null, event ?? null, JSON.stringify(said), n, Math.round(wait), why, to]);
    if (rowCount) { messages++; hour++; day++; }
  };
  if (alone) { for (const piece of pieces) await add(piece, 1, 0); return messages; }
  if (state.open) { await db.query("update frondsight.sent set events = events + $3 where site_id = $1 and key = $2", [site.id, state.open, total]); return 0; }
  const [first, second] = pieces, since = state.ago === null ? Infinity : state.ago * 1_000;
  if (since < MINUTE) await add(first, total, MINUTE - since);
  else { await add(first, 1, 0); if (second) await add(second, total - 1, MINUTE); }
  return messages;
}

/** How many messages these times would have become, for the question "How often would this have sent something?". `daily` is what a site may send in a day. */
export function wouldSend(times: number[], daily = Infinity): number {
  let last = -Infinity, until = -Infinity, hour: number[] = [];
  const days = new Map<number, number>(), held = new Set<string>();
  for (const at of [...times].sort((a, b) => a - b)) {
    if (at < until) continue;
    const day = Math.floor(at / (24 * HOUR)), sent = days.get(day) ?? 0;
    if (sent >= daily) { held.add(`${day}`); continue; }
    hour = hour.filter(time => time > at - HOUR);
    if (hour.length >= HOURLY) { held.add(`${day} ${Math.floor(at / HOUR)}`); continue; }
    days.set(day, sent + 1);
    if (at - last >= MINUTE) last = at; else last = until = last + MINUTE;
    hour.push(at);
  }
  return [...days.values()].reduce((sum, n) => sum + n, held.size);
}
