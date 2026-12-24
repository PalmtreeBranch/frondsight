import { raise } from "../alerts/raise.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById, type Site } from "../core/sites.ts";
import { roomFor } from "../workspace/caps.ts";
import { forgetAllowed } from "./allowed.ts";
import { lookAt, proofOf, type Look, type Seen, type State } from "./look.ts";
import { ownHost, readName, target } from "./name.ts";
import { lossOf, movedOf } from "./say.ts";

/**
 * Names of a customer's own, from the moment they are entered. On such a name nothing answers but the script and the way in for
 * visits, so nobody learns anything with the name of somebody else. Three things are kept all the same: a name belongs to one
 * site, a record that somebody left behind brings its name to nobody else, and certificates are few and shared by everybody.
 */
export interface NameRow {
  site_id: string; workspace_id: string; name: string;
  /** It is `waiting`, and belongs to nobody, until it is known to lead here and to be theirs. */ state: "waiting" | "good" | "lost";
  /** What the last look had against it. "proof" means that nobody knows whose it is, "moved" that it is somebody else's, and "away" that nobody answers here who gets certificates. */ error: Exclude<State, "good"> | "silent" | "proof" | "moved" | "away" | null; found: Seen;
  /** The last look that got an answer. */ checked_at: Date | null; /** Until then Caddy gets a yes for it. */ good_until: Date | null; /** The last visit through it. */ seen_at: Date | null; /** A look saw that it did not lead here. */ absent_at: Date | null;
  /** All about its certificate: see certificate.ts. These follow the name when it moves to another site. */ certificate_until: Date | null; asked_at: Date | null; waits: "room" | "rest" | null; misses: number;
  /** When it was taken away. It stays on the list for a week. */ gone_at: Date | null; created_at: Date;
  /** When it is looked at next. Null when nobody does that by itself any more. */ again: Date | null; /** The site or its workspace is closed. */ closed: boolean; /** Its workspace is suspended, so nothing is done for it. */ suspended: boolean;
}
const ROW = `select n.*, case when n.try_at < 'infinity' then n.try_at end as again, s.workspace_id, (s.closed_at is not null or w.closed_at is not null) as closed, w.suspended_at is not null as suspended
  from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id`;

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const after = (now: Date, ms: number) => new Date(now.getTime() + ms);
/** For so long a name that does not lead here any more is still answered for, because name servers have bad days. */
const GRACE = 14 * DAY;
/** Every minute for an hour, every hour for a week, and then only when somebody asks for it. */
const patience = (since: Date, now: Date) => { const age = now.getTime() - since.getTime(); return age < HOUR ? after(now, MINUTE) : age < 7 * DAY ? after(now, HOUR) : "infinity"; };

/** Two that settle whose a name is wait for each other. */
const hold = (db: Queryable, name: string) => db.query("select pg_advisory_xact_lock(hashtextextended('name ' || $1, 0))", [name]);
const everybody = async (db: Queryable, name: string): Promise<NameRow[]> => (await db.query(`${ROW} where n.name = $1`, [name])).rows;
type Values = Partial<Record<"state" | "error" | "found" | "checked_at" | "good_until" | "certificate_until" | "asked_at" | "waits" | "misses" | "absent_at" | "gone_at" | "try_at" | "created_at" | "created_by", unknown>>;
const update = (values: Values) => `update frondsight.site_names set ${Object.keys(values).map((column, i) => `${column} = $${i + 3}`).join(", ")} where site_id = $1 and name = $2`;
export const put = async (row: Pick<NameRow, "site_id" | "name">, values: Values, db?: Queryable): Promise<void> => { const all = [row.site_id, row.name, ...Object.values(values)]; await (db ? db.query(update(values), all) : sql(update(values), all)); };

/** Those that a site has, and for a week those that were taken away. */
export const namesOf = (siteId: string) => sql<NameRow>(`${ROW} where n.site_id = $1 order by n.gone_at is not null, n.created_at, n.name`, [siteId]);
/** All of these sites. */
export const namesOfAll = (siteIds: string[]) => sql<NameRow>(`${ROW} where n.site_id = any($1) order by n.site_id, n.created_at, n.name`, [siteIds]);
/** Those of these sites that lead here, or did so. */
export const settledNames = (siteIds: string[]) => sql<{ site_id: string; name: string }>("select site_id, name from frondsight.site_names where site_id = any($1) and gone_at is null and state <> 'waiting' order by created_at, name", [siteIds]);
export const nameOf = (siteId: string, name: string) => one<NameRow>(`${ROW} where n.site_id = $1 and n.name = $2 and n.gone_at is null`, [siteId, name]);

