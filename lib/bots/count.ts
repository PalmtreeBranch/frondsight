import { one, sql } from "../core/db.ts";
import { hosted, sleeps } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import type { Proof } from "./proof.ts";

/**
 * Counts the pages that bots fetched, by the hour. It adds up in memory and is written every five seconds in one statement, so a
 * bot that reads a whole site is a few rows and not a thousand. Neither an address nor a user agent ever gets here.
 */
export interface Visit { /** The first moment of the hour, in milliseconds. */ hour: number; bot: string; proof: Proof; path: string; /** 0 when nobody said it. */ status: number; hits: number; /** Counts once, however often it is sent. */ id?: string }
interface Row extends Visit { site: string }
/** Counts that are written together. `stored` resolves once they are, and `awaited` says that somebody waits for it before ending. */
interface Batch { rows: Map<string, Row>; /** Above what fits into the month, by workspace. Not stored, only counted. */ over: Map<string, number>; stored: Promise<void>; done: () => void; awaited?: boolean }
interface Month { until: number; room: number | null; used: number }
interface Counter { open: Batch; writing?: Batch; timer?: NodeJS.Timeout; months: Map<string, Promise<Month>>; proving: Set<Promise<void>>; /** What to do for each who waits for an answer from outside, when the server is told to stop. */ leaving: Set<() => void>; stopping: boolean; failing?: number; failedAt: number }

/** The most pages of one bot in an hour. A bot that asks for addresses that somebody made up must not fill the table. What tells bots about a site has its own row all the same. */
export const PAGES = 200, ALWAYS = ["/robots.txt", "/llms.txt", "/llms-full.txt", "/sitemap.xml"];
const EVERY = 5_000, EACH = 5_000, WAITING = 200_000, PATIENCE = 60_000, REMEMBERED = 10_000;
const batch = (): Batch => { const { promise, resolve } = Promise.withResolvers<void>(); return { rows: new Map(), over: new Map(), stored: promise, done: resolve }; };
const isEmpty = (batch: Batch) => !batch.rows.size && !batch.over.size;
// Pages and routes each have a copy of this file, and both count.
const holder = globalThis as unknown as { __frondsightCrawls?: Counter };
const counter = (): Counter => (holder.__frondsightCrawls ??= { open: batch(), months: new Map(), proving: new Set(), leaving: new Set(), stopping: false, failedAt: 0 });

/**
 * How many visits of bots a workspace takes in in a month: as many as its plan has events, beside them and not out of them. Null
 * without a limit. `used` also has those that came when it was full.
 */
export async function botMonth(workspaceId: string, now = new Date()): Promise<{ month: string; room: number | null; used: number; over: number }> {
  const month = now.toISOString().slice(0, 7), { room, used } = await look(workspaceId, month);
  return { month, room, used, over: room === null ? 0 : Math.max(0, used - room) };
}
async function look(workspaceId: string, month: string): Promise<Month> {
  const until = Date.now() + REMEMBERED;
  if (!hosted()) return { until, room: null, used: 0 };
  const [{ limit }, row] = await Promise.all([standing(workspaceId), one<{ used: number }>("select coalesce(sum(bots), 0)::bigint as used from frondsight.usage where workspace_id = $1 and day >= $2::date and day < $2::date + interval '1 month'", [workspaceId, `${month}-01`])]);
  return { until, room: limit, used: row?.used ?? 0 };
}
/** Asked every few seconds. What this process counts in between is added at once. */
async function monthOf(workspaceId: string): Promise<Month> {
  const { months } = counter(), month = new Date().toISOString().slice(0, 7), key = `${workspaceId} ${month}`, known = months.get(key), before = await known?.catch(() => undefined);
  if (before && before.until > Date.now()) return before;
  const newer = months.get(key);
  if (newer && newer !== known) return newer;
  const asked = look(workspaceId, month).then(found => { const { writing, open } = counter(); for (const batch of [writing, open]) if (batch) found.used += waitingOf(batch, workspaceId); return found; });
  months.delete(key); months.set(key, asked);
  if (months.size > 5_000) months.delete(months.keys().next().value!);
  asked.catch(() => { if (months.get(key) === asked) months.delete(key); });
  return asked;
}
const workspaces = new Map<string, string>();
const waitingOf = (batch: Batch, workspaceId: string) => { let sum = batch.over.get(workspaceId) ?? 0; for (const row of batch.rows.values()) if (workspaces.get(row.site) === workspaceId) sum += row.hits; return sum; };

/** So many rows wait for the database that nothing more fits. Whoever sends has to come back later. */
export const isFull = () => counter().open.rows.size + (counter().writing?.rows.size ?? 0) > WAITING;

