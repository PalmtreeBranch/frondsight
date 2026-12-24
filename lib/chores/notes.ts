import { sql } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { isBusy } from "../core/gate.ts";
import { siteById, type Site } from "../core/sites.ts";
import { classify } from "../ingest/channel.ts";
import { Limiter } from "../ingest/ratelimit.ts";
import { serviceAt, type SERVICES } from "../notes/links.ts";
import { ASKED, lookAt } from "../notes/post.ts";
import { heardFrom, isWelcome, wordsOf, type SourceRow, type SourceState } from "../notes/sources.ts";
import { searchBluesky } from "../notes/sources/bluesky.ts";
import { fetchFeed, foundIn } from "../notes/sources/feed.ts";
import { searchHackerNews } from "../notes/sources/hackernews.ts";
import { isRefused, type Hit } from "../notes/sources/shape.ts";
import { forgetPost, saveFound } from "../notes/store.ts";
import { billingReady } from "../operator.ts";
import { ask } from "../query/ask.ts";
import { notExcluded } from "../query/filters.ts";
import { visitorsSql } from "../query/people.ts";
import { isoDate, localDate, localMidnight } from "../query/range.ts";
import { standing, standingOf, WORKSPACE, type WorkspaceRow } from "../workspace/standing.ts";
import type { Chore } from "./types.ts";

/** What brings notes by itself, without anybody sending something: feeds, words on two sites that can be searched, and sites that never sent anybody. And what takes them away again, when a post is gone. */
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Rounds never come at the same second, so what is almost due is due. */
const ALMOST = 3 * 60_000;
/** Of a list so many at once, and nothing new after ten seconds, so that what has begun can end. Gives back those that have to wait for the next round. */
async function through<T>(items: readonly T[], atOnce: number, signal: AbortSignal, work: (item: T) => Promise<unknown>): Promise<T[]> {
  const line = [...items], until = performance.now() + 10_000;
  await Promise.all(Array.from({ length: atOnce }, async () => { while (line.length && !signal.aborted && performance.now() < until) await work(line.shift()!); }));
  return line;
}
/** What our own database says is no answer of the others. It goes on to whoever runs the chores. */
const theirs = (error: unknown): Error => { if (!(error instanceof Error) || "severity" in error) throw error; return error; };

/** What a project publishes changes once in a while, and gitlab.com answers sixty questions an hour from one address, whoever asks. */
const SELDOM = /^https:\/\/(?:github|gitlab)\.com\//, GITLAB = "https://gitlab.com/";
const holder = globalThis as unknown as { __frondsightGitLab?: Limiter };
const fewAtGitLab = () => (holder.__frondsightGitLab ??= new Limiter(40 / 60, 10, 1)).allow("all");
/** Whoever does not answer is asked after twice as long each time, and once a day at least. */
const feedIsDue = ({ settings, state, asked_at }: SourceRow, now: Date) => !asked_at || now.getTime() - asked_at.getTime() >= Math.min(DAY, (SELDOM.test(settings.url!) ? DAY : HOUR) * 2 ** Math.min(state.failed ?? 0, 10)) - ALMOST;
async function followFeed(site: Site, row: SourceRow, now: Date, signal: AbortSignal) {
  const { settings: { url, as, outside }, state } = row, kind = as === "release" ? "release" : "mention";
  // It stays due, so an hour later is its turn.
  if (url!.startsWith(GITLAB) && !fewAtGitLab()) return;
  const got = await fetchFeed(url!, { own: kind === "release", outside, version: state.version, signal }).catch(theirs);
  if (got instanceof Error) return signal.aborted ? undefined : heardFrom(row.id, { error: got.message, state: { failed: (state.failed ?? 0) + 1 } });
  // What was there before somebody followed it has a day of its own as well, and is news to nobody.
  if (got !== "same") await saveFound(site, row, foundIn(got.feed.entries, kind), { now, past: !row.ok_at });
  await heardFrom(row.id, { state: { failed: 0, ...(got === "same" ? {} : { version: got.version }) } });
}
const feeds: Chore = {
  id: "notes-feeds", everyMinutes: 60, outside: true, sites: "select site_id from frondsight.note_sources where kind = 'feed' and enabled",
  async run(site, { now, signal }) {
    if (!site || !(await standing(site.workspace_id)).reports) return;
    const rows = await sql<SourceRow>("select * from frondsight.note_sources where site_id = $1 and kind = 'feed' and enabled order by asked_at nulls first, id", [site.id]);
    const left = await through(rows.filter(row => feedIsDue(row, now)), 3, signal, row => followFeed(site, row, now, signal));
    return left.length ? { again: 0 } : undefined;
  },
};