/** Puts a name on the list of a site, and gives back how it is written. Throws what stands against it. `all` is whether they are in for every site, because nobody else hears of another one. */
export async function addName(site: Site, by: string, text: string, all = true): Promise<string> {
  if (!target()) throw new Error("This install does not take names of your own.");
  const name = readName(text, site.hostnames);
  await tx(async db => {
    await hold(db, name);
    const rows = await everybody(db, name), mine = rows.find(row => row.site_id === site.id), others = rows.filter(row => row !== mine), now = new Date();
    if (mine && !mine.gone_at) throw new Error(`${name} is on the list already.`);
    if (others.some(row => row.workspace_id === site.workspace_id && !row.gone_at && !row.closed)) throw new Error(all ? `Another site ${hosted() ? "of your workspace" : "here"} has ${name} already. Remove it there first, or take another name.` : `${name} cannot be used here. Take another name, or ask an admin.`);
    if (!mine) { await roomFor("names", site.id, db); return void await db.query("insert into frondsight.site_names (site_id, name, created_by) values ($1, $2, $3)", [site.id, name, by]); }
    // When it was taken away by mistake, all is as it was. Whoever never had it, or lost it to somebody who showed that it is theirs, begins anew.
    await put(mine, { gone_at: null, created_at: now, created_by: by, try_at: now, ...(mine.state === "waiting" ? { absent_at: null, error: null } : {}) }, db);
  });
  forgetAllowed();
  return name;
}

/** Takes a name off the list of a site. */
export async function removeName(siteId: string, name: string): Promise<void> {
  await sql("update frondsight.site_names set gone_at = now() where site_id = $1 and name = $2 and gone_at is null", [siteId, name]);
  forgetAllowed();
}

/** Somebody asks for a name that nobody looked at any more, so it is looked at for another week. */
export const wake = (siteId: string, name: string) => sql("update frondsight.site_names set created_at = now(), try_at = now() where site_id = $1 and name = $2 and gone_at is null and state = 'waiting' and try_at = 'infinity'", [siteId, name]);

/**
 * Whether a name that leads here is theirs. A record that was made after they entered the name shows it. One that was there
 * before can be left over from somebody else, and when two wait for the same name, nobody knows whose the record is. Then a
 * second record has to say it. The answer is the same in every case, so nobody learns who else has the name.
 */
function isTheirs(mine: NameRow, others: NameRow[], text: string[]): boolean {
  if (!hosted() || text.includes(proofOf(mine.site_id, mine.name))) return true;
  const had = others.filter(row => row.state !== "waiting"), waiting = others.filter(row => row.state === "waiting" && !row.gone_at && !row.closed && row.again && row.absent_at);
  if ([...had, ...waiting].some(row => row.workspace_id !== mine.workspace_id)) return false;
  // Or it moves from one of their sites to another.
  return !!mine.absent_at || had.length > 0;
}

interface News { site: string; key: string; subject: string; lines: string[] }
/** Writes down what follows from a look, and gives back what somebody has to hear of. */
async function settle(db: Queryable, siteId: string, goal: string, name: string, look: Look, now: Date): Promise<News[]> {
  await hold(db, name);
  const all = await everybody(db, name), mine = all.find(row => row.site_id === siteId && !row.gone_at);
  // Two looks can be under way at the same time. The one that began later knows better, however long the other one took.
  if (!mine || mine.checked_at && mine.checked_at > now) return [];
  if (mine.state === "waiting") return first(db, mine, all.filter(row => row !== mine), goal, look, now);

  // As long as visits come through it, a proxy in front of it is no reason to worry anybody.
  const comes = look.state === "proxied" && !!mine.seen_at && now.getTime() - mine.seen_at.getTime() < 36 * HOUR;
  if (["good", "uneven", "caa"].includes(look.state) || comes) {
    // The next look is a day away, and not for all of them at the same time. Without a certificate, certificate.ts knows better, and as long as the authority may not give one, there is nothing to hurry for.
    await put(mine, { state: "good", error: look.state === "caa" ? "caa" : null, found: look.seen, checked_at: now, good_until: after(now, GRACE), try_at: after(now, mine.certificate_until && mine.certificate_until > now ? DAY * (.95 + Math.random() / 10) : look.state === "caa" ? HOUR : MINUTE) }, db);
    return [];
  }
  // One bad look can be chance. And name servers that do not answer change nothing, for two days.
  const quiet = look.state === "silent", since = mine.found.since ? new Date(mine.found.since) : now, lost = mine.state === "lost" || now.getTime() - since.getTime() >= (quiet ? 2 * DAY : 5 * MINUTE);
  const news = { state: lost ? "lost" as const : "good" as const, error: look.state as NameRow["error"], found: { ...(quiet ? mine.found : look.seen), since: since.toISOString() } };
  await put(mine, { ...news, ...(quiet ? {} : { checked_at: now }), try_at: after(now, lost ? (mine.good_until && mine.good_until > now ? HOUR : DAY) : quiet ? HOUR : 10 * MINUTE) }, db);
  return lost && mine.state === "good" ? [{ site: siteId, key: `name:${name}:${now.toISOString().slice(0, 10)}`, ...lossOf({ name, ...news }, goal) }] : [];
}

