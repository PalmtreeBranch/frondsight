import { gatherStatistics, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetKept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { ruleFor, type ChannelRule } from "../ingest/channel.ts";
import { TAGS } from "../links.ts";
import { billingReady } from "../operator.ts";
import { ask, step } from "../query/ask.ts";
import { notExcluded } from "../query/filters.ts";
import { isoDate, localMidnight } from "../query/range.ts";
import { standingOf, WORKSPACE } from "../workspace/standing.ts";
import { placeOf, rowFor, tidy, type Row } from "./clean.ts";
import type { Opened } from "./files.ts";
import { lookThrough, type Look } from "./look.ts";
import type { Came } from "./origins.ts";
import { linesIn, piecesOf } from "./pieces.ts";
import { allowed, dayText, planOf, type Choice, type Held, type Plan, type There } from "./plan.ts";
import { Pause } from "./reader.ts";
import { COUNTS, DAY_ROWS, each, howMany, joined, KINDS, moveDay, shared, shares, SOURCES, without, type Days, type Kind, type Line, type Source } from "./rows.ts";

/**
 * Totals from another tool on their way into the database. They arrive in pieces, nobody waits for them, and nothing of them
 * counts until all are there: then the days are settled while the row of the site is locked, so no day ever counts twice.
 */
const ROOM = { workspace: 1_000_000, trial: 200_000 }, IMPORTS = 50, UNFINISHED = 5;
/** An import that has stopped waits so many days for somebody. Then it counts with what is there, or goes when not one day is whole, and its key goes with it. */
export const PATIENCE = 30;
/** So many questions a minute a service takes from us, more or less. */
const PACE: Partial<Record<Source, number>> = { datafast: 55 };

/** What an import keeps for itself. Nothing in it comes out of the file. */
export interface Progress {
  /** Tells whether it is the same file as before. */ mark?: string;
  /** The imports that give way where both have a day. */ take?: number[];
  /** The days it was made for. It gets them back when an import that took some of them goes. */ wants?: Days;
  /** Everything has arrived: so many pieces, and up to this day equal rows are added up. */ all?: number; settled?: string;
  /** It is being taken back. */ leaving?: true;
  /** How far a reader with a key is: for itself, for the page, how many answers were stored, until when it has to wait, and how often it had to in a row. */
  cursor?: unknown; done?: number; of?: number; step?: number; wait?: string; tries?: number;
  /** From this day on everything is there, except the lists that it is reading just now. So it can count as it is when the key ends. */ whole?: string; open?: Kind[];
  /** What it left out, in sentences, and the day from which on there was room. */ notes?: string[]; room?: string;
  /** What the website is called over there. */ name?: string;
  /** Where customers came from is asked for first: how far that is, and how many have come along. */ customers?: { at?: unknown }; people?: number;
  /** It is ready or has stopped, and nobody has been told yet. */ tell?: true;
  /** Since when it has been standing still, and that nobody but the time let it count. */ stopped?: string; alone?: true;
}
export interface Stored { id: number; site_id: string; source: Source; first_day: string; last_day: string; days: string | null; ready: boolean; pieces: number[]; rows: number; timezone: string | null; secret_enc: string | null; state: Progress; error: string | null; created_at: Date }

/** Postgres gives the days back with the end not counted. */
const rangesOf = (days: Days) => `{${days.map(([first, last]) => `[${first},${last}]`).join(",")}}`;
export const daysOf = ({ days, first_day, last_day }: Pick<Stored, "days" | "first_day" | "last_day">): Days => (days === null ? [[first_day, last_day]] : [...days.matchAll(/\[([\d-]{10}),([\d-]{10})\)/g)].map(([, first, end]) => [first, moveDay(end, -1)]));

/** The first and the last day go along, for whoever only wants to know about when it was. */
const setDays = (db: Queryable, id: number, days: Days) => db.query("update frondsight.imports set days = x.days, first_day = coalesce(lower(x.days), first_day), last_day = coalesce(upper(x.days) - 1, last_day) from (select $2::datemultirange as days) x where id = $1", [id, rangesOf(days)]);
const midnight = (day: string, timeZone: string) => { const [year, month, date] = day.split("-").map(Number); return localMidnight(year, month, date, timeZone); };

type Ask = (text: string, values: unknown[]) => Promise<any[]>;
const within = (db: Queryable): Ask => async (text, values) => (await db.query(text, values)).rows;

/** The first day that FrondSight counted itself, and whether the days after it look like somebody trying it out. */
async function ownDays(site: Site, ask: Ask, own: Stored | undefined): Promise<There["own"]> {
  const visits = `from frondsight.sessions s where s.site_id = $1 and ${notExcluded("s")} and s.started_at >= $2`, tz = site.timezone;
  const next = async (from: string): Promise<string | null> => { const [there] = await ask(`select s.started_at as at ${visits} order by s.started_at limit 1`, [site.id, midnight(from, tz)]); return there ? isoDate(there.at, tz) : null; };
  const seen = await next("1970-01-02"), first = own && (!seen || own.first_day < seen) ? own.first_day : seen;
  if (!first) return null;
  const [{ n }] = await ask(`select count(*) as n ${visits} and s.started_at < $3`, [site.id, midnight(first, tz), midnight(moveDay(first, 1), tz)]);
  // The sums of visits that became too old were real ones, or nobody would have kept them for so long.
  for (let day = first, i = 0; !own && i < 10; i++) {
    const then = await next(moveDay(day, 1));
    if (!then) break;
    if (howMany([[day, then]]) > 8) return { first, visits: n, again: then };
    day = then;
  }
  return { first, visits: n, again: null };
}

/** How many rows a workspace has room for, and less than none are left when it has too many. What is being taken back does not count any more, and neither do our own sums. */
async function roomOf(site: Site, ask: Ask): Promise<There["room"]> {
  if (!hosted()) return null;
  const [row] = await ask(`${WORKSPACE} where w.id = $1`, [site.workspace_id]), most = standingOf(row, row, billingReady()).state === "trial" ? ROOM.trial : ROOM.workspace;
  const [{ n }] = await ask("select coalesce(sum(i.rows), 0) as n from frondsight.imports i join frondsight.sites s on s.id = i.site_id where s.workspace_id = $1 and s.closed_at is null and i.source <> 'own' and not i.state ? 'leaving'", [site.workspace_id]);
  return { most, left: most - n };
}

const importsOf = (site: Site, ask: Ask): Promise<Stored[]> => ask("select * from frondsight.imports where site_id = $1 order by id desc", [site.id]);
const heldBy = (one: Stored): Held => ({ id: one.id, source: one.source, days: daysOf(one), ready: one.ready, rows: one.rows, ...(one.ready ? {} : { mark: one.state.mark }) });

async function look(site: Site, ask: Ask, now: Date): Promise<There & { stored: Stored[] }> {
  const stored = (await importsOf(site, ask)).filter(one => !one.state.leaving), room = await roomOf(site, ask);
  return { today: isoDate(now, site.timezone), own: await ownDays(site, ask, stored.find(({ source }) => source === "own")), imports: stored.map(heldBy), room: room && { ...room, left: Math.max(0, room.left) }, stored };
}
/** What a page has to know before somebody chooses a file: which days are there already, and how much room is left. */
export async function whatIsThere(site: Site, now = new Date()): Promise<There> {
  const { stored: _, ...there } = await look(site, (text, values) => ask(site.id, text, values), now);
  return there;
}

export interface Import {
  id: number; source: Source; /** Who counted, as the page calls them, and which website or property it was over there. */ name: string; about: string | null;
  /** "arriving" as long as pieces or answers come in, "settling" while the last sums are made, "leaving" while it is being taken back. */
  status: "arriving" | "settling" | "ready" | "leaving";
  days: Days; rows: number; timezone: string | null;
  /** Of a reader with a key: how far it is from 0 to 1, until when it waits, what went wrong last, and what it left out. An error without a time to wait for needs a person. */
  byKey: boolean; done: number | null; waits: string | null; error: string | null; notes: string[];
  /** The same in questions, and how many minutes are left when nothing gets in the way. */ asked: { done: number; of: number; minutes: number | null } | null;
  /** When nobody does anything about the error, it ends at this moment by itself: it counts with what is there when that is `enough`, and goes when it is not. */ ends: string | null;
  /** How many customers came along with their sources. */ customers: number | null;
  /** Whether it can count with what is there by now. */ enough: boolean; /** It is ready or has stopped, and no mail has gone out about it yet. */ untold: boolean;
  at: Date;
}
/** Everything that was brought in, the newest first, without our own sums. */
export async function listImports(site: Site): Promise<Import[]> {
  return (await importsOf(site, (text, values) => ask(site.id, text, values))).filter(({ source }) => source !== "own").map(one => {
    const { state } = one, status = state.leaving ? "leaving" : one.ready ? "ready" : state.all === undefined ? "arriving" : "settling", { done = 0, of = 0 } = status === "arriving" ? state : {}, pace = PACE[one.source];
    return {
      id: one.id, source: one.source, name: SOURCES[one.source], about: state.name ?? null, status, days: daysOf(one), rows: one.rows, timezone: one.timezone,
      byKey: !!one.secret_enc, done: of ? Math.min(1, done / of) : null, asked: of ? { done, of, minutes: pace ? Math.ceil(Math.max(0, of - done) / pace) : null } : null, waits: state.wait ?? null, error: one.error,
      notes: [...(state.notes ?? []), ...(state.room ? [`There was room from ${dayText(state.room)} on.`] : [])], enough: status === "arriving" && !!state.whole, untold: !!state.tell, at: one.created_at,
      ends: state.stopped ? new Date(Date.parse(state.stopped) + PATIENCE * 86_400_000).toISOString() : null, customers: state.people ?? null,
    };
  });
}

/** Whoever holds the site decides about its days, one after the other. */
const holdSite = async (db: Queryable, site: Site) => { if (!(await db.query("select 1 from frondsight.sites where id = $1 and closed_at is null for no key update", [site.id])).rowCount) throw new Error("This site no longer exists."); };
const holdImport = async (db: Queryable, site: Site, id: number): Promise<Stored | undefined> => (await db.query("select * from frondsight.imports where id = $1 and site_id = $2 and source <> 'own' for update", [id, site.id])).rows[0];
const note = (db: Queryable, id: number, state: Progress) => db.query("update frondsight.imports set state = state || $2 where id = $1", [id, JSON.stringify(state)]);
const GONE = "This import was taken back. Load the page again.";

export interface Beginning {
  source: Exclude<Source, "own">; /** `plan.days`. */ days: Days; /** `look.mark`. */ mark: string; /** The imports that give way, as in the choice that made the plan. */ take?: number[];
  by?: string | null; timezone?: string | null; /** Sealed with `encrypt`, for a reader with a key. */ secret?: string; state?: Progress;
}
/**
 * Makes room for an import, and gives back its id and which pieces of it are there already: when the same file is brought for
 * the same days once more, it goes on where it was, and so does a reader that gets a new key for the same website. The days are
 * looked at again here, whatever the page showed.
 */
export async function beginImport(site: Site, { source, days, mark, take = [], by = null, timezone = null, secret, state = {} }: Beginning, now = new Date()): Promise<{ id: number; days: Days; pieces: number[] }> {
  return tx(async db => {
    await holdSite(db, site);
    const there = await look(site, within(db), now), open = there.stored.filter(one => !one.ready && one.source !== "own"), mine = allowed(joined(days), there, take).days, text = rangesOf(mine);
    if (!mine.length) throw new Error("There is no day left to bring in. FrondSight has all of them, or another import has.");
    const same = open.find(one => one.state.mark === mark && one.source === source && !one.secret_enc === !secret);
    if (same && rangesOf(daysOf(same)) === text) {
      await db.query("update frondsight.imports set state = (state - '{wait,tries,tell,stopped}'::text[]) || $2, error = null, secret_enc = coalesce($3, secret_enc) where id = $1", [same.id, JSON.stringify({ take, ...(state.customers && !same.state.customers && same.state.people === undefined ? { customers: {} } : {}) }), secret ?? null]);
      return { id: same.id, days: mine, pieces: same.pieces };
    }
    // The same file for other days begins anew.
    if (same) await note(db, same.id, { leaving: true });
    if (there.room && there.room.left + (same?.rows ?? 0) <= 0) throw new Error("There is no room left for an import. Take another one back first.");
    if (hosted() && open.length - (same ? 1 : 0) >= UNFINISHED) throw new Error("Several imports of this site are not complete yet. Take one of them back first.");
    const { n } = (await db.query("select count(*) as n from frondsight.imports where site_id = $1", [site.id])).rows[0];
    if (hosted() && n >= IMPORTS) throw new Error(`A site has room for ${IMPORTS} imports. Take one back that you no longer need.`);
    const { id } = (await db.query("insert into frondsight.imports (site_id, source, first_day, last_day, days, created_by, timezone, secret_enc, state) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id",
      [site.id, source, mine[0][0], mine.at(-1)![1], text, by, timezone && /^[\w+/-]{1,60}$/.test(timezone) ? timezone : null, secret ?? null, JSON.stringify({ ...state, mark, take })])).rows[0];
    return { id, days: mine, pieces: [] };
  });
}

const TYPES: Record<keyof Row, string> = { day: "date", kind: "text", value: "text", rest: "boolean", channel: "text", auto_channel: "text", referrer_host: "text", ...Object.fromEntries(TAGS.map(tag => [tag, "text"])) as Record<(typeof TAGS)[number], string>, visitors: "integer", visits: "integer", pageviews: "integer", bounces: "integer", seconds: "bigint", events: "integer" };
const NAMES = Object.keys(TYPES) as (keyof Row)[];
/** Lines of a file or an answer as rows, inside the transaction that also notes how far it is. Every text goes through the guard here, whoever sent it. */
async function add(db: Queryable, site: Site, one: Stored, lines: Line[]): Promise<number> {
  const chosen = each(daysOf(one)), place = placeOf(site), rows = lines.flatMap(line => { const mine = chosen.has(line.day) ? tidy(line) : null; return mine ? [rowFor(mine, place)] : []; });
  if (!rows.length) return 0;
  await db.query(`insert into frondsight.imported (import_id, site_id, ${NAMES.join(", ")}) select $1, $2, * from unnest(${NAMES.map((name, i) => `$${i + 3}::${TYPES[name]}[]`).join(", ")})`, [one.id, site.id, ...NAMES.map(name => rows.map(row => row[name]))]);
  return rows.length;
}
/** Stands at the end of a transaction, because it holds the workspace: two at once cannot both take the last of the room. */
async function roomLeft(db: Queryable, site: Site): Promise<{ left: number; full: Error } | null> {
  if (!hosted()) return null;
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [site.workspace_id]);
  const { most, left } = (await roomOf(site, within(db)))!;
  return { left, full: new Error(`Your workspace has room for ${most.toLocaleString("en")} rows of history${most === ROOM.trial ? " during the trial" : ""}. Choose fewer days, or take back an import that you no longer need.`) };
}

