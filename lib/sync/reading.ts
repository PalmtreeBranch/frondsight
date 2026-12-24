/** What reading any kind of line has in common. */
import { gatherStatistics, one, quoteIdent as q, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { dedupeId, keptSince as kept } from "../ingest/event.ts";
import { whoIs } from "../payments/common.ts";
import { customersOf, numberIn } from "../payments/theirs.ts";
import type { Other } from "../payments/types.ts";
import { linkCustomers } from "../stripe/owner.ts";
import { refusal, storing, tally } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import type { Placed, Reader } from "./connection.ts";
import { leaveOut, noRoom, type Days, type Left } from "./left.ts";
import { cursorColumns, type Kind, type Line, type Mapping } from "./mapping.ts";
import { accountOf, countRows, PAGE, pages, relationOf, short } from "./rows.ts";

export interface Source extends Placed {
  id: string; site_id: string; mapping: Mapping; version: number; last_ok_at: Date | null; warnings: string[]; full_at: number | null;
  /** Somebody asked for this read. */
  asked: boolean;
  /** The last read had to stop before it was through all lines, and nothing was wrong. */
  goes_on: boolean;
}

/** How many events are new, and how many subscriptions and leads are new or have changed. */
export interface News { events: number; subscriptions: number; leads: number }
/** One read of one database. `news` grows with every page, so it is right for one that stops as well. */
export interface Reading { reader: Reader; site: Site; source: Source; warnings: Set<string>; news: News; growth: Growth; /** The payment providers that are connected, apart from Stripe. */ providers: ReadonlySet<Other>; /** The accounts come from a table of people, so each of them is a user. */ people: boolean; /** Whether it had its share and others come first. It then stops at the end of a page. */ enough(): boolean }

/** The mapping was changed or removed while it was being read. Whoever changed it starts a new read. */
export class Changed extends Error {}
/** The read had its share, or nothing more is taken in for now. A later one goes on right here. */
export class Enough extends Error {}

/** Each page is stored only while the mapping is still the one it was read with. First in the transaction, like whoever changes it. */
export async function hold(db: Queryable, source: Source) {
  if (!(await db.query("select 1 from frondsight.sources where id = $1 and version = $2 for share", [source.id, source.version])).rowCount) throw new Changed();
}

/**
 * How far a line got. `cursor_id` is there while it is being read: the row behind which it goes on, or nothing at all for one
 * whose turn comes next, which then begins as usual. A line that was read to its end has none, and one that is new has no place.
 */
interface Reached { cursor_ts: string | null; cursor_id: string | null; updated_at: Date; left_out: Left }
const SAVE = `insert into frondsight.source_cursors as c (source_id, stream, cursor_ts, cursor_id, rows_synced, left_out) values ($1, $2, $3, $4, $5, coalesce($6::jsonb, '{}'))
  on conflict (source_id, stream) do update set cursor_ts = excluded.cursor_ts, cursor_id = excluded.cursor_id, rows_synced = case when $7 then 0 else c.rows_synced end + excluded.rows_synced, left_out = coalesce($6::jsonb, c.left_out), updated_at = now()`;
/** The next read looks at these lines, or at all of them, each from where it stands. One that has no place yet is open anyway. */
export const open = (db: Queryable, sourceId: string, streams: string[] | null = null) => db.query("update frondsight.source_cursors set cursor_id = coalesce(cursor_id, '') where source_id = $1 and ($2::text[] is null or stream = any($2))", [sourceId, streams]);

const MINUTE = 60_000;
/** A row that was committed late can still turn up before a place that is only minutes old. Behind a date in the future nothing is waited for. */
const settled = ({ cursor_ts, updated_at }: Reached) => { const ago = updated_at.getTime() - Date.parse(cursor_ts!); return !(ago < 5 * MINUTE && ago > -10 * MINUTE); };

/** Asked before every page. */
export async function room(site: Site, kind: Kind) { if (await noRoom(site, kind)) throw new Enough(); }
export const dayOf = (at: Date) => at.toISOString().slice(0, 10);
/** Before this day, a hosted site keeps nothing of what `dropOldData` would take away again. */
export const keptSince = (site: Site, now: Date): Date | null => (hosted() ? kept(site, now) : null);
/** The days among these for which there is no room any more, though there is some for today. */
export async function fullDays(site: Site, dates: Date[]): Promise<Set<string>> {
  const full = new Set<string>();
  if (hosted()) for (const day of new Set(dates.map(dayOf))) {
    const no = await refusal(site, "database", new Date(day));
    if (no && no.reason !== "full") throw new Enough();
    if (no) full.add(day);
  }
  return full;
}

export interface Page {
  rows: Record<string, any>[];
  /** Stores the page, together with the place behind it. `run` says how many rows are new or have changed, and names time and id of each one that found no room. */
  store(run: (db: Queryable, leave: (at: Date, id: string) => void) => Promise<number>): Promise<number>;
}
/** The pages of a line, from where the last read stopped to the end of the table, or until it is enough. */
export async function* turn({ reader, site, source, growth, enough }: Reading, line: Line, types: Map<string, string>, select: string[], params: unknown[] = []): AsyncGenerator<Page> {
  const { stream } = line, counted = hosted(), dated = cursorColumns(stream).length > 0;
  const place = await one<Reached>("select cursor_ts, cursor_id, updated_at, left_out from frondsight.source_cursors where source_id = $1 and stream = $2", [source.id, stream.name]);
  const since = place?.cursor_ts ?? null, behind = place?.cursor_id && (dated ? since && settled(place) : true) ? place.cursor_id : null;
  const top = since === null && behind === null, first = line.kind !== "events" && !source.last_ok_at;
  let left: Left = place?.left_out ?? {}, unfinished = typeof place?.cursor_id === "string", seen = 0;
  if (counted && top) left = { ...left, seen: {} };
  const from = since === null ? -Infinity : Date.parse(since);
  /** A pass through the whole table that has to look back comes upon rows that it counted already, up to the one where it stopped. */
  let again = !!left.seen && since !== null && behind === null;
  const countedIn = (rows: Record<string, any>[]) => {
    const ids = new Set<string>();
    for (const row of again ? rows : []) {
      if (row.__cursor > since!) { again = false; break; }
      ids.add(dedupeId(String(row.__id)));
      if (row.__cursor === since && row.__id === place!.cursor_id) { again = false; break; }
    }
    return ids;
  };

  /** `end` is the last row of a page, and nothing once there are no more. */
  const save = async (db: Queryable, end: Record<string, any> | null, last: boolean, rows: number, out: Days) => {
    const next = counted ? leaveOut(left, out, last) : null;
    for (const day in next?.news) tally(db, new Date(day), { refused: next.news[day] });
    if (end) await db.query(SAVE, [source.id, stream.name, end.__cursor, last ? null : end.__id ?? "", rows, next && JSON.stringify(next.left), first && top && !seen]);
    else await db.query("update frondsight.source_cursors set cursor_id = null, left_out = coalesce($3::jsonb, left_out), updated_at = now() where source_id = $1 and stream = $2", [source.id, stream.name, next && JSON.stringify(next.left)]);
    return next?.left ?? left;
  };

  await room(site, line.kind);
  for await (const rows of pages(reader, stream, types, select, params, since, behind)) {
    // Rows without an id come last, and nothing says behind which of them to go on.
    const last = rows.length < PAGE || (!dated && rows.at(-1)!.__id === null), past = counted ? (await standing(site.workspace_id)).past ?? 0 : 0, before = countedIn(rows);
    /** Otherwise only the newest rows are looked at, and what happened before the place was there the last time. */
    const isNew = (at: Date, id: string) => (left.seen ? !before.has(id) : behind === null ? at.getTime() > from : at.getTime() >= from);
    yield { rows, async store(run) {
      const stored = await storing(site, async db => {
        await hold(db, source);
        const out: Days = {}, fresh = await run(db, (at, id) => { out[dayOf(at)] = (out[dayOf(at)] ?? 0) + (isNew(at, id) ? 1 : 0); });
        // The rows of a first read are counted while it runs. After that the last rows come again every time, and adding them up would say nothing.
        const more = line.kind === "events" ? fresh : first ? rows.length : 0;
        // The least of all, or a larger plan that came in the middle of a read would hide the rows from before it.
        if (Object.keys(out).length) await db.query("update frondsight.sources set full_at = $2 where id = $1 and (full_at is null or full_at > $2)", [source.id, past]);
        return { fresh, left: await save(db, rows.at(-1)!, last, more, out) };
      }, { together: true });
      left = stored.left; unfinished = !last; seen += rows.length;
      await growth.add(stored.fresh);
      return stored.fresh;
    } };
    if (last) break;
    if (enough()) throw new Enough();
    await room(site, line.kind);
  }
  if (unfinished || (place && left.seen)) await storing(site, async db => { await hold(db, source); await save(db, null, true, 0, {}); }, { together: true });
  // Of these lines the last rows are read again every time, so this is how many the table has. A table that is too large to count is read all the same.
  const has = seen && line.kind !== "events" ? await countRows(reader.read, line).catch(() => null) : null;
  if (has) await sql("update frondsight.source_cursors set rows_synced = $3 where source_id = $1 and stream = $2", [source.id, stream.name, has.rows]);
}

/** Asks Postgres to look at many new rows on the way, so the pages are quick while a first read still runs. */
export class Growth {
  private rows = 0;
  private seen = 0;
  async add(rows: number) { this.rows += rows; if (this.rows >= 5_000 && this.rows >= this.seen * 4) await this.look(); }
  async end() { if (this.rows >= 5_000 && this.rows > this.seen) await this.look(); }
  private async look() { this.seen = this.rows; await gatherStatistics(["events", "accounts", "users", "subscriptions", "subscription_changes", "leads"]); }
}

/** What a row said the last time, so that one that says the same again costs nothing. */
export const markOf = (value: unknown) => sha256(JSON.stringify(value)).slice(0, 24);

/** Who a customer is here that a row names the way its payment provider does. */
export const payersOf = ({ providers }: Reading, customer: string | null) => customersOf(customer, providers);
/** Whose the customers of payment providers are, as the rows of one line say it. A row that only names a subscription says it too, because the provider knows who pays for that. */
export async function linkPayers(db: Queryable, { reader, site, source, warnings }: Reading, { stream }: Line<"accounts"> | Line<"subscriptions">, pairs: [customer: string, account: string][]) {
  const table = relationOf(stream.table).sql, named = async (column: string, values: string[]) => (await reader.read(`select distinct ${table}.${q(column)}::text as value, ${short(accountOf(stream))} as account from ${table} where ${table}.${q(column)}::text = any($1)`, [values])) as { value: string; account: string }[];
  const others = await linkCustomers(db, site.id, pairs, source.id, async customers => {
    // A table writes them as the provider does, and two providers can have the same number.
    const written = customers.map(customer => [whoIs(customer)?.id ?? customer, customer] as const), of = (value: string) => written.filter(([id]) => id === value).map(([, customer]) => customer);
    const paid = "stripe_subscription" in stream && stream.stripe_subscription ? new Map((await db.query("select id, customer_id as customer from frondsight.subscriptions where site_id = $1 and source not in ('sync', 'server') and customer_id = any($2)", [site.id, customers])).rows.map(row => [numberIn(row.id), row.customer as string])) : new Map<string, string>();
    return [
      ...(stream.stripe_customer ? await named(stream.stripe_customer, written.map(([id]) => id)) : []).flatMap(row => of(row.value).map((customer): [string, string] => [customer, row.account])),
      ...("stripe_subscription" in stream && stream.stripe_subscription && paid.size ? await named(stream.stripe_subscription, [...paid.keys()]) : []).map((row): [string, string] => [paid.get(row.value)!, row.account]),
    ];
  });
  if (others) warnings.add(`${stream.name}: some customers of your payment provider already belong to another account, and stay there.`);
}
