import { appPages, fill, idOf, madeUp, store, type MadeUp, type Regular } from "../../scripts/demo.ts";
import { choreRow, runSoon } from "../chores/soon.ts";
import { sql, tx, type Queryable } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import { forgetSite, siteById } from "../core/sites.ts";
import { waits } from "../alerts/queue.ts";
import { DEMO, DEMO_HOME } from "./open.ts";
import { tellDemo } from "./told.ts";

/**
 * The demo that a service shows to everybody. It is made anew every night, together with all that will happen until the next
 * one. That waits in the state of its chore, and is let in when its time has come and somebody looks: visits, signups, calls
 * and payments, each at its minute. So it is always today, it does not grow, and nothing is written while nobody is there.
 */

type Row = unknown[];
/** What is still to come after it was made, by table. The columns are those of `fill`. */
export interface Ahead extends Record<"events" | "sessions" | "leads" | "accounts" | "users" | "crawls", Row[]> { made: string; coming: MadeUp["coming"]; regulars: Regular[] }

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** The hour of the night in which it is made, in UTC, when hardly anybody looks. It goes on for longer than a day, should one night fail. */
const NIGHT = 2.6 * HOUR, REACH = 40 * HOUR;
/** Where the time of a row stands. Bots are counted by the hour, and an hour is known when it is over. */
const AT = { events: 1, leads: 3, accounts: 3, users: 3, crawls: 1 } as const, TABLES = Object.keys(AT) as (keyof typeof AT)[];
const VISITED = 0, STARTED = 5, LAST = 6, VIEWS = 7, FIRST_PAGE = 8, LAST_PAGE = 9, NAME = 2, SESSION = 5, PATH = 8, REVENUE = 13, KEY = 15;
const time = (at: unknown) => (at instanceof Date ? at : new Date(at as string)).getTime(), known = (table: keyof typeof AT, row: Row) => time(row[AT[table]]) + (table === "crawls" ? HOUR : 0);

/** What is there at a moment, and what is not there yet. A visit that is still going on has seen fewer pages by then, and lasts no longer than until now. */
export function cutAt(made: MadeUp, now: Date): { there: MadeUp; ahead: Ahead } {
  const at = now.getTime(), there = { ...made }, rest = {} as Record<keyof typeof AT, Row[]>;
  for (const table of TABLES) { there[table] = made[table].filter(row => known(table, row) <= at); rest[table] = made[table].filter(row => known(table, row) > at); }
  // Each has a name, so that none is let in twice.
  rest.events = rest.events.map((row, i) => row.with(KEY, `demo:${i}`));
  const later = new Set(rest.events.map(row => row[SESSION]).filter(Boolean)), seen = Map.groupBy(there.events, row => row[SESSION]);
  there.sessions = made.sessions.filter(row => time(row[STARTED]) <= at).map(row => {
    if (!later.has(row[VISITED])) return time(row[LAST]) > at ? row.with(LAST, now) : row;
    const own = seen.get(row[VISITED]) ?? [], pages = own.filter(event => event[NAME] === "$pageview");
    return row.with(LAST, own.at(-1)?.[AT.events] ?? row[STARTED]).with(VIEWS, pages.length).with(LAST_PAGE, pages.at(-1)?.[PATH] ?? row[FIRST_PAGE]);
  });
  return { there, ahead: { made: now.toISOString(), ...rest, sessions: made.sessions.filter(row => later.has(row[VISITED]) || time(row[LAST]) > at), coming: made.coming, regulars: made.regulars } };
}

/** Its own workspace, the one it had last night if it can. An install that was for one team before can have a demo of theirs, and nobody may take that away. */
async function home(db: Queryable): Promise<string> {
  const { rows: [there] } = await db.query(`select w.id, ${DEMO_HOME} as ours from frondsight.sites t join frondsight.workspaces w on w.id = t.workspace_id where t.id = $1`, [DEMO]);
  if (there && !there.ours) throw new Error("A team here has a site with the id demo, so there is no place for the open demo. Delete that site, or set DEMO to off.");
  return (there ?? (await db.query("insert into frondsight.workspaces (name) values ('Demo') returning id")).rows[0]).id;
}
/** When it should have been made last. */
const lastNight = (now: Date) => new Date(Math.floor((now.getTime() - NIGHT) / DAY) * DAY + NIGHT);
export const isStale = (made: Date | undefined, now: Date): boolean => !made || made < lastNight(now);