/** Lets go of the days before `first`. */
async function cutTo(db: Queryable, one: Stored, first: string): Promise<Days> {
  const days = shared(daysOf(one), [[first, "9999-12-31"]]), { rowCount } = await db.query("delete from frondsight.imported where import_id = $1 and day < $2", [one.id, first]);
  if (days.length) await setDays(db, one.id, days);
  await db.query("update frondsight.imports set rows = rows - $2 where id = $1", [one.id, rowCount]);
  return days;
}
/** A reader with a key finds out only on the way how much there is. When the room is full its oldest days go, with a few more than needed, because the next answer comes soon. */
async function makeFit(db: Queryable, site: Site, one: Stored) {
  const room = await roomLeft(db, site);
  if (!room || room.left >= 0) return;
  const { rows } = await db.query("select d.day, count(*) as n from frondsight.imported d where d.import_id = $1 group by 1 order by 1", [one.id]) as { rows: { day: string; n: number }[] };
  let more = -room.left + Math.ceil(rows.reduce((sum, { n }) => sum + n, 0) / 20);
  const last = rows.find(({ n }) => (more -= n) <= 0)?.day;
  // Then only a person can make room.
  if (!last || last >= daysOf(one).at(-1)![1]) throw new Pause(room.full.message);
  await cutTo(db, one, moveDay(last, 1));
  await note(db, one.id, { room: moveDay(last, 1) });
}

