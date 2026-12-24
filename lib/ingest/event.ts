import { waits } from "../alerts/queue.ts";
import type { Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { countedAll } from "../money/counted.ts";
import { isOwn, ownPayments } from "../payments/own.ts";
import { localDate, localMidnight } from "../query/range.ts";
import { sizeOf, tally, there } from "../usage/meter.ts";
import { goneAmong } from "./erase.ts";
import { LIFECYCLE } from "./lifecycle.ts";
import { looksPersonal, type Props } from "./privacy.ts";

export interface StoredEvent {
  siteId: string; ts: Date; name: string; source: "browser" | "server" | "sync" | "stripe"; visitorId?: string | null; sessionId?: string | null;
  userId?: string | null; accountId?: string | null; path?: string | null; hostname?: string | null; channel?: string | null; country?: string | null; device?: string | null;
  props?: Props; revenue?: number | null; currency?: string | null; dedupe?: string | null;
}

const REPLACE = `update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, was = excluded.was, was_currency = excluded.was_currency, account_id = coalesce(excluded.account_id, events.account_id)
     where (events.ts, events.name, events.props, events.revenue, events.currency, events.was, events.was_currency, events.account_id) is distinct from (excluded.ts, excluded.name, excluded.props, excluded.revenue, excluded.currency, excluded.was, excluded.was_currency, coalesce(excluded.account_id, events.account_id))`;

interface Written { day: string; browser: boolean; bytes: number; /** The day and the bytes of what stood there before. */ before?: [day: string, bytes: number] | null }
const day = (row: string) => `(${row}.ts at time zone 'UTC')::date::text`, counted = (row: string) => `${day(row)} as day, ${row}.source = 'browser' as browser, ${sizeOf("events", row)} as bytes`;
/** The end of a statement that writes events, for `tallyEvents`. With `replaces` it can also change one, and the question inside still sees that one as it was before. A self-hosted install counts nothing, so it is not asked. */
export const toCount = (row: string, replaces: boolean) => (hosted() ? `returning ${counted(row)}${replaces ? `,
     coalesce((select jsonb_build_array(${day("before")}, ${sizeOf("events", "before")}) from frondsight.events before where before.site_id = ${row}.site_id and before.dedupe_key = ${row}.dedupe_key), case when ${there(row)} then jsonb_build_array(${day(row)}, ${sizeOf("events", row)}) end) as before` : ""}` : "");
/** Counts what such a statement did. One that was only changed is no new event. */
export function tallyEvents(db: Queryable, rows: Written[]) {
  const count = ({ day, browser }: Written, bytes: number, sign: 1 | -1) => tally(db, new Date(day), browser ? { events: 1, bytes, browser: 1, browserBytes: bytes } : { events: 1, bytes }, sign);
  for (const row of rows) { count(row, row.bytes, 1); if (row.before) count({ ...row, day: row.before[0] }, row.before[1], -1); }
}

/** Counts an event that is there already, because the connection was lost before anybody heard that it had been stored. The time says that it is this one, and not another with the same key. */
export const tallyStored = async (db: Queryable, siteId: string, key: string, at: Date) =>
  tallyEvents(db, (await db.query(`select ${counted("e")} from frondsight.events e where e.site_id = $1 and e.dedupe_key = $2 and e.ts = $3`, [siteId, key, at])).rows);

/**
 * What is stored of an amount as it was told: in the currency of the site where that is wanted. One that the shop itself sends is
 * left out where only the provider's count, and then what it was stands beside it.
 */
async function amountOf(db: Queryable, { siteId, source, ts, props, dedupe, revenue = null, currency = null }: StoredEvent): Promise<[revenue: number | null, currency: string | null, was: number | null, wasCurrency: string | null]> {
  if (revenue === null || !currency) return [revenue, currency, null, null];
  if (isOwn(source) && (await ownPayments(db, siteId)).leaves) return [null, null, revenue, currency];
  // Somebody took it out by hand, and the database of the shop still has it. See lib/payments/drop.ts.
  if (source === "sync" && (await goneAmong(db, siteId, { payment: [dedupe] }))("payment", dedupe)) return [null, null, revenue, currency];
  const [money] = await countedAll(db, siteId, [{ amount: revenue, currency, at: ts, payment: props?.payment }]);
  return [money?.amount ?? revenue, money?.currency ?? currency, money?.was ?? null, money?.wasCurrency ?? null];
}

/** Channel is copied from the session, so a breakdown never needs a join. An amount goes in as it was told. `replace` is for a better record of the same thing. */
export async function insertEvent(db: Queryable, event: StoredEvent, replace = false): Promise<boolean> {
  const [revenue, currency, was, wasCurrency] = await amountOf(db, event);
  const result = await db.query(
    `insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, hostname, channel, country, device, props, revenue, currency, dedupe_key, was, was_currency)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11, (select channel from frondsight.sessions where site_id = $1 and id = $6)),$12,$13,$14,$15,$16,$17,$18,$19)
     on conflict (site_id, dedupe_key) where dedupe_key is not null do ${replace ? REPLACE : "nothing"} ${toCount("events", replace)}`,
    [event.siteId, event.ts, event.name, event.source, event.visitorId ?? null, event.sessionId ?? null, event.userId ?? null, event.accountId ?? null, event.path ?? null,
      event.hostname ?? null, event.channel ?? null, event.country ?? null, event.device ?? null, event.props ?? {}, revenue, currency, event.dedupe ?? null, was, wasCurrency]);
  tallyEvents(db, result.rows);
  if (result.rowCount) await waits(db, event);
  return (result.rowCount ?? 0) > 0;
}

/** Deletes events and takes them off again, because they are written or read anew. Gives back how many. */
export async function dropEvents(db: Queryable, where: string, values: unknown[]): Promise<number> {
  if (!hosted()) return (await db.query(`delete from frondsight.events where ${where}`, values)).rowCount ?? 0;
  const { rows } = await db.query(`with gone as (delete from frondsight.events where ${where} ${toCount("events", false)})
    select day, count(*) as events, sum(bytes) as bytes, count(*) filter (where browser) as browser, coalesce(sum(bytes) filter (where browser), 0) as "browserBytes" from gone group by day`, values);
  for (const { day, ...amount } of rows) tally(db, new Date(day), amount, -1);
  return rows.reduce((sum, row) => sum + row.events, 0);
}

/** What was wrong with some of them, in the order in which they were sent. */
export const inOrder = <T extends { index: number }>(...lists: T[][]) => lists.flat().sort((a, b) => a.index - b.index);

const OLDEST = Date.UTC(2000, 0, 1);
/** Reads a time the way people send it: ISO text, or a number in seconds or in milliseconds. */
export function readTime(value: unknown, now: Date): Date | string {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d{10,13}(\.\d+)?$/.test(value.trim()) ? Number(value) : null;
  if (number === null && typeof value !== "string") return "is not a date";
  // Seconds have ten digits until the year 2286, and milliseconds have had more than eleven since 1973.
  const at = number === null ? new Date((value as string).slice(0, 60)) : new Date(number >= 1e9 && number < 1e11 ? number * 1000 : number);
  if (Number.isNaN(at.getTime())) return "is not a date";
  if (at.getTime() < OLDEST) return "is before the year 2000. Send ISO 8601 text, or a number in seconds or milliseconds";
  if (at.getTime() > now.getTime() + 10 * 60_000) return "is in the future";
  return at;
}

/**
 * From when on a site keeps its visits and events: the beginning of a day where the site is, because a day goes as a whole. Null
 * when it keeps all of them. What went once does not come back, also when the time is made longer.
 */
export function keptSince({ retention_months: months, timezone = "UTC", gone_until: gone }: Pick<Site, "retention_months"> & Partial<Pick<Site, "timezone" | "gone_until">>, now: Date): Date | null {
  if (!months) return null;
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - months);
  // A month before the 31st can be a day that does not exist. It would come out later, and take a few days too many.
  if (since.getUTCDate() !== now.getUTCDate()) since.setUTCDate(0);
  const { year, month, day } = localDate(since, timezone), begin = localMidnight(year, month, day, timezone);
  return gone && gone > begin ? gone : begin;
}
/** What `dropOldData` never deletes, next to everything with revenue: leads, and what a subscription tells. */
const KEPT: readonly string[] = ["lead", ...LIFECYCLE];
/**
 * Whether a site would delete this event right away, because it no longer keeps anything from that time. With many customers
 * it is not even taken in, or a server that sends five years again and again would have them stored, counted and deleted
 * each time.
 */
export function tooOld(site: Parameters<typeof keptSince>[0], event: Pick<StoredEvent, "ts" | "name" | "revenue">, now = new Date()): boolean {
  const since = hosted() ? keptSince(site, now) : null;
  return !!since && event.ts < since && (event.revenue ?? null) === null && !KEPT.includes(event.name);
}

/** Any id that is safe to keep. A long one, or one that names a person, is replaced by its hash and still tells doubles apart. */
export const dedupeId = (id: string) => (id.length > 120 || /[\p{Cc}]/u.test(id) || !id.isWellFormed() || looksPersonal(id, true) ? sha256(id) : id);