type Searched = "hackernews" | "bluesky";
const SEARCH = { hackernews: searchHackerNews, bluesky: searchBluesky };
/** How far the first look goes back, and by how much the later ones overlap, because a search can be late with what is new. */
const BACK = 30 * DAY, OVERLAP = 2 * DAY;
/** A service that no longer wants to be asked is left alone until then. */
type WordsState = { resting?: Partial<Record<Searched, { until: string; why: string }>> };
interface Wanted extends Pick<SourceRow, "id" | "site_id" | "settings" | "state"> { kind: Searched; hostnames: string[]; workspace_id: string }
interface Word { service: Searched; word: string; wanted: { row: Wanted; /** When it was last looked for with an answer. Null when that is so long ago that it is like the first time. */ last: number | null }[]; waited: number }

/** Every different word, for whom it is, and for how long it has waited. A word of a hundred sites is asked for once. */
async function wordsNow(now: Date): Promise<Word[]> {
  const rows = await sql<Wanted>("select n.id, n.site_id, n.kind, n.settings, n.state, s.hostnames, s.workspace_id from frondsight.note_sources n join frondsight.sites s on s.id = n.site_id where n.kind in ('hackernews', 'bluesky') and n.enabled and s.closed_at is null"), words = new Map<string, Word>();
  // For notes that nobody may read, nobody is asked.
  const shut = new Set(hosted() ? (await sql<WorkspaceRow>(`${WORKSPACE} where w.id = any($1)`, [[...new Set(rows.map(row => row.workspace_id))]])).filter(row => !standingOf(row, row, billingReady()).reports).map(({ id }) => id) : []);
  for (const row of rows) if (!shut.has(row.workspace_id)) for (const word of wordsOf(row, row.kind, row.settings)) {
    const name = word.toLowerCase(), was = row.state.words?.[name], ok = was?.ok ? Date.parse(was.ok) : 0, one = words.get(`${row.kind} ${name}`) ?? { service: row.kind, word: name, wanted: [], waited: 0 };
    one.wanted.push({ row, last: ok > now.getTime() - BACK ? ok : null });
    one.waited = Math.max(one.waited, now.getTime() - (was ? Date.parse(was.asked) : 0));
    words.set(`${row.kind} ${name}`, one);
  }
  return [...words.values()].filter(({ waited }) => waited >= HOUR - ALMOST).sort((a, b) => b.waited - a.waited);
}
/** Writes down how it went, for all who want the word. What went wrong with another word of theirs stays there to be read, as long as that one is looked for. */
const WORDS = "coalesce(s.state->'words', '{}') || jsonb_build_object($2::text, (coalesce(s.state->'words'->$2::text, '{}') - 'error') || $3::jsonb)";
const wordWent = ({ word, wanted }: Word, now: Date, error?: string) => sql(`update frondsight.note_sources s set asked_at = $4, ok_at = case when $5 then $4 else s.ok_at end, state = s.state || jsonb_build_object('words', ${WORDS}), error = (select one.value->>'error' from jsonb_each(${WORDS}) one where one.value ? 'error' and (one.value->>'asked')::timestamptz > $4 - interval '1 day' limit 1)
  where s.id = any($1)`, [wanted.map(({ row }) => row.id), word, JSON.stringify({ asked: now.toISOString(), ...(error ? { error: error.slice(0, 300) } : { ok: now.toISOString() }) } satisfies NonNullable<SourceState["words"]>[string]), now, !error]);