/** Stores one piece of a file. One that is there already is fine, so a page that heard nothing may send it again. */
export async function takePiece(site: Site, id: number, n: number, text: string): Promise<void> {
  if (!Number.isInteger(n) || n < 0 || n > 20_000) throw new Error("This piece has no number.");
  const lines = linesIn(text);
  await tx(async db => {
    const one = await holdImport(db, site, id);
    if (!one || one.state.leaving || one.secret_enc) throw new Error(GONE);
    // Once the sums are being made, only what was missing can still come in.
    if (one.ready || one.pieces.includes(n) || n >= (one.state.all ?? Infinity)) return;
    const rows = await add(db, site, one, lines);
    await db.query("update frondsight.imports set pieces = array_append(pieces, $2::integer), rows = rows + $3 where id = $1", [id, n, rows]);
    const room = rows ? await roomLeft(db, site) : null;
    if (room && room.left < 0) throw room.full;
  });
}
/**
 * The same for a reader with a key: what one answer held, together with where it goes on from. Without a `cursor` everything has
 * arrived. `from` is the number of the step that it began with, because two may ask for the same thing at the same moment, and only
 * one of them may store it. `drop` are lists that turned out to be of no use. False when nothing was stored.
 */
export async function keepAnswer(site: Site, id: number, lines: Line[], { cursor, ...state }: Progress, { from = 0, drop = [] }: { from?: number; drop?: Kind[] } = {}): Promise<boolean> {
  return tx(async db => {
    const one = await holdImport(db, site, id);
    if (!one || one.ready || one.state.leaving || one.state.all !== undefined || (one.state.step ?? 0) !== from) return false;
    const rows = await add(db, site, one, lines), { rowCount } = drop.length ? await db.query("delete from frondsight.imported where import_id = $1 and kind = any($2)", [id, drop]) : { rowCount: 0 };
    await db.query("update frondsight.imports set state = (state - '{wait,tries,whole,open,stopped}'::text[]) || $2, rows = rows + $3, error = null where id = $1", [id, JSON.stringify({ ...state, step: from + 1, ...(cursor === undefined ? { all: 0 } : { cursor }) }), rows - rowCount!]);
    if (rows) await makeFit(db, site, one);
    return true;
  });
}
/** Stores some customers in the transaction that is given, and says how many of them were not there yet. The first word about a customer counts. */
export type KeepCustomers = (db: Queryable, site: Site, rows: Came[]) => Promise<number>;
/** The same for customers that a reader brought along, together with where it goes on. Without `at` they were the last ones. */
export const keepCustomers = (site: Site, id: number, rows: Came[], at: unknown, { from = 0, keep, note: said }: { from?: number; keep: KeepCustomers; /** What the page has to say about it. */ note?: string }): Promise<boolean> => tx(async db => {
  const one = await holdImport(db, site, id);
  if (!one || one.ready || one.state.leaving || !one.state.customers || (one.state.step ?? 0) !== from) return false;
  const people = (one.state.people ?? 0) + (rows.length ? await keep(db, site, rows) : 0);
  await db.query("update frondsight.imports set state = (state - '{wait,tries,customers,stopped}'::text[]) || $2, error = null where id = $1", [id, JSON.stringify({ step: from + 1, people, ...(at === undefined ? {} : { customers: { at } }), ...(said ? { notes: [...(one.state.notes ?? []), said] } : {}) })]);
  return true;
});
/** Notes why a reader stopped: until a moment, or until somebody does something about it, who has to be told then. Without a text nothing is wrong, and it only waits. */
export const noteTrouble = (site: Site, id: number, error: string | null, wait?: Date, now = new Date()) => tx(db => db.query("update frondsight.imports set error = $3, state = (state - 'wait') || $4 || case when $3::text is null then '{}' else jsonb_build_object('tries', coalesce((state->>'tries')::integer, 0) + 1) end where id = $1 and site_id = $2 and not ready and not state ? 'leaving'", [id, site.id, error?.slice(0, 500) ?? null, JSON.stringify(wait ? { wait: wait.toISOString() } : { tell: true, stopped: now.toISOString() })]));
/** Somebody has been told that it is ready or has stopped. */
export const toldOf = (site: Site, id: number) => tx(db => db.query("update frondsight.imports set state = state - 'tell' where id = $1 and site_id = $2", [id, site.id]));
/** Asks again at once, after somebody changed something at the other end. */
export const tryAgain = (site: Site, id: number) => tx(db => db.query("update frondsight.imports set error = null, state = state - '{wait,tries,tell,stopped}'::text[] where id = $1 and site_id = $2 and not ready", [id, site.id]));
/** Another key in place of the first one, sealed. `newKey` asks before whether it is for the same website. */
export const giveKey = (site: Site, id: number, secret: string) => tx(db => db.query("update frondsight.imports set secret_enc = $3, error = null, state = state - '{wait,tries,tell,stopped}'::text[] where id = $1 and site_id = $2 and not ready and secret_enc is not null", [id, site.id, secret]));