/** Makes all of it anew, up to this moment. What it gives back is still to come. */
export async function makeDemo(now: Date): Promise<Ahead> {
  const { there, ahead } = cutAt(madeUp(now, new Date(now.getTime() + REACH)), now);
  await store(there, home, now);
  forgetSite(DEMO); forgetKept(DEMO);
  await tellDemo(now);
  // Who is likely to pay is worked out once a day, and that would be at any time of it.
  await runSoon("scores", DEMO);
  return ahead;
}
/** Takes it away together with its workspace. */
export async function dropDemo(): Promise<void> {
  await sql(`delete from frondsight.workspaces w where ${DEMO_HOME}`);
  forgetSite(DEMO); forgetKept(DEMO);
}

/** People at work in the product, so that there is always somebody: up to seven at once, each for forty minutes. */
const SEATS = 7, STAY = 40 * MINUTE, /** For how long that is shown. A day on which many look would have many times the pages of the others. */ SHOWN = HOUR;
/** The turns of all seats that touch a stretch of time. */
function* turns(from: number, to: number) {
  for (let seat = 0; seat < SEATS; seat++) for (let turn = Math.floor((from - (seat * STAY) / SEATS) / STAY); ; turn++) {
    const begins = turn * STAY + (seat * STAY) / SEATS;
    if (begins > to) break;
    yield { seat, turn, begins, visit: idOf(`seat ${seat} ${turn}`) };
  }
}
export function atWork(regulars: Regular[], from: number, to: number): { events: Row[]; sessions: Row[] } {
  const events: Row[] = [], sessions: Row[] = [];
  for (const { seat, turn, begins, visit } of regulars.length ? turns(from, to) : []) {
    const who = regulars[(turn * SEATS + seat) % regulars.length], first = events.length; let state = Number.parseInt(visit.slice(0, 8), 16), i = 0;
    const random = () => (state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296) / 4_294_967_296;
    random();
    if (random() > .75) continue;
    for (let at = begins + random() * MINUTE; at < begins + STAY && at <= to; at += (35 + random() * 110) * 1_000, i++) {
      let left = random() * 100; const path = appPages.find(row => (left -= row[1]) < 0)![0];
      if (at > from) events.push([DEMO, new Date(at).toISOString(), "$pageview", "browser", who.visitor, visit, who.user, who.account, path, "Direct", who.traits[0], who.traits[1], "{}", null, null, `demo:w:${seat}:${turn}:${i}`]);
    }
    if (events.length > first) sessions.push([visit, DEMO, who.visitor, who.user, who.account, null, null, 0, null, null, "Direct", "Direct", null, null, null, null, null, null, ...who.traits, null, false, ...who.place]);
  }
  return { events, sessions };
}