async function share({ word, wanted }: Word, hits: Hit[], now: Date) {
  for (const { row, last } of wanted) {
    const from = last === null ? now.getTime() - BACK : last - OVERLAP, mine = hits.filter(hit => (!hit.at || hit.at.getTime() >= from) && isWelcome(hit, row.settings)), site = mine.length ? await siteById(row.site_id) : undefined;
    // The headline of a story is kept. What somebody wrote is only asked for when somebody opens the box.
    if (site) await saveFound(site, row, mine.map(({ at, link, title }) => ({ kind: "mention", at, text: title, link, word })), { now, past: last === null });
  }
}
const words: Chore<WordsState> = {
  id: "notes-words", everyMinutes: 5, outside: true, sites: null,
  async run(_, { state, now, signal }) {
    const resting = Object.fromEntries(Object.entries(state.resting ?? {}).filter(([, { until }]) => until > now.toISOString())) as NonNullable<WordsState["resting"]>, stopped = new Set<Searched>(), wrong = { hackernews: 0, bluesky: 0 };
    const rest = await through((await wordsNow(now)).filter(({ service }) => !resting[service]), 4, signal, async one => {
      const { service, word, wanted } = one;
      if (stopped.has(service)) return;
      const since = new Date(Math.min(...wanted.map(({ last }) => (last === null ? now.getTime() - BACK : last - OVERLAP)))), hits = await SEARCH[service](word, { since, signal }).catch(theirs);
      if (!(hits instanceof Error)) { wrong[service] = 0; await share(one, hits, now); await wordWent(one, now); return; }
      if (signal.aborted) return;
      // A service that has enough, or that we have asked enough, is no fault of this word. It stays due.
      if (isRefused(hits)) resting[service] = { until: new Date(now.getTime() + DAY).toISOString(), why: hits.message };
      if (isRefused(hits) || isBusy(hits)) return void stopped.add(service);
      await wordWent(one, now, hits.message);
      // Three in a row are not about words. The others are tried in the next round.
      if (++wrong[service] >= 3) stopped.add(service);
    });
    for (const [service, { why }] of Object.entries(resting)) await sql("update frondsight.note_sources set asked_at = $3, error = $2 where kind = $1 and enabled and error is distinct from $2", [service, why, now]);
    return { state: { resting }, again: rest.some(({ service }) => !stopped.has(service)) ? 0 : undefined };
  },
};

/** So many posts are asked for in one run. */
const PIECE = 60;
type GoneState = { /** The services that are through for today. */ done?: string[]; /** The last link that was asked for. */ after?: string };
const gone: Chore<GoneState> = {
  id: "notes-gone", everyMinutes: 24 * 60, outside: true, sites: null,
  async run(_, { state: { done = [], after }, now, signal }) {
    const all = Object.keys(ASKED) as (keyof typeof SERVICES)[], service = all.find(one => !done.includes(one));
    if (!service) return { state: {} };
    const begins = ASKED[service]!, links = (await sql<{ link: string }>(`select distinct n.link collate "C" as link from frondsight.notes n where n.link collate "C" > $1 and n.link collate "C" < $2 and n.created_at > $3 order by 1 limit ${PIECE}`, [after ?? begins, `${begins}~`, new Date(now.getTime() - 30 * DAY)])).map(({ link }) => link);
    let wrong = 0;
    const rest = await through(links, 4, signal, async link => {
      if (wrong >= 3) return;
      const look = await lookAt(link, signal).catch(theirs);
      if (look instanceof Error) return void wrong++;
      wrong = 0;
      if (look?.state === "gone") await forgetPost(link);
    });
    // When nobody answers over there, tomorrow is soon enough.
    if (wrong < 3 && (rest.length || links.length === PIECE)) return { state: { done, after: links[links.length - rest.length - 1] ?? after }, again: 0 };
    return done.length + 1 < all.length ? { state: { done: [...done, service] }, again: 0 } : { state: {} };
  },
};