/**
 * Lets an import count with what a reader has brought so far, for when the key ended in the middle. Days and lists that are not
 * whole go. After it `finishImport` does the rest. It throws when nothing is whole yet. `alone` is for the background, when
 * nobody has cared for it long enough, and then a mail says so.
 */
export async function countAsIs(site: Site, id: number, alone = false): Promise<void> {
  await tx(async db => {
    const one = await holdImport(db, site, id);
    if (!one || one.state.leaving) throw new Error(GONE);
    if (one.ready || one.state.all !== undefined) return;
    if (!one.state.whole) throw new Error("Not one day of this import is complete yet, so nothing of it can count.");
    await cutTo(db, one, one.state.whole);
    const { rowCount } = one.state.open?.length ? await db.query("delete from frondsight.imported where import_id = $1 and kind = any($2)", [id, one.state.open]) : { rowCount: 0 };
    await db.query("update frondsight.imports set secret_enc = null, error = null, rows = rows - $2, state = (state - '{wait,tries,cursor,whole,open,tell,stopped}'::text[]) || $3 where id = $1", [id, rowCount, JSON.stringify({ all: 0, ...(alone ? { alone, notes: [...(one.state.notes ?? []), `It stood still for ${PATIENCE} days, so what was there by then counts.`] } : {}) })]);
  });
}

