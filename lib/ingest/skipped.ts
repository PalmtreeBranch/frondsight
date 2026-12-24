import { sql } from "../core/db.ts";
import { sleeps } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { hostAllowed } from "./origin.ts";

/**
 * What arrived and was not stored, as a number for each day. `why` is "property:name" for a detail that can name a person or is
 * too long, "refused:host" for a domain that is not on the list, or a word of lib/ingest/left-out.ts for what the site leaves out
 * itself, and "rush" for what the shield holds back (lib/ingest/shield.ts), less what comes back. Nothing else is kept of it.
 *
 * It adds up in memory and is written every ten seconds, in one statement for all sites, so a rush of them is no rush of writes.
 */
interface Gathered {
  hits: Map<string, number>;
  /** How many names of a kind a site has in here for a day. */
  names: Map<string, number>;
  timer?: NodeJS.Timeout;
  /** When it was written last. */
  at: number;
  /** Requests that are not over before it is written. */
  waiting: (() => void)[];
  failing?: number;
}
// Pages and routes each have a copy of this file, and both count.
const holder = globalThis as unknown as { __frondsightSkipped?: Gathered; __frondsightSkippedHeard?: boolean };
const gathered = (): Gathered => (holder.__frondsightSkipped ??= { hits: new Map(), names: new Map(), at: 0, waiting: [] });
/** Strangers choose the names, so each site has room for so many a day of each kind. */
const NAMES = 20;
const FIRST = 1_000, EVERY = 10_000, MANY = 10_000, PATIENCE = 60_000;
/** What the guard says about ids and visits always has room. */
const ALWAYS = ["property:userId", "property:accountId", "property:visit"];

/** Never waited for. Whoever is trying something out sees the first one a second later. */
export function skip(siteId: string, said: string, now = new Date(), hits = 1): void {
  const why = said.replace(/\s+/g, " "), own = gathered(), day = now.toISOString().slice(0, 10), key = `${siteId}\n${day}\n${why}`, known = own.hits.get(key);
  if (known === undefined) {
    if (own.hits.size >= MANY) return;
    if (why.includes(":") && !ALWAYS.includes(why)) {
      const kind = `${siteId}\n${day}\n${why.slice(0, why.indexOf(":"))}`, names = own.names.get(kind) ?? 0;
      if (names >= NAMES) return;
      own.names.set(kind, names + 1);
    }
  }
  own.hits.set(key, (known ?? 0) + hits);
  own.timer ??= soon(own, Date.now() - own.at > EVERY ? FIRST : EVERY);
  // Only where somebody else ends the process: whoever listens for a signal keeps Node from ending by itself.
  if (!holder.__frondsightSkippedHeard) { holder.__frondsightSkippedHeard = true; for (const signal of ["SIGTERM", "SIGINT"] as const) if (process.listenerCount(signal)) process.once(signal, () => void skippedWritten()); }
}
/** The timer keeps no process alive that has nothing else to do, unless somebody waits for what it writes. */
function soon(own: Gathered, ms: number) { const timer = setTimeout(() => void skippedWritten(), ms); return own.waiting.length ? timer : timer.unref(); }

/** Names that are there already go on. New ones have what room is left on that day, the most frequent first. A site that is gone stops nobody. */
const WRITE = `with came as (
    select t.*, split_part(t.why, ':', 1) || ':' as kind, strpos(t.why, ':') = 0 or t.why = any($5) or exists (select 1 from frondsight.skipped s where s.site_id = t.site_id and s.day = t.day and s.why = t.why) as fits
    from unnest($1::text[], $2::date[], $3::text[], $4::bigint[]) as t (site_id, day, why, hits) join frondsight.sites o on o.id = t.site_id
  ), placed as (
    select c.*, row_number() over (partition by site_id, day, kind, fits order by hits desc, why) + (select count(*) from frondsight.skipped s where s.site_id = c.site_id and s.day = c.day and starts_with(s.why, c.kind)) as place from came c
  )
  insert into frondsight.skipped as s (site_id, day, why, hits) select site_id, day, why, hits from placed where fits or place <= ${NAMES} order by 1, 2, 3
  on conflict (site_id, day, why) do update set hits = s.hits + excluded.hits`;

/** Stores what was gathered at once. When the database is away it is kept for the next time. */
export async function skippedWritten(): Promise<void> {
  const own = holder.__frondsightSkipped;
  if (!own) return;
  clearTimeout(own.timer); own.timer = undefined;
  const now = [...own.hits], waited = own.waiting.splice(0), done = () => { for (const go of waited) go(); };
  own.hits.clear(); own.names.clear(); own.at = Date.now();
  if (!now.length) return done();
  const rows = now.map(([key, hits]) => [...key.split("\n"), hits]);
  try { await sql(WRITE, [...[0, 1, 2, 3].map(at => rows.map(row => row[at])), ALWAYS]); own.failing = undefined; done(); }
  catch (error) {
    if (!own.failing) console.error("[frondsight] what was not stored could not be counted yet:", error instanceof Error ? error.message : error);
    for (const [key, hits] of now) own.hits.set(key, (own.hits.get(key) ?? 0) + hits);
    // Nobody waits for longer than a minute, or a process that ends would never end.
    if (Date.now() - (own.failing ??= Date.now()) > PATIENCE) done(); else own.waiting.push(...waited);
    clearTimeout(own.timer); own.timer = soon(own, EVERY);
  }
}

/**
 * For the first request after something was gathered: what it hands to `after`. Next waits for that when it stops, and for
 * nothing else. It keeps a request in memory until then, so one of them has to do for all.
 */
export function firstSkipped(): (() => Promise<void>) | undefined {
  const own = holder.__frondsightSkipped;
  if (!own?.hits.size || own.waiting.length) return;
  // Where the process sleeps after each answer it is written at once, because every second that it stays awake costs money there.
  if (sleeps()) return skippedWritten;
  const { promise, resolve } = Promise.withResolvers<void>();
  own.waiting.push(resolve); own.timer?.ref();
  return () => promise;
}

/** The sums of the last days, the largest first. */
export const skippedOf = (siteId: string, days = 7) =>
  sql<{ why: string; hits: number }>("select why, sum(hits)::float8 as hits from frondsight.skipped where site_id = $1 and day > (now() at time zone 'UTC')::date - $2::int group by why order by hits desc, why", [siteId, days]);
/** Those that begin with a word, without it. */
const after = (rows: { why: string; hits: number }[], word: string) => rows.filter(row => row.why.startsWith(word)).map(row => ({ name: row.why.slice(word.length), hits: row.hits }));
export interface NotStored { /** Domains that are not on the list, as it is now. */ refused: { name: string; hits: number }[]; /** Properties, and with them userId, accountId and visit. */ dropped: { name: string; hits: number }[]; /** How often something was left out because the site excludes it. */ left: number }
export async function notStored(siteId: string, days = 7): Promise<NotStored> {
  const [rows, site] = await Promise.all([skippedOf(siteId, days), siteById(siteId)]);
  return { refused: after(rows, "refused:").filter(({ name }) => site && !hostAllowed(site, name)), dropped: after(rows, "property:"), left: rows.reduce((sum, { why, hits }) => (why.includes(":") || why === "rush" ? sum : sum + hits), 0) };
}