/** Adds visits to what is written next. What does not fit into the month any more is only counted. */
export async function countVisits(site: Pick<Site, "id" | "workspace_id">, visits: Iterable<Visit>): Promise<void> {
  // Without the database nobody knows how full the month is. What comes waits in memory for it anyway.
  const month = await monthOf(site.workspace_id).catch((): Month => ({ until: 0, room: null, used: 0 })), own = counter();
  workspaces.delete(site.id); workspaces.set(site.id, site.workspace_id);
  if (workspaces.size > 5_000) workspaces.delete(workspaces.keys().next().value!);
  for (const visit of visits) {
    const fits = month.room === null ? visit.hits : Math.max(0, Math.min(visit.hits, month.room - month.used)), over = visit.hits - fits;
    month.used += visit.hits;
    if (over) own.open.over.set(site.workspace_id, (own.open.over.get(site.workspace_id) ?? 0) + over);
    if (fits) put(own.open, { ...visit, hits: fits, site: site.id });
  }
  if (isEmpty(own.open)) return;
  if (own.stopping || own.open.rows.size >= EACH) writeNow(); else own.timer ??= soon();
}
function put(batch: Batch, row: Row) {
  const key = row.id === undefined ? `${row.site}\n${row.hour}\n${row.bot}\n${row.proof}\n${row.status}\n${row.path}` : `${row.site}\n\n${row.id}`, known = batch.rows.get(key);
  if (!known) batch.rows.set(key, row); else if (row.id === undefined) known.hits += row.hits;
}
/** The timer keeps no process alive that has nothing else to do, unless somebody waits for what it writes. */
function soon(ms = EVERY) { const timer = setTimeout(() => { const own = counter(); own.timer = undefined; if (own.writing) own.timer = soon(100); else void write(); }, ms); return counter().open.awaited ? timer : timer.unref(); }

/**
 * Everything in one statement, so an id is never noted without its visit. A site that is gone stops nobody. The pages that a bot
 * had in this hour already keep their rows, and of the new ones the most fetched come first until there are enough. The rows of
 * `usage` are written by others too, so they are locked last and for the shortest time.
 */
const WRITE = `with came as materialized (
    select s.id as site_id, s.workspace_id, t.hour, t.bot, t.proof, t.path, t.status, t.id, t.hits
    from unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::smallint[], $7::text[], $8::bigint[]) as t (site, hour, bot, proof, path, status, id, hits) join frondsight.sites s on s.id = t.site
  ), fresh as (
    insert into frondsight.crawl_ids (site_id, id) select site_id, id from came where id is not null order by 1, 2 on conflict do nothing returning site_id, id
  ), counted as materialized (
    select c.site_id, c.workspace_id, c.hour, c.bot, c.proof, c.path, c.status, sum(c.hits)::bigint as hits
    from came c left join fresh f on f.site_id = c.site_id and f.id = c.id where c.id is null or f.id is not null group by 1, 2, 3, 4, 5, 6, 7
  ), there as materialized (
    select distinct c.site_id, c.hour, c.bot, c.path from (select distinct site_id, hour, bot from counted) n join frondsight.crawls c on c.site_id = n.site_id and c.span = 'hour' and c.hour = n.hour and c.bot = n.bot where c.path <> ''
  ), fit as (
    select p.site_id, p.hour, p.bot, p.path, t.path is not null or p.path in (${ALWAYS.map(path => `'${path}'`).join(", ")}) or coalesce(h.pages, 0) + row_number() over (partition by p.site_id, p.hour, p.bot, t.path is null order by p.hits desc, p.path) <= ${PAGES} as fits
    from (select site_id, hour, bot, path, sum(hits) as hits from counted group by 1, 2, 3, 4) p
      left join there t using (site_id, hour, bot, path) left join (select site_id, hour, bot, count(*) as pages from there group by 1, 2, 3) h using (site_id, hour, bot)
  ), stored as (
    insert into frondsight.crawls as c (site_id, span, hour, bot, proof, path, status, hits)
    select n.site_id, 'hour', n.hour, n.bot, n.proof, case when f.fits then n.path else '' end, n.status, sum(n.hits) from counted n join fit f using (site_id, hour, bot, path) group by 1, 3, 4, 5, 6, 7 order by 1, 3, 4, 5, 6, 7
    on conflict (site_id, span, hour, bot, proof, path, status) do update set hits = c.hits + excluded.hits returning 1
  )
  insert into frondsight.usage as u (workspace_id, day, bots)
  select w.id, (now() at time zone 'UTC')::date, sum(n.hits) from (select workspace_id, hits from counted union all select t.workspace, t.hits from unnest($9::uuid[], $10::bigint[]) as t (workspace, hits)) n join frondsight.workspaces w on w.id = n.workspace_id
  where $11::boolean and (select count(*) from stored) >= 0 group by 1 order by 1 on conflict (workspace_id, day) do update set bots = u.bots + excluded.bots`;