const EQUAL = ["day", "kind", "value", "rest", "channel", "auto_channel", "referrer_host", ...TAGS];
/** 2,147,483,647 is the most that an integer holds. */
const sums = (from: string) => COUNTS.map(name => (name === "seconds" ? `sum(${from}.${name})::bigint` : `least(sum(${from}.${name}), 2147483647)::integer`)).join(", ");
/** A visit has one of each. So when a list has fewer visits than the day, the others are not known, and of a source or a page not told. */
const UNKNOWN: Kind[] = ["country", "device", "browser", "os"], UNTOLD: Kind[] = ["source", "entry", "exit"], PARTS = [...UNKNOWN, ...UNTOLD];
/** Which of them this import has at all. A file without browsers says nothing about them, and not that they are unknown. */
const partsOf = async (db: Queryable, site: Site, id: number): Promise<Kind[]> => (await db.query("select kind from unnest($3::text[]) as l (kind) where exists (select 1 from frondsight.imported d where d.site_id = $1 and d.kind = l.kind and d.import_id = $2)", [site.id, id, PARTS])).rows.map(({ kind }) => kind);
/** So many days at once are less than a second of work, even when every one of them is full. */
const WINDOW = 10;

/** Makes the rows of some days what they have to be: each thing once, nothing missing in silence, and no more rows than a day has room for. Gives back by how many rows it changed. */
async function settle(db: Queryable, site: Site, id: number, first: string, last: string, parts: Kind[]): Promise<number> {
  const here = "d.site_id = $1 and d.import_id = $2 and d.kind = any($3) and d.day between $4 and $5", all = [site.id, id, KINDS, first, last];
  const rows = async () => (await db.query(`select d.day, d.kind, count(*) as n from frondsight.imported d where ${here} group by 1, 2`, all)).rows as { day: string; kind: Kind; n: number }[], count = (list: { n: number }[]) => list.reduce((sum, { n }) => sum + n, 0);
  const before = await rows();
  if (!before.length) return 0;
  // A list can hold visitors and no visits. Then the visits of the others are not known either, and only visitors are compared.
  await db.query(`with whole as (select d.day, ${COUNTS.map(name => `sum(d.${name}) as ${name}`).join(", ")} from frondsight.imported d where ${here} and d.kind = 'all' group by 1),
      known as (select d.day, d.kind, ${COUNTS.map(name => `sum(d.${name}) as ${name}`).join(", ")} from frondsight.imported d where ${here} and d.kind = any($6) group by 1, 2),
      left_over as (select w.day, l.kind, w.visits = 0 as bare, coalesce(k.visits, 0) = 0 and coalesce(k.visitors, 0) > 0 as plain, ${COUNTS.map(name => `greatest(0, w.${name} - coalesce(k.${name}, 0)) as ${name}`).join(", ")}
        from whole w cross join unnest($6::text[]) as l (kind) left join known k on k.day = w.day and k.kind = l.kind)
    insert into frondsight.imported (import_id, site_id, day, kind, rest, visitors, visits, pageviews, bounces, seconds) select $2, $1, day, kind, kind = any($7), visitors, ${["visits", "pageviews", "bounces", "seconds"].map(name => `case when plain then 0 else ${name} end`).join(", ")}
    from left_over where case when plain or bare then visitors > 0 else visits > 0 end`, [...all, parts, UNTOLD]);
  await db.query(`with doubles as (select ${EQUAL.map(name => `d.${name}`).join(", ")}, array_agg(d.id) as ids, ${COUNTS.map(name => `sum(d.${name}) as ${name}`).join(", ")} from frondsight.imported d where ${here} group by ${EQUAL.map(name => `d.${name}`).join(", ")} having count(*) > 1),
      gone as (delete from frondsight.imported d using (select unnest(ids) as id from doubles) x where d.id = x.id)
    insert into frondsight.imported (import_id, site_id, ${EQUAL.join(", ")}, ${COUNTS.join(", ")}) select $2, $1, ${EQUAL.join(", ")}, ${COUNTS.map(name => (name === "seconds" ? name : `least(${name}, 2147483647)`)).join(", ")} from doubles`, all);
  const merged = await rows(), days = Map.groupBy(merged, ({ day }) => day);
  let folded = false;
  for (const [day, kinds] of days) {
    if (count(kinds) <= DAY_ROWS) continue;
    folded = true;
    const kept = shares(kinds.map(({ n }) => n));
    for (const [i, { kind, n }] of kinds.entries()) if (kept[i] < n) await db.query(`with ranked as (select d.id, d.rest or row_number() over (partition by d.rest order by d.visitors desc, d.pageviews + d.events desc, d.id) > $5 as small from frondsight.imported d where d.site_id = $1 and d.import_id = $2 and d.kind = $3 and d.day = $4),
        gone as (delete from frondsight.imported d using ranked r where r.small and d.id = r.id returning d.*)
      insert into frondsight.imported (import_id, site_id, day, kind, rest, channel, auto_channel, ${COUNTS.join(", ")}) select $2, $1, $4, $3, true, g.channel, g.auto_channel, ${sums("g")} from gone g group by g.channel, g.auto_channel`, [site.id, id, kind, day, kept[i]]);
  }
  return count(folded ? await rows() : merged) - count(before);
}