/** Lets in what happened between two moments. What is there already is left alone, so it may be done twice. */
export async function letIn(ahead: Ahead, from: number, to: number): Promise<void> {
  const due = (table: keyof typeof AT) => ahead[table].filter(row => known(table, row) > from && known(table, row) <= to);
  // They were at work before somebody looked, but nobody asks since when.
  const work = atWork(ahead.regulars, Math.max(from, to - 10 * MINUTE), to), visits = new Map([...ahead.sessions, ...work.sessions].map(row => [row[VISITED], row]));
  const events = [...due("events"), ...work.events], shown = to - SHOWN;
  await tx(async db => {
    // One of several processes does it, and none for a demo that has been replaced.
    if (!(await db.query("select pg_try_advisory_xact_lock(7823, 9) as mine")).rows[0].mine || !(await db.query("select 1 from frondsight.sites where id = $1 and created_at = $2 for key share", [DEMO, ahead.made])).rows.length) return;
    const told = await fill(db, "events", events, "on conflict (site_id, dedupe_key) where dedupe_key is not null do nothing returning session_id, ts, name, path, account_id");
    const read = Map.groupBy(told, event => event.session_id as string), grown = [...visits.values()].flatMap(row => {
      const own = read.get(row[VISITED] as string) ?? [], pages = own.filter(event => event.name === "$pageview"), times = own.map(event => time(event.ts));
      // Somebody reads the last page for a while, and only then the visit is over.
      const ended = !!row[LAST] && time(row[LAST]) > from && time(row[LAST]) <= to;
      if (!own.length) return ended ? [row.with(VIEWS, 0).with(LAST_PAGE, null)] : [];
      return [row.with(STARTED, new Date(Math.min(...times))).with(LAST, ended ? row[LAST] : new Date(Math.max(...times))).with(VIEWS, pages.length).with(FIRST_PAGE, pages[0]?.path ?? null).with(LAST_PAGE, pages.at(-1)?.path ?? null)];
    });
    await fill(db, "sessions", grown, "on conflict (id) do update set last_at = greatest(sessions.last_at, excluded.last_at), pageviews = sessions.pageviews + excluded.pageviews, exit_path = coalesce(excluded.exit_path, sessions.exit_path)");
    await fill(db, "leads", due("leads"), "on conflict do nothing");
    const signed = new Set((await fill(db, "accounts", due("accounts"), "on conflict do nothing returning id")).map(row => row.id));
    await fill(db, "users", due("users"), "on conflict do nothing");
    // Whoever signs up was a stranger until then, and from then on the visit is theirs.
    for (const { visitor, user, account } of ahead.coming) if (signed.has(account)) for (const table of ["sessions", "events"]) await db.query(`update frondsight.${table} set user_id = $3, account_id = $4 where site_id = $1 and visitor_id = $2 and account_id is null`, [DEMO, visitor, user, account]);
    await db.query("update frondsight.accounts a set last_seen_at = greatest(a.last_seen_at, x.at) from (select id, max(at) as at from unnest($2::text[], $3::timestamptz[]) as t (id, at) where id is not null group by id) x where a.site_id = $1 and a.id = x.id", [DEMO, told.map(event => event.account_id), told.map(event => event.ts)]);
    await fill(db, "crawls", due("crawls"), "on conflict do nothing");
    // The alerts of the demo go their usual way.
    await waits(db, ...due("events").map(row => ({ siteId: DEMO, name: String(row[NAME]), ts: new Date(row[AT.events] as string), path: row[PATH] as string | null, revenue: row[REVENUE] as number | null, dedupe: String(row[KEY]) })));
    // Whoever was at work an hour ago makes place for whoever is at work now.
    if (!work.events.length) return;
    await db.query("delete from frondsight.events where site_id = $1 and ts >= $2 and ts < $3 and dedupe_key like 'demo:w:%'", [DEMO, ahead.made, new Date(shown)]);
    await db.query("delete from frondsight.sessions where site_id = $1 and id = any($2::uuid[]) and last_at < $3", [DEMO, [...turns(Math.max(Date.parse(ahead.made), shown - DAY), shown - STAY)].map(({ visit }) => visit), new Date(shown)]);
  });
}

/** Pages and routes have a copy each of this file, and one of them is enough to look after it. */
interface Day { ahead?: Ahead; until: number; asked: number; now: Promise<void> }
const holder = globalThis as unknown as { __frondsightDemo?: Day };
/** How often it is looked whether something has happened, while somebody is there. */
const PAUSE = 4_000;
/** Called whenever somebody looks at it. When it cannot be done, they see what is there. */
export function stir(now = Date.now()): Promise<void> {
  const day = (holder.__frondsightDemo ??= { until: 0, asked: 0, now: Promise.resolve() });
  if (now - day.asked < PAUSE) return day.now;
  day.asked = now;
  return (day.now = day.now.then(async () => {
    const made = (await siteById(DEMO))?.created_at.toISOString();
    if (!made) return;
    if (day.ahead?.made !== made) {
      const kept = ((await choreRow("demo", null))?.state ?? {}) as Partial<Ahead>;
      if (kept.made !== made) return;
      day.ahead = kept as Ahead; day.until = Date.parse(made);
    }
    await letIn(day.ahead, day.until, now);
    day.until = now;
  }).catch(error => console.error("[frondsight] the day of the demo stands still:", error)));
}