/** The same for a name that belongs to nobody yet, or not to them. */
async function first(db: Queryable, mine: NameRow, others: NameRow[], goal: string, look: Look, now: Date): Promise<News[]> {
  const try_at = patience(mine.created_at, now), looked = { checked_at: now, found: look.seen, try_at };
  if (look.state === "silent") { await put(mine, { error: "silent", try_at }, db); return []; }
  if (look.state !== "good") {
    // Only a plain answer shows that it did not lead here. Behind the proxy of Cloudflare nobody can see it.
    await put(mine, { ...looked, error: look.state, ...(["missing", "elsewhere", "doubled"].includes(look.state) ? { absent_at: mine.absent_at ?? now } : {}) }, db);
    return [];
  }
  if (!isTheirs(mine, others, look.text)) { await put(mine, { ...looked, error: "proof" }, db); return []; }
  // Its certificate goes along, or a name that wanders from site to site would get a new one each time.
  const before = others.find(row => row.state !== "waiting"), { certificate_until, asked_at, waits, misses } = before ?? mine;
  if (before) await put(before, { state: "waiting", gone_at: before.gone_at ?? now, ...(before.gone_at ? {} : { error: "moved" }), certificate_until: null, asked_at: null, waits: null, misses: 0 }, db);
  // From now on the record is somebody's. Whoever saw earlier that there was none cannot use that any more.
  await db.query("update frondsight.site_names set absent_at = null where name = $1 and site_id <> $2", [mine.name, mine.site_id]);
  await put(mine, { ...looked, state: "good", error: null, good_until: after(now, GRACE), try_at: after(now, certificate_until && certificate_until > now ? DAY : MINUTE), certificate_until, asked_at, waits, misses }, db);
  return before && !before.gone_at && !before.closed && before.workspace_id !== mine.workspace_id ? [{ site: before.site_id, key: `name:${before.name}:moved:${now.toISOString().slice(0, 10)}`, ...movedOf(before, goal) }] : [];
}

/** What became of a name goes to whoever gets the messages of the site, and to its admins when nobody does, because from then on visits can be missing. */
export async function tell(siteId: string, about: (site: Site) => Omit<News, "site">): Promise<void> {
  const site = await siteById(siteId);
  if (site) await raise(site, "broken", { ...about(site), path: `/${encodeURIComponent(siteId)}/settings?tab=domain`, orAdmins: true });
}
/** Looks where a name leads, and writes down what follows from it. */
export async function look(siteId: string, name: string, limit?: number, now = new Date()): Promise<void> {
  const goal = target();
  if (!goal) return;
  const seen = await lookAt(name, goal, limit), news = await tx(db => settle(db, siteId, goal, name, seen, now));
  forgetAllowed();
  for (const { site, ...about } of news) await tell(site, () => about);
}

/** The address that the tag of a site loads the script from: a name of its own once that works, or ours. */
export async function tagOrigin(siteId: string, ours: string): Promise<string> {
  if (!target()) return ours;
  const row = await one<{ name: string }>("select name from frondsight.site_names where site_id = $1 and gone_at is null and state = 'good' and certificate_until > now() order by seen_at is null, created_at, name limit 1", [siteId]);
  return row ? `https://${row.name}` : ours;
}

const holder = globalThis as unknown as { __frondsightThrough?: Map<string, number> };
/** Notes that a visit came through a name, a few times in an hour. `host` is what the browser asked for, and `text` is what it sent. */
export function noteName(host: string | null, text: string, now = Date.now()): void {
  const name = host?.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  // Nearly every visit comes to our own address, and there is nothing to do for it.
  if (!name || name.length > 253 || name === ownHost() || !target()) return;
  // Several messages can come together, all of them for one site.
  let siteId: unknown; try { siteId = ([JSON.parse(text)].flat()[0] as { s?: unknown } | null | undefined)?.s; } catch { return; }
  const noted = (holder.__frondsightThrough ??= new Map()), key = `${siteId} ${name}`;
  if (typeof siteId !== "string" || siteId.length > 200 || now - (noted.get(key) ?? 0) < 10 * MINUTE) return;
  noted.delete(key); noted.set(key, now);
  if (noted.size > 10_000) noted.delete(noted.keys().next().value!);
  sql("update frondsight.site_names set seen_at = now() where site_id = $1 and name = $2 and gone_at is null and state <> 'waiting'", [siteId, name]).catch(error => console.error("[frondsight] could not note a visit through a name:", error instanceof Error ? error.message : error));
}