/** Makes the rows of some days what they have to be while others are still being read, so that a crowded day takes no more room than it gets. */
export async function settleDays(site: Site, id: number, first: string, last: string): Promise<void> {
  for (let from = first; from <= last; from = moveDay(from, WINDOW)) await step(site.id, async db => {
    const one = await holdImport(db, site, id);
    if (!one || one.ready || one.state.leaving) return;
    await db.query("update frondsight.imports set rows = rows + $2 where id = $1", [id, await settle(db, site, id, from, [moveDay(from, WINDOW - 1), last].sort()[0], await partsOf(db, site, id))]);
  });
}

export type Finish = { ready: true; days: Days; /** Days that were free when it began, and are not any more. */ lost: Days } | { ready: false; /** How far it is, from 0 to 1. */ done: number; /** Pieces that have to be sent again. */ missing: number[] };
/**
 * Once every piece has arrived: adds up what belongs together, some days at a time, and then lets the import count. It stops after
 * `forMs` and says how far it is. Whoever calls it again goes on there, and the background work does when nobody does.
 */
export async function finishImport(site: Site, id: number, { pieces, forMs = 20_000, now = new Date() }: { /** How many pieces the page has sent. */ pieces?: number; forMs?: number; now?: Date } = {}): Promise<Finish> {
  const until = performance.now() + forMs;
  let parts: Kind[] | undefined;
  for (;;) {
    const at = await step(site.id, async (db): Promise<Finish | null> => {
      const one = await holdImport(db, site, id);
      if (!one || one.state.leaving) throw new Error(GONE);
      const days = daysOf(one);
      if (one.ready) return { ready: true, days, lost: [] };
      const all = one.state.all ?? pieces;
      if (all === undefined) return { ready: false, done: 0, missing: [] };
      const there = new Set(one.pieces), missing = Array.from({ length: all }, (_, i) => i).filter(i => !there.has(i));
      if (missing.length) return { ready: false, done: 0, missing };
      const [first, last] = [days[0][0], days.at(-1)![1]], from = one.state.settled ? moveDay(one.state.settled, 1) : first;
      if (from > last) return null;
      const next = shared(days, [[from, "9999-12-31"]])[0], to = [moveDay(next[0], WINDOW - 1), last].sort()[0], change = await settle(db, site, id, next[0], to, (parts ??= await partsOf(db, site, id)));
      await db.query("update frondsight.imports set state = state || $2, rows = rows + $3 where id = $1", [id, JSON.stringify({ all, settled: to }), change]);
      return { ready: false, done: howMany([[first, to]]) / howMany([[first, last]]), missing: [] };
    });
    if (at === null) return letCount(site, id, now);
    if (at.ready || at.missing.length || !at.done || performance.now() > until) return at;
  }
}