async function write() {
  const own = counter(), now = (own.writing = own.open), rows = [...now.rows.values()];
  own.open = batch();
  let done = 0;
  try {
    do {
      const some = rows.slice(done, done + EACH), over = done ? [] : [...now.over];
      await sql(WRITE, [some.map(row => row.site), some.map(row => new Date(row.hour)), some.map(row => row.bot), some.map(row => row.proof), some.map(row => row.path), some.map(row => row.status), some.map(row => row.id ?? null), some.map(row => row.hits), over.map(([workspace]) => workspace), over.map(([, hits]) => hits), hosted()]);
      if (!done) now.over.clear();
      done += EACH;
    } while (done < rows.length);
    now.done(); own.failing = undefined;
  } catch (error) {
    // It is tried again together with what comes next.
    for (const row of rows.slice(done)) put(own.open, row);
    for (const [workspace, hits] of now.over) own.open.over.set(workspace, (own.open.over.get(workspace) ?? 0) + hits);
    // Nobody waits for longer than a minute, or a process that ends would never end.
    if (Date.now() - (own.failing ??= Date.now()) > PATIENCE) now.done();
    else { own.open.awaited ||= now.awaited; void own.open.stored.then(now.done); }
    if (Date.now() - own.failedAt > 60_000) { own.failedAt = Date.now(); console.error("[frondsight] visits of bots could not be written down yet:", error instanceof Error ? error.message : error); }
  }
  own.writing = undefined;
  if (!isEmpty(own.open)) own.timer ??= soon(own.stopping && !own.failing ? 0 : EVERY);
}

/** Work that goes on after the answer and ends in `countVisits`. `written` waits for it too. */
export function goesOn(work: Promise<void>): void {
  const { proving } = counter(), one: Promise<void> = work.catch(error => { console.error("[frondsight] visits of bots could not be looked at:", error instanceof Error ? error.message : error); }).finally(() => { proving.delete(one); });
  proving.add(one);
}
/** How much is still being looked at. */
export const goingOn = () => counter().proving.size;
/** What comes out of a question to somebody outside, or `instead` as soon as the server is told to stop. */
export function untilStopped<T>(work: () => Promise<T>, instead: T): Promise<T> {
  const { leaving, stopping } = counter();
  if (stopping) return Promise.resolve(instead);
  return new Promise((resolve, reject) => { const leave = () => resolve(instead); leaving.add(leave); work().then(resolve, reject).finally(() => { leaving.delete(leave); }); });
}

/**
 * Resolves once everything that came so far is stored, or when the database has been away for a minute. A route calls
 * `after(() => written())`: Next waits for that when it stops, and for nothing else. With `now` it does not wait for its turn.
 * It never does where the process sleeps after each answer, because every second that it stays awake costs money there.
 */
export async function written(now = sleeps()): Promise<void> {
  const own = counter();
  // Only for those that are there now. With new ones coming all the time, nobody would ever get to the end.
  await Promise.all([...own.proving]);
  const batches = [own.writing, isEmpty(own.open) ? undefined : own.open].filter(batch => !!batch);
  for (const batch of batches) batch.awaited = true;
  if (now) writeNow(); else own.timer?.ref();
  await Promise.all(batches.map(batch => batch.stored));
}

/** The server was told to stop: nobody is asked any more, and what is in memory is written at once. */
export function hurry(): void {
  const own = counter();
  own.stopping = true;
  for (const leave of own.leaving) leave();
  writeNow();
}
function writeNow() {
  const own = counter();
  if (isEmpty(own.open)) return;
  clearTimeout(own.timer); own.timer = undefined;
  if (own.writing) own.timer = soon(0); else void write();
}
/** Listens for that, once. Only where somebody else ends the process: whoever listens for a signal keeps Node from ending by itself. */
export function hurryWhenStopped(): void {
  const heard = globalThis as unknown as { __frondsightCrawlsHeard?: boolean };
  if (heard.__frondsightCrawlsHeard) return;
  heard.__frondsightCrawlsHeard = true;
  for (const signal of ["SIGTERM", "SIGINT"] as const) if (process.listenerCount(signal)) process.once(signal, hurry);
}
