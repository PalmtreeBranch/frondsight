import { stillMay } from "../auth/rights.ts";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { OutsideProblem, readAddress } from "../core/outside.ts";
import { decrypt, encrypt, randomToken, safeEqual } from "../core/secret.ts";
import { standardKey } from "../core/signature.ts";
import { siteById, type Site } from "../core/sites.ts";
import { billingReady } from "../operator.ts";
import { LOCAL } from "../ingest/origin.ts";
import { looksPersonal } from "../ingest/privacy.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import type { By } from "../reports/types.ts";
import { standingOf, WORKSPACE, type WorkspaceRow } from "../workspace/standing.ts";
import { searchBluesky } from "./sources/bluesky.ts";
import type { Wanted } from "./sources/code.ts";
import { fetchFeed, NoFeed, type Entry, type Version } from "./sources/feed.ts";
import { searchHackerNews } from "./sources/hackernews.ts";
import { type Hit, isRefused } from "./sources/shape.ts";
import { holdsWord, isDomain, line } from "./texts.ts";
import { isSourceKind, SOURCES, type SourceKind } from "./types.ts";

/**
 * Where notes come from by themselves. GitHub, GitLab and everything that can call an address send what is new. Feeds, Hacker
 * News and Bluesky are asked, and only when somebody here has said so. Who may change all this is decided before: it lets
 * something in, so it takes the right "share".
 */
export interface CodeSettings extends Wanted { /** The project it is connected to, once that has said so. */ name?: string; /** For a GitLab before 19.0, which sends its secret as it is and signs nothing. */ plain?: boolean }
export interface FeedSettings { url: string; as: "release" | "mention"; name?: string; /** No admin named it, so on an install of one's own it may not lead into the own network, today or later. */ outside?: true }
/** Beside the domains of the site, which are always looked for. */
export interface WatchSettings { words: string[]; without: string[] }
export type Settings = Partial<CodeSettings & FeedSettings & WatchSettings>;

/** What the background and the hooks remember about a source. Each of them writes its own names and leaves the others. */
export interface SourceState {
  /** How many notes came in on a day, and how many more there would have been. */ came?: { day: string; n: number; left: number };
  version?: Version; /** How often in a row it went wrong. */ failed?: number;
  /** For every word in lower case when it was last asked for, when that last went well, and what went wrong since. */ words?: Record<string, { asked: string; ok?: string; error?: string }>;
}
export interface SourceRow { id: string; site_id: string; kind: SourceKind; settings: Settings; secret_enc: string | null; enabled: boolean; last_at: Date | null; asked_at: Date | null; ok_at: Date | null; error: string | null; state: SourceState; created_at: Date }

/** A source as the page shows it. Its secret is not among this. */
export interface SourceView {
  id: string; kind: SourceKind; name: string; enabled: boolean; settings: Settings; /** False as long as it waits for the token that GitLab shows. */ ready: boolean;
  /** When its last note came, when it was last asked or heard from, and when that last went well. */ lastAt: string | null; askedAt: string | null; okAt: string | null; error: string | null;
  today: { added: number; left: number }; notes: number;
}
const COLUMNS = "s.id, s.site_id, s.kind, s.settings, s.secret_enc, s.enabled, s.last_at, s.asked_at, s.ok_at, s.error, s.state, s.created_at";
export const nameOf = ({ kind, settings }: Pick<SourceRow, "kind" | "settings">) => settings.name || (settings.url && URL.parse(settings.url)?.host) || SOURCES[kind];
const viewOf = (row: SourceRow & { notes?: number }): SourceView => {
  const came = row.state.came?.day === new Date().toISOString().slice(0, 10) ? row.state.came : undefined;
  return { id: row.id, kind: row.kind, name: nameOf(row), enabled: row.enabled, settings: row.settings, ready: row.kind !== "gitlab" || !!row.secret_enc, lastAt: row.last_at?.toISOString() ?? null, askedAt: row.asked_at?.toISOString() ?? null, okAt: row.ok_at?.toISOString() ?? null, error: row.error, today: { added: came?.n ?? 0, left: came?.left ?? 0 }, notes: row.notes ?? 0 };
};
export const listSources = async (site: Site) => (await sql<SourceRow & { notes: number }>(`select ${COLUMNS}, (select count(*) from frondsight.notes n where n.site_id = s.site_id and n.source_id = s.id and not n.hidden) as notes from frondsight.note_sources s where s.site_id = $1 order by s.created_at, s.id`, [site.id])).map(viewOf);
/** A source with everything about it, for code that calls or checks. Never for a page. */
export const sourceRow = async (id: string): Promise<SourceRow | undefined> => (isUuid(id) ? one<SourceRow>(`select ${COLUMNS} from frondsight.note_sources s where s.id = $1`, [id]) : undefined);
const mine = async (site: Site, id: string) => { const row = await sourceRow(id); if (row?.site_id !== site.id) throw new Error("This source is not there any more."); return row; };