/** The moment from which an import counts. Everything about days is asked once more, because others may have been quicker. */
async function letCount(site: Site, id: number, now: Date): Promise<Finish> {
  const { rows, ...finished } = await step(site.id, async db => {
    await holdSite(db, site);
    const one = await holdImport(db, site, id);
    if (!one || one.state.leaving) throw new Error(GONE);
    const wanted = daysOf(one), there = await look(site, within(db), now), { days, taken } = one.ready ? { days: wanted, taken: [] } : allowed(wanted, there, one.state.take);
    if (one.ready) return { ready: true as const, days, lost: [], rows: 0 };
    for (const other of taken) await setDays(db, other.id, without(there.imports.find(({ id }) => id === other.id)!.days, days));
    await setDays(db, id, days);
    // Days that another import has by now come back to this one when that one goes.
    await db.query("update frondsight.imports set ready = true, secret_enc = null, error = null, state = (state - '{mark,take,all,settled,cursor,done,of,step,wait,tries,whole,open,customers,stopped,alone}'::text[]) || $2 where id = $1", [id, JSON.stringify({ wants: wanted, ...(one.secret_enc || one.state.alone ? { tell: true } : {}) })]);
    return { ready: true as const, days, lost: without(wanted, days), rows: one.rows };
  });
  forgetKept(site.id);
  // A table that was small a moment ago is read in the wrong way until Postgres has looked at it.
  if (rows > 1_000) await gatherStatistics(["imported"]);
  return finished;
}

const AT_ONCE = 20_000;
/**
 * Takes an import back. Nothing of it counts from the first moment on, days that it took over go back to the import that had them,
 * and its rows are deleted in steps. False means that there is more to delete: call it again, or leave it to the background work.
 */