/** So many visitors on one day make a site worth a note, which is new when it sent nobody in so many days before. */
const VISITORS = 3, QUIET = 90 * DAY, NEW_A_DAY = 20, HOSTS = 5_000, DAYS_BACK = 7;
const ENGINE = /(?:^|\.)(google|bing|yahoo|yandex|duckduckgo|baidu|ecosia|qwant|naver|seznam|brave|kagi|startpage|mojeek)\./;
/** The apps, the short addresses and the countries of one service are one site. */
function siteBehind(host: string): string {
  const { id, hosts } = serviceAt(host);
  return id !== host ? hosts[0] : classify({ referrerHost: host }) === "Organic search" ? ENGINE.exec(host)?.[1] ?? host : host;
}
const SENT = `s.site_id = $1 and s.started_at < $2 and s.referrer_host is not null and ${notExcluded("s")}`;
/** Remembers sites with the first day on which they sent somebody. The oldest make room. */
const seen = (site: Site, days: [host: string, day: string][]) => sql(`with new as (insert into frondsight.seen_hosts (site_id, host, first_day) select $1, x.host, x.day from unnest($2::text[], $3::date[]) x (host, day) on conflict do nothing)
  delete from frondsight.seen_hosts where site_id = $1 and host in (select host from frondsight.seen_hosts where site_id = $1 order by first_day desc, host offset greatest(0, $4::int - cardinality($2::text[])))`, [site.id, days.map(([host]) => host), days.map(([, day]) => day), HOSTS]);
async function newOn(site: Site, day: string, now: Date) {
  const [year, month, date] = day.split("-").map(Number), from = localMidnight(year, month, date, site.timezone), to = localMidnight(year, month, date + 1, site.timezone);
  const rows = await ask<{ host: string; n: number; at: Date }>(site.id, `select s.referrer_host as host, ${visitorsSql("s")} as n, min(s.started_at) as at from frondsight.sessions s where ${SENT} and s.started_at >= $3 group by 1 order by 2 desc, 1`, [site.id, to, from]);
  const sent = new Map<string, { host: string; n: number; at: Date }>();
  for (const { host, n, at } of rows) { const name = siteBehind(host), there = sent.get(name); sent.set(name, there ? { host: there.host, n: there.n + n, at: at < there.at ? at : there.at } : { host, n, at }); }
  const many = [...sent].filter(([, { n }]) => n >= VISITORS), known = new Set((await sql<{ host: string }>("select host from frondsight.seen_hosts where site_id = $1 and host = any($2)", [site.id, many.map(([name]) => name)])).map(({ host }) => host)), fresh = many.filter(([name]) => !known.has(name));
  if (!fresh.length) return;
  const before = new Set((await ask<{ host: string }>(site.id, `select distinct s.referrer_host as host from frondsight.sessions s where ${SENT} and s.started_at >= $3`, [site.id, from, new Date(from.getTime() - QUIET)])).map(({ host }) => siteBehind(host)));
  await saveFound(site, null, fresh.filter(([name]) => !before.has(name)).sort(([, a], [, b]) => b.n - a.n).slice(0, NEW_A_DAY).map(([name, { host, at }]) => ({ kind: "source", at, text: `First visitors from ${serviceAt(host).label}`, link: null, key: `source:${name}`, word: host })), { now });
  await seen(site, fresh.map(([name]) => [name, day]));
}
const newSites: Chore<{ /** The last day that was looked through. */ day?: string }> = {
  id: "notes-new-sites", everyMinutes: 24 * 60, sites: "select id from frondsight.sites where new_sites",
  async run(site, { state, now }) {
    if (!site) return;
    const { year, month, day } = localDate(now, site.timezone), dayBack = (days: number) => isoDate(localMidnight(year, month, day - days, site.timezone), site.timezone), again = Math.ceil((localMidnight(year, month, day + 1, site.timezone).getTime() - now.getTime()) / 60_000) + 10;
    if (!(await standing(site.workspace_id)).reports) return { state, again };
    if (state.day === undefined) {
      // Without this, every site that has ever sent somebody would be new on the first day.
      const hosts = await ask<{ host: string; at: Date }>(site.id, `select s.referrer_host as host, min(s.started_at) as at from frondsight.sessions s where ${SENT} group by 1 order by count(*) desc, 1 limit ${2 * HOSTS}`, [site.id, localMidnight(year, month, day, site.timezone)]), first = new Map<string, Date>();
      for (const { host, at } of hosts) { const name = siteBehind(host), there = first.get(name); if (!there || at < there) first.set(name, at); }
      await seen(site, [...first].slice(0, HOSTS).map(([name, at]) => [name, isoDate(at, site.timezone)]));
    } else for (let back = DAYS_BACK; back > 0; back--) if (dayBack(back) > state.day) await newOn(site, dayBack(back), now);
    return { state: { day: dayBack(1) }, again };
  },
};

export const noteChores: Chore[] = [feeds, words, gone, newSites];