/** Where GitHub, GitLab or a tool has to send to. The one for tools holds its key, for those that can send no header. */
export const PATHS: Partial<Record<SourceKind, string>> = { github: "/api/hooks/github/", gitlab: "/api/hooks/gitlab/", posts: "/api/hooks/notes/" };
/** The key for the one address: the number of the source, so that it is found, and what nobody can guess. */
const keyFor = (id: string, secret: string) => `fsn_${id.replaceAll("-", "")}_${secret}`;
export function readKey(key: string): { id: string; secret: string } | null {
  const [, id, secret] = /^fsn_([0-9a-f]{32})_([\w-]{20,64})$/.exec(key) ?? [];
  return id ? { id: id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"), secret } : null;
}
/** What to paste over there. Only for somebody who may change sources, because whoever has it can write notes. */
export async function connectionOf(site: Site, id: string): Promise<{ address: string; secret: string | null }> {
  const row = await mine(site, id), path = PATHS[row.kind], secret = decrypt(row.secret_enc);
  if (!path) throw new Error("This source is asked, and sends nothing by itself.");
  if (row.kind === "posts") { const key = secret ? keyFor(row.id, secret) : null; return { address: `${publicUrl()}${path}${key ?? ""}`, secret: key }; }
  // GitLab makes its own token and shows it once, so there is nothing to show here. The one that we made for an older GitLab is ours.
  return { address: `${publicUrl()}${path}${row.id}`, secret: row.kind === "gitlab" && !row.settings.plain ? null : secret };
}
export const holdsSecret = (row: Pick<SourceRow, "secret_enc">, given: string) => { const secret = decrypt(row.secret_enc); return !!secret && safeEqual(secret, given); };

/** For a site, for a workspace, and for one during its trial. Only the first counts on an install of one's own. */
const ROOM = { site: 20, workspace: 50, trial: 5 }, WORDS = 3, WITHOUT = 20;
/** One of these is enough for a site. */
const SINGLE: readonly SourceKind[] = ["hackernews", "bluesky", "posts"];
async function roomForSource(db: Queryable, site: Site) {
  const { rows: [{ here, all }] } = await db.query("select count(*) filter (where s.site_id = $1) as here, count(*) as all from frondsight.note_sources s join frondsight.sites t on t.id = s.site_id where t.workspace_id = $2 and t.closed_at is null", [site.id, site.workspace_id]);
  if (here >= ROOM.site) throw new Error(`A site has room for ${ROOM.site} sources of notes. Remove one that you no longer need.`);
  if (!hosted()) return;
  const row: WorkspaceRow | undefined = (await db.query(`${WORKSPACE} where w.id = $1`, [site.workspace_id])).rows[0], trial = standingOf(row, row, billingReady()).state === "trial";
  if (all >= (trial ? ROOM.trial : ROOM.workspace)) throw new Error(trial ? `During the trial a workspace has room for ${ROOM.trial} sources of notes. Choose a plan to add more.` : `A workspace has room for ${ROOM.workspace} sources of notes. Remove one that you no longer need.`);
}

const wordList = (value: unknown): string[] => (Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []).slice(0, 100).flatMap(word => (typeof word === "string" ? line(word.replace(/["\\]/g, ""), 100) || [] : []));
const once = (words: string[]) => words.filter((word, i) => words.findIndex(other => other.toLowerCase() === word.toLowerCase()) === i);
/** Types of commits, such as "feat, fix". People write the colon along. */
const typesIn = (value: unknown) => once(wordList(value).map(word => word.toLowerCase().replace(/[^a-z]/g, "")).filter(Boolean)).slice(0, 20);
function codeSettings(input: Settings, was: Settings = {}): CodeSettings {
  const flag = (name: "commits" | "releases" | "deployments", usual: boolean) => (typeof input[name] === "boolean" ? input[name] : was[name] ?? usual);
  return { ...(was.name ? { name: was.name } : {}), ...(input.plain ?? was.plain ? { plain: true } : {}), commits: flag("commits", true), releases: flag("releases", true), deployments: flag("deployments", false), only: input.only === undefined ? was.only ?? [] : typesIn(input.only) };
}
/** Words to look for on other sites. Nobody is to be watched there, so a mail address or a number is none. */
export function readWords(input: { words?: unknown; without?: unknown }): WatchSettings {
  const words = once(wordList(input.words)), without = once(wordList(input.without));
  if (words.length > WORDS) throw new Error(`There is room for ${WORDS} words beside the address of the site.`);
  if (without.length > WITHOUT) throw new Error(`There is room for ${WITHOUT} words that a post must not hold.`);
  for (const word of words) {
    if (looksPersonal(word) || word.startsWith("@")) throw new Error("Look for the name of a product or a company, and never for a person.");
    if (word.length > 40 || word.replace(/[^\p{L}\p{N}]/gu, "").length < 3) throw new Error(`"${word}" is ${word.length > 40 ? "too long" : "too short"}. A word to look for has 3 to 40 characters.`);
  }
  return { words, without };
}
/** The domains that are looked for: as posts write them, without "www.". Three at most, the first of them first. */
export function domainsOf(site: Pick<Site, "hostnames">, kind: "hackernews" | "bluesky"): string[] {
  const hosts = [...new Set(site.hostnames.map(host => host.toLowerCase().replace(/^www\./, "")))].filter(host => isDomain(host) && !LOCAL.test(host));
  // Whoever looks for example.com on Hacker News finds docs.example.com with it. Bluesky takes a host by its word.
  return (kind === "bluesky" ? hosts : hosts.filter(host => !hosts.some(other => host.endsWith(`.${other}`)))).slice(0, 3);
}
/** Everything that is looked for on behalf of a site. */
export const wordsOf = (site: Pick<Site, "hostnames">, kind: "hackernews" | "bluesky", settings: Settings) => once([...domainsOf(site, kind), ...(settings.words ?? [])]);
/** Whether somebody wants to know about a post with these words. */
export const isWelcome = (hit: Pick<Hit, "words">, { without = [] }: Settings) => !without.some(word => holdsWord(hit.words, word));

/**
 * Adds a source, or gives back the one that is there where one is enough. GitHub gets a secret from here. GitLab makes a token of
 * its own, which `changeSource` takes, except where somebody chose `plain`. A feed is read first, so nobody follows a page that is none.
 */
export async function addSource(site: Site, kind: SourceKind, input: Settings, by: By, outside?: true): Promise<SourceView> {
  if (!isSourceKind(kind)) throw new Error("There is no such source.");
  let settings: Settings = {}, secret: string | null = null;
  if (kind === "github" || kind === "gitlab") { settings = codeSettings(input); secret = kind === "github" || settings.plain ? randomToken(32) : null; }
  if (kind === "posts") secret = randomToken(32);
  if (kind === "hackernews" || kind === "bluesky") { settings = { ...readWords(input) }; if (!wordsOf(site, kind, settings).length) throw new Error("Say which address the site has, or write a word to look for."); }
  if (kind === "feed") { const { address, title } = await findFeed(site, input.url, input.as === "release", outside); settings = { url: address, as: input.as === "release" ? "release" : "mention", ...(title ? { name: title } : {}), ...(outside ? { outside } : {}) }; }
  const id = await tx(async db => {
    // The workspace is held, so two at once cannot both take the last place.
    if (by.kind === "member") await stillMay(db, site.id, by.id, "share");
    else await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [site.workspace_id]);
    const same = (await db.query("select s.id, s.settings ? 'outside' as outside from frondsight.note_sources s where s.site_id = $1 and s.kind = $2 and ($3 or s.kind = 'feed' and s.settings->>'url' = $4) limit 1", [site.id, kind, SINGLE.includes(kind), settings.url ?? null])).rows[0];
    // An admin who names the same feed vouches for it.
    if (same && kind === "feed" && (outside || !same.outside)) throw new Error("This feed is followed already.");
    if (same) { await db.query("update frondsight.note_sources set settings = settings - 'outside' || $2, enabled = true where id = $1", [same.id, JSON.stringify(settings)]); return same.id as string; }
    await roomForSource(db, site);
    return (await db.query("insert into frondsight.note_sources (site_id, kind, settings, secret_enc, created_by) values ($1, $2, $3, $4, $5) returning id", [site.id, kind, JSON.stringify(settings), secret && encrypt(secret), by.kind === "member" ? by.id : null])).rows[0].id as string;
  });
  if (kind === "hackernews" || kind === "bluesky") await forgetWords(site, id, wordsOf(site, kind, settings));
  return viewOf(await mine(site, id));
}
/** Changes what is named: whether it is on, what it takes, and the token that GitLab showed. */
export async function changeSource(site: Site, id: string, input: Settings & { enabled?: boolean; token?: string }): Promise<SourceView> {
  const row = await mine(site, id), { kind } = row;
  let settings = row.settings, secret = row.secret_enc;
  if (kind === "github" || kind === "gitlab") {
    settings = codeSettings(input, row.settings);
    if (kind === "gitlab" && settings.plain && !row.settings.plain) secret = encrypt(randomToken(32));
    if (kind === "gitlab" && input.token !== undefined) {
      const token = String(input.token).trim();
      if (!/^whsec_[A-Za-z\d+/_-]{16,200}={0,2}$/.test(token) || standardKey(token).length < 16) throw new Error("The token begins with whsec_. GitLab shows it once, under Generate signing token.");
      secret = encrypt(token); delete settings.plain;
    }
  }
  if (kind === "hackernews" || kind === "bluesky") settings = readWords({ words: input.words ?? row.settings.words, without: input.without ?? row.settings.without });
  if (kind === "feed" && input.as) settings = { ...settings, as: input.as === "release" ? "release" : "mention" };
  await sql("update frondsight.note_sources set settings = $3, secret_enc = $4, enabled = $5 where site_id = $1 and id = $2", [site.id, id, JSON.stringify(settings), secret, input.enabled ?? row.enabled]);
  if (kind === "hackernews" || kind === "bluesky") await forgetWords(site, id, wordsOf(site, kind, settings));
  return viewOf(await mine(site, id));
}
/** What is remembered of words that nobody looks for any more goes, and with it what went wrong with them. */
const forgetWords = (site: Site, id: string, words: string[]) => sql(`update frondsight.note_sources s set state = s.state || jsonb_build_object('words', w.words), error = (select one.value->>'error' from jsonb_each(w.words) one where one.value ? 'error' limit 1)
  from (select n.id, coalesce((select jsonb_object_agg(one.key, one.value) from jsonb_each(n.state->'words') one where one.key = any($3)), '{}') as words from frondsight.note_sources n where n.site_id = $1 and n.id = $2 and n.state ? 'words') w where s.id = w.id`, [site.id, id, words.map(word => word.toLowerCase())]);
/** A new secret in place of one that got out. From then on nothing that was sent with the old one is taken. */
export async function renewSecret(site: Site, id: string): Promise<{ address: string; secret: string | null }> {
  const row = await mine(site, id);
  if (!PATHS[row.kind]) throw new Error("This source has no secret.");
  // A new one for GitLab comes from GitLab. Until it is here, nothing is taken.
  await sql("update frondsight.note_sources set secret_enc = $3 where site_id = $1 and id = $2", [site.id, id, row.kind === "gitlab" && !row.settings.plain ? null : encrypt(randomToken(32))]);
  return connectionOf(site, id);
}
/** Removes a source. The notes that came through it stay, or go with it, except those that somebody here has written anew. */
export async function removeSource(site: Site, id: string, { withNotes = false } = {}): Promise<void> {
  await mine(site, id);
  await tx(async db => {
    if (withNotes) await db.query("delete from frondsight.notes where site_id = $1 and source_id = $2 and made_by = 'source'", [site.id, id]);
    await db.query("delete from frondsight.note_sources where site_id = $1 and id = $2", [site.id, id]);
  });
}

/** Writes down how it went, for whoever opens the page. Without an error everything is well. */
export const heardFrom = (id: string, { error = null, state = {}, name }: { error?: string | null; state?: SourceState; name?: string } = {}) => sql(`update frondsight.note_sources set asked_at = now(), ok_at = case when $2::text is null then now() else ok_at end, error = $2,
  state = state || $3::jsonb, settings = case when $4::text is null then settings else settings || jsonb_build_object('name', $4::text) end where id = $1`, [id, error?.slice(0, 300) ?? null, JSON.stringify(state), name || null]);

/** Somebody who tries out addresses and words makes us call others, so there is an end to it. */
function slowly(site: Site) { if (!limits.connect.allow(limitKey(site))) throw new Error("That was a lot in a short time. Wait a minute, then try again."); }

/** The feeds of places that do not show them: the releases of a project, and the videos of a channel. */
function knownFeed(address: string): string {
  const url = URL.parse(address), [, owner, name] = url?.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/) ?? [];
  if (url?.hostname === "github.com" && name) return `https://github.com/${owner}/${name}/releases.atom`;
  if (url?.hostname === "gitlab.com" && name) return `https://gitlab.com/${owner}/${name}/-/releases.atom`;
  const channel = /^(?:www\.)?youtube\.com$/.test(url?.hostname ?? "") ? url!.pathname.match(/^\/channel\/(UC[\w-]{22})/)?.[1] : undefined;
  return channel ? `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}` : address;
}
/** A page says in its head where its feed is. */
function feedIn(html: string, base: string): string | null {
  const head = html.slice(0, 300_000);
  for (let at = head.indexOf("<link"), seen = 0; at >= 0 && seen < 200; at = head.indexOf("<link", at + 1), seen++) {
    const tag = head.slice(at, at + 2_000).split(">", 1)[0];
    if (/\brel=["']?alternate\b/i.test(tag) && /\btype=["']?application\/(?:rss|atom|feed)\+(?:xml|json)/i.test(tag)) { const href = /\bhref=(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i.exec(tag)?.slice(1).find(Boolean); if (href) return URL.parse(href.replaceAll("&amp;", "&"), base)?.href ?? null; }
  }
  return null;
}
/** Finds the feed behind an address that somebody typed: the address itself, the feed that a page names, or the one of a project or a channel. */
export async function findFeed(site: Site, address: unknown, own = false, outside?: true): Promise<{ address: string; title: string; entries: Entry[] }> {
  slowly(site);
  const typed = typeof address === "string" ? address.trim() : "", given = knownFeed(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
  try { readAddress(given, undefined, outside); } catch (error) { throw typed ? error : new Error("Paste the address of a feed, or of a page that has one."); }
  try { return await feedAt(given, own, outside); }
  catch (error) { const inside = error instanceof NoFeed && feedIn(error.page.html, error.page.address); if (!inside) throw error; return feedAt(inside, own, outside); }
}
async function feedAt(address: string, own: boolean, outside?: true) {
  const answer = await fetchFeed(address, { own, outside });
  if (answer === "same") throw new OutsideProblem("strange");
  // Kept is the address that was asked, or the one it leads on to, so next time there is one step less.
  return { address: answer.address, title: answer.feed.title, entries: answer.feed.entries };
}

export interface Preview { service: "hackernews" | "bluesky"; word: string; at: string | null; link: string; /** The headline, or the beginning of what was written. It is shown and not kept. */ text: string }
/** What the words would have found in the last thirty days, for whoever is about to switch them on. A service that does not answer is named. */
export async function previewWords(site: Site, input: { words?: unknown; without?: unknown; services?: readonly ("hackernews" | "bluesky")[] }): Promise<{ found: Preview[]; silent: string[] }> {
  slowly(site);
  const settings = readWords(input), since = new Date(Date.now() - 30 * 86_400_000), signal = AbortSignal.timeout(20_000), silent = new Set<string>(), found = new Map<string, Preview>();
  await Promise.all((input.services ?? ["hackernews", "bluesky"]).flatMap(service => wordsOf(site, service, settings).map(async word => {
    try { for (const hit of await (service === "bluesky" ? searchBluesky : searchHackerNews)(word, { since, signal })) if (isWelcome(hit, settings) && !found.has(hit.link)) found.set(hit.link, { service, word, at: hit.at?.toISOString() ?? null, link: hit.link, text: line(hit.says, 200) }); }
    catch (error) { if (!isRefused(error) && !(error instanceof Error)) throw error; silent.add(SOURCES[service]); }
  })));
  return { found: [...found.values()].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")), silent: [...silent] };
}

/** The site and the source behind a hook, or nothing when one of them is not there any more. */
export async function openSource(id: string, kind: SourceKind): Promise<{ site: Site; row: SourceRow } | null> { const row = await sourceRow(id), site = row?.kind === kind ? await siteById(row.site_id) : undefined; return row && site ? { site, row } : null; }