export async function takeBack(site: Site, id: number, { forMs = 20_000, refused }: { forMs?: number; /** What is said about one that counts already, to somebody who may only end one that does not. */ refused?: string } = {}): Promise<boolean> {
  const until = performance.now() + forMs, there = await step(site.id, async db => {
    await holdSite(db, site);
    const one = await holdImport(db, site, id);
    if (!one) return false;
    if (one.state.leaving) return true;
    if (refused && one.ready) throw new Error(refused);
    await db.query("update frondsight.imports set ready = false, secret_enc = null, state = '{\"leaving\": true}' where id = $1", [id]);
    let free = one.ready ? daysOf(one) : [];
    // The newest one was the one that somebody preferred.
    const others = (await importsOf(site, within(db))).filter(other => other.ready && other.id !== id && other.source !== "own");
    for (const other of others) free = without(free, daysOf(other));
    for (const other of others) {
      const back = shared(free, other.state.wants ?? []);
      if (!back.length) continue;
      await setDays(db, other.id, joined([...daysOf(other), ...back]));
      free = without(free, back);
    }
    return true;
  });
  forgetKept(site.id);
  while (there) {
    const gone = await step(site.id, async db => {
      const { rowCount } = await db.query("delete from frondsight.imported where id in (select id from frondsight.imported where import_id = $1 limit $2)", [id, AT_ONCE]);
      if (rowCount! < AT_ONCE) await db.query("delete from frondsight.imports where id = $1 and site_id = $2 and state ? 'leaving'", [id, site.id]);
      return rowCount!;
    });
    if (gone < AT_ONCE) break;
    if (performance.now() > until) return false;
  }
  return true;
}

/** Where a sum goes. No sum knows the first page of its visits, so one of our own that stands under the channel of a rule for first pages stays there for as long as there is such a rule. */
const channelOf = (rules: ChannelRule[], row: { own: boolean; channel: string | null; auto_channel: string | null } & Record<"referrer_host" | "utm_source" | "utm_medium" | "utm_campaign", string | null>) => rules.find(rule => (rule.field === "landing_path" ? row.own && rule.channel === row.channel : ruleFor([rule], row)))?.channel ?? row.auto_channel;
/** After the rules for channels were changed, the sources of imports stand under them too. Some days at a time, like every other row. Gives back how many rows moved. */
export async function sortImported(siteId: string, rules: ChannelRule[]): Promise<number> {
  let moved = 0;
  for (let from: string | null = "1900-01-01"; from;) {
    const first: string = from, [some, next] = await step(siteId, async (db): Promise<[number, string | null]> => {
      const { day } = (await db.query("select min(day)::text as day from frondsight.imported where site_id = $1 and kind = 'source' and day >= $2", [siteId, first])).rows[0];
      if (!day) return [0, null];
      const { rows } = await db.query("select i.source = 'own' as own, d.channel, d.auto_channel, d.referrer_host, d.utm_source, d.utm_medium, d.utm_campaign, array_agg(d.id) as ids from frondsight.imported d join frondsight.imports i on i.id = d.import_id where d.site_id = $1 and d.kind = 'source' and d.day between $2 and $3 and not d.rest group by 1, 2, 3, 4, 5, 6, 7", [siteId, day, moveDay(day, 30)]);
      const wrong = rows.map(row => ({ ids: row.ids as number[], channel: channelOf(rules, row), had: row.channel })).filter(({ channel, had }) => channel !== had);
      if (wrong.length) await db.query("update frondsight.imported d set channel = x.channel from unnest($1::bigint[], $2::text[]) as x (id, channel) where d.id = x.id", [wrong.flatMap(({ ids }) => ids), wrong.flatMap(({ ids, channel }) => ids.map(() => channel))]);
      return [wrong.reduce((sum, { ids }) => sum + ids.length, 0), moveDay(day, 31)];
    });
    moved += some; from = next;
  }
  if (moved) forgetKept(siteId);
  return moved;
}

/** Everything at once, for a terminal: looks, plans, stores and lets it count. `say` hears what a page would show. Nothing is stored when `say` gives back false. */
export async function bringIn(site: Site, opened: Opened, { source, choice, by, say, now = new Date() }: { source?: Exclude<Source, "own">; choice?: Choice; by?: string; say?: (found: Look, there: There, plan: Plan) => boolean | void; now?: Date } = {}): Promise<{ id: number; days: Days; lost: Days } | null> {
  const found = await lookThrough(opened), there = await whatIsThere(site, now), plan = planOf(found, there, choice);
  if (say?.(found, there, plan) === false) return null;
  const { id, days, pieces } = await beginImport(site, { source: source ?? (opened.form === "plausible" ? "plausible" : "csv"), days: plan.days, mark: found.mark, take: choice?.take, by }, now);
  let sent = 0;
  for await (const { n, text } of piecesOf(opened, found, days, { have: pieces, place: placeOf(site) })) { if (text !== null) await takePiece(site, id, n, text); sent = n + 1; }
  const end = await finishImport(site, id, { pieces: sent, forMs: Infinity, now });
  if (!end.ready) throw new Error("A part of the import is missing.");
  return { id, days: end.days, lost: end.lost };
}
