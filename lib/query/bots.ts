import { BOTS, CLASSES, type BotClass, type BotKind } from "../bots/data.ts";
import { companyId, idsOf, nameOf } from "../bots/groups.ts";
import { botById } from "../bots/known.ts";
import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { scrubPath } from "../ingest/privacy.ts";
import { ask, askOne } from "./ask.ts";
import { notExcluded } from "./filters.ts";
import { before, localDate, localMidnight, slotAt, slotsOf, type Range } from "./range.ts";

/**
 * What bots fetched from a site. A fetch is one request of a bot for a page or for a file that is there for bots.
 *
 * What is older than about 90 days stands by the month. A month that lies only partly in a period counts by the share of its
 * days, and then `exact` is false, so a page can say so.
 */
export interface BotFilters {
  /** Only these, in the words of lib/bots/groups.ts: "gptbot", "company:openai", "class:answer", "kind:seo". A word that means nothing finds nothing. */ only?: readonly string[];
  /** All but these, in the same words. */ without?: readonly string[];
  /** A path such as /llms.txt, a pattern such as /blog/*, or a word that stands somewhere in a path. */ page?: string;
  /** Leaves out what only says that it is this bot. */ proven?: boolean;
  /** Leaves out what could have been proven and was not. Bots that nobody can prove stay. */ believed?: boolean;
}
export interface BotSums {
  fetches: number;
  /** Proven by the address, its name or a signature. */ proven: number;
  /** Could have been proven and was not. The others are bots whose makers offer no way. */ failed: number;
  /** With a status that the server told. Some senders do not know it. */ told: number;
  /** Of those: 400 and above, and 404 or 410 alone. */ errors: number; missed: number;
}
type Period = Pick<Range, "from" | "to">;

const none = (): BotSums => ({ fetches: 0, proven: 0, failed: 0, told: 0, errors: 0, missed: 0 });
/** The share of what was answered with an error, among all whose answer is known. Null when that is nobody. */
export const errorShare = ({ told, errors }: BotSums): number | null => (told ? errors / told : null);
const MISSED = [404, 410], PROVEN = "('list', 'name', 'signature')", MOST_STARS = 5;
function put(sums: BotSums, { proof, status, fetches }: { proof: string; status: number; fetches: number }) {
  sums.fetches += fetches;
  if (proof === "failed") sums.failed += fetches; else if (proof !== "none") sums.proven += fetches;
  if (status) sums.told += fetches;
  if (status >= 400) sums.errors += fetches;
  if (MISSED.includes(status)) sums.missed += fetches;
}

/** The path that a search means. An address as it stands in a browser counts by its path. A pattern never becomes a regular expression. */
function pageSql(params: Params, text: string): string {
  const typed = text.trim().slice(0, 200).split(/[?#]/)[0], page = typed.replace(/^https?:\/\/[^/]*$/i, "/").replace(/^https?:\/\/[^/]*/i, ""), stars = page.split("*").slice(0, MOST_STARS + 1);
  if (!page) return "true";
  if (stars.length === 1 && page.startsWith("/")) return `c.path in (${params.add(page)}, ${params.add(scrubPath(page))})`;
  const literal = stars.map(part => part.replace(/[\\%_]/g, "\\$&"));
  return `c.path like ${params.add(stars.length === 1 ? `%${literal[0]}%` : literal.join("%"))}`;
}
function whereSql(params: Params, { only, without, page, proven, believed }: BotFilters): string {
  const parts: string[] = [], off = without?.length ? idsOf(without) : undefined;
  if (only?.length) parts.push(`c.bot = any(${params.add([...idsOf(only)].filter(id => !off?.has(id)))}::text[])`); else if (off?.size) parts.push(`c.bot <> all(${params.add([...off])}::text[])`);
  if (proven) parts.push(`c.proof in ${PROVEN}`);
  if (believed) parts.push("c.proof <> 'failed'");
  if (page) parts.push(pageSql(params, page));
  return parts.map(part => ` and ${part}`).join("");
}

const DAY = 86_400_000;
interface Month { start: number; end: number; /** How much of it lies in the period. */ share: number }
/** The months that a period meets and that can be summed up already. */
function monthsOf({ from, to }: Period, timezone: string): Month[] {
  if (from.getTime() > Date.now() - 89 * DAY) return [];
  return slotsOf({ from, to, bucket: "month" }, timezone).map(({ start }) => {
    const { year, month } = localDate(new Date(start), timezone), end = localMidnight(year, month + 1, 1, timezone).getTime();
    return { start, end, share: Math.max(0, Math.min(end, to.getTime()) - Math.max(start, from.getTime())) / (end - start) };
  });
}
/**
 * The rows of a period with `hits` as they count in it, as a table to read from. A sum of a month stands at its first moment. That
 * was the first one of the time zone that the site had when it was made, so two days more or less are the same month.
 */
function rowsSql(params: Params, site: Site, period: Period, filters: BotFilters, also = ""): string {
  const months = monthsOf(period, site.timezone), id = params.add(site.id), where = `${whereSql(params, filters)}${also && ` and ${also}`}`, columns = "c.bot, c.proof, c.path, c.status";
  const hours = `select ${columns}, c.hour, c.hits::float8 as hits, false as cut from frondsight.crawls c where c.site_id = ${id} and c.span = 'hour' and c.hour >= ${params.add(period.from)} and c.hour < ${params.add(period.to)}${where}`;
  return months.length ? `(${hours} union all select ${columns}, m.start, c.hits * m.share, m.share < 1 from unnest(${params.add(months.map(month => new Date(month.start)))}::timestamptz[], ${params.add(months.map(month => month.share))}::float8[]) as m (start, share)
    join frondsight.crawls c on c.site_id = ${id} and c.span = 'month' and c.hour > m.start - interval '2 days' and c.hour < m.start + interval '2 days'${where})` : `(${hours})`;
}

interface Sum { bot: string; proof: string; status: number; fetches: number; last: Date; cut: boolean }
async function sumsOf(site: Site, period: Period, filters: BotFilters): Promise<Sum[]> {
  if (period.from >= period.to) return [];
  const params = new Params(), rows = rowsSql(params, site, period, filters);
  return ask<Sum>(site.id, `select bot, proof, status, round(sum(hits))::bigint as fetches, max(hour) as last, bool_or(cut) as cut from ${rows} r group by 1, 2, 3`, params.values);
}

export interface BotRow extends BotSums { id: string; name: string; class: BotClass; kind?: BotKind; /** Fetches in the period before. */ before: number; /** The hour of the latest fetch. */ last: string | null }
export interface BotCompany extends BotSums { id: string; name: string; before: number; last: string | null; /** The most active first. */ bots: BotRow[] }
export interface BotReport {
  totals: BotSums; /** Null when the period is held against nothing. */ before: BotSums | null;
  /** All four purposes, also those that nobody came for. */ classes: (BotSums & { id: BotClass; name: string; before: number })[];
  /** Those with a fetch in the period or in the one before. */ companies: BotCompany[];
  /** 0 is a fetch whose status nobody told. */ statuses: { status: number; fetches: number }[];
  exact: boolean;
}
/** Everything about bots but their pages, in two questions: by purpose, company, bot and status, held against the period before. */
export async function botReport(site: Site, range: Range, filters: BotFilters = {}): Promise<BotReport> {
  const [now, then] = await Promise.all([sumsOf(site, range, filters), sumsOf(site, before(range), filters)]);
  const totals = none(), earlier = none(), statuses = new Map<number, number>(), companies = new Map<string, BotCompany>();
  const classes = (Object.keys(CLASSES) as BotClass[]).map(id => ({ ...none(), id, name: CLASSES[id].label as string, before: 0 }));
  const of = (id: string) => {
    // A bot that has left the list keeps its numbers under its id.
    const bot = botById(id), name = bot?.company ?? "Others", key = companyId(name), company = companies.get(key) ?? { ...none(), id: key, name, before: 0, last: null, bots: [] };
    companies.set(key, company);
    let row = company.bots.find(row => row.id === id);
    if (!row) company.bots.push(row = { ...none(), id, name: bot?.name ?? id, class: bot?.class ?? "other", ...(bot?.kind ? { kind: bot.kind } : {}), before: 0, last: null });
    return { company, row, type: classes.find(entry => entry.id === row.class)! };
  };
  for (const sum of now) {
    const { company, row, type } = of(sum.bot), last = sum.last.toISOString();
    for (const sums of [totals, company, row, type]) put(sums, sum);
    for (const entry of [company, row]) if (!entry.last || entry.last < last) entry.last = last;
    statuses.set(sum.status, (statuses.get(sum.status) ?? 0) + sum.fetches);
  }
  for (const sum of then) { const { company, row, type } = of(sum.bot); put(earlier, sum); for (const entry of [company, row, type]) entry.before += sum.fetches; }
  const most = (a: BotSums & { before: number; name: string }, b: typeof a) => b.fetches - a.fetches || b.before - a.before || a.name.localeCompare(b.name);
  for (const company of companies.values()) company.bots.sort(most);
  return { totals, before: range.versus === "none" ? null : earlier, classes, companies: [...companies.values()].sort(most), statuses: [...statuses].map(([status, fetches]) => ({ status, fetches })).sort((a, b) => b.fetches - a.fetches), exact: ![...now, ...then].some(sum => sum.cut) };
}

export type BotSplit = "all" | "class" | "company" | "bot" | "page";
export interface BotSeries { /** Where each point begins, in the time of the site: YYYY-MM-DDTHH:MM. */ at: string[]; lines: { /** A word for `only`, or a path. */ id: string; name: string; values: number[] }[]; exact: boolean }
const MOST_LINES = 10;
/**
 * Fetches over time, by `range.bucket`. `lines` are the companies, bots or pages that were ticked, ten at most. Without them
 * the five with the most fetches are taken. For the line of the period before, ask once more with `before(range)`.
 */
export async function botSeries(site: Site, range: Range, by: BotSplit, filters: BotFilters = {}, lines?: readonly string[]): Promise<BotSeries> {
  const slots = slotsOf(range, site.timezone), at = slots.map(slot => slot.at);
  if (range.from >= range.to) return { at: [], lines: [], exact: true };
  const ticked = lines?.slice(0, MOST_LINES), paths = by !== "page" ? undefined : ticked ?? (await mostFetched(site, range, filters, { limit: 5 })).map(page => page.path);
  const params = new Params(), months = monthsOf(range, site.timezone), id = params.add(site.id), where = `${whereSql(params, filters)}${paths ? ` and c.path = any(${params.add(paths)}::text[])` : ""}`, key = paths ? "c.path" : "c.bot";
  const slot = range.bucket === "hour" ? "c.hour" : `date_trunc('${range.bucket}', c.hour at time zone ${params.add(site.timezone)})`;
  // One text for each group. The earliest hour of a group tells its place without another look at the time zone.
  const rows = await ask<{ key: string; at: Date; month: boolean; hits: number }>(site.id, `
    select ${key} as key, min(c.hour) as at, false as month, sum(c.hits)::bigint as hits from frondsight.crawls c where c.site_id = ${id} and c.span = 'hour' and c.hour >= ${params.add(range.from)} and c.hour < ${params.add(range.to)}${where} group by 1, ${slot}
    ${months.length ? `union all select ${key}, m.start, true, sum(c.hits)::bigint from unnest(${params.add(months.map(month => new Date(month.start)))}::timestamptz[]) as m (start) join frondsight.crawls c on c.site_id = ${id} and c.span = 'month' and c.hour > m.start - interval '2 days' and c.hour < m.start + interval '2 days'${where} group by 1, 2` : ""}`, params.values);
  const lineOf = (key: string) => { const bot = by === "page" || by === "all" ? undefined : botById(key); return by === "all" ? "all" : by === "page" ? key : by === "bot" ? key : by === "class" ? `class:${bot?.class ?? "other"}` : `company:${companyId(bot?.company ?? "Others")}`; };
  const found = new Map<string, number[]>(), empty = () => Array<number>(slots.length).fill(0), ends = [...slots.slice(1).map(slot => slot.start), range.to.getTime()];
  let exact = true;
  for (const row of rows) {
    const line = lineOf(row.key), values = found.get(line) ?? empty(), start = row.at.getTime();
    found.set(line, values);
    if (!row.month) { values[Math.max(0, slotAt(slots, start))] += row.hits; continue; }
    // A sum of a month is spread over the points that it meets.
    const month = months.find(month => month.start === start)!;
    slots.forEach((slot, i) => { const share = (Math.min(ends[i], month.end) - Math.max(slot.start, month.start, range.from.getTime())) / (month.end - month.start); if (share > 0) { values[i] += row.hits * share; if (share < 1) exact = false; } });
  }
  const sum = (values: number[]) => values.reduce((all, value) => all + value, 0), top = [...found].sort((a, b) => sum(b[1]) - sum(a[1]) || a[0].localeCompare(b[0])).slice(0, 5).map(([line]) => line);
  const shown = by === "all" ? ["all"] : by === "class" ? Object.keys(CLASSES).map(id => `class:${id}`) : paths ?? ticked ?? top;
  return { at, lines: shown.map(line => ({ id: line, name: by === "all" ? "All bots" : by === "page" ? line : nameOf(line), values: (found.get(line) ?? empty()).map(Math.round) })), exact };
}

/** The lines of companies and single bots together, in the order in which they were named. */
export async function followed(site: Site, range: Range, filters: BotFilters, words: readonly string[]): Promise<BotSeries> {
  const companies = words.filter(word => word.startsWith("company:")), bots = words.filter(word => !word.startsWith("company:"));
  const [some, others] = await Promise.all([companies.length || !bots.length ? botSeries(site, range, "company", filters, companies) : null, bots.length ? botSeries(site, range, "bot", filters, bots) : null]), all = [...some?.lines ?? [], ...others?.lines ?? []];
  return { at: (some ?? others)!.at, lines: words.flatMap(word => all.find(({ id }) => id === word) ?? []), exact: some?.exact !== false && others?.exact !== false };
}

export interface BotPage extends BotSums { /** Empty for all pages beyond the 200 that are kept for one bot in an hour, or the 100 in a month. */ path: string; before: number; last: string; statuses: { status: number; fetches: number }[]; /** The most active first. */ bots: { id: string; name: string; fetches: number }[] }
export interface BotPages { pages: BotPage[]; /** How many there are in all. */ of: number; exact: boolean }
export interface PagesAsked { /** Only what was asked for in vain (404 and 410), most often first. */ missed?: boolean; /** 1 to 1,001. */ limit?: number; offset?: number }
const between = (value: number, least: number, most: number, usual: number) => Math.min(most, Math.max(least, Math.trunc(value) || usual));
const onlyMissed = `c.status in (${MISSED.join(", ")})`;
/** Which pages come first. The rest has no page to look at, so it comes last. */
function mostFetched(site: Site, range: Range, filters: BotFilters, { missed, limit = 100, offset = 0 }: PagesAsked): Promise<{ path: string; of: number }[]> {
  const params = new Params(), rows = rowsSql(params, site, range, filters, missed ? onlyMissed : "");
  return ask(site.id, `select path, count(*) over () as of from ${rows} r group by path order by path = '', sum(hits) desc, path limit ${params.add(between(limit, 1, 1_001, 100))} offset ${params.add(between(offset, 0, 1_000_000, 0))}`, params.values);
}
/** The pages that bots fetched, the most fetched first, each with its bots and what the server answered. */
export async function botPages(site: Site, range: Range, filters: BotFilters = {}, asked: PagesAsked = {}): Promise<BotPages> {
  const found = range.from < range.to ? await mostFetched(site, range, filters, asked) : [], earlier = before(range);
  if (!found.length) return { pages: [], of: 0, exact: true };
  // First which pages, then everything about these few: half as long as grouping all of them by everything.
  const about = <T extends object>(period: Period, columns: string, groups: string): Promise<T[]> => {
    if (period.from >= period.to) return Promise.resolve([]);
    const params = new Params(), rows = rowsSql(params, site, period, { ...filters, page: undefined }, `${asked.missed ? `${onlyMissed} and ` : ""}c.path = any(${params.add(found.map(page => page.path))}::text[])`);
    return ask<T>(site.id, `select path, ${columns}, round(sum(hits))::bigint as fetches from ${rows} r group by ${groups}`, params.values);
  };
  const [rows, then] = await Promise.all([
    about<{ path: string; bot: string | null; proof: string; status: number; fetches: number; last: Date; cut: boolean }>(range, "bot, proof, status, max(hour) as last, bool_or(cut) as cut", "grouping sets ((path, bot), (path, proof, status))"),
    about<{ path: string; fetches: number }>(earlier, "null as bot", "path"),
  ]);
  const pages = new Map(found.map(({ path }): [string, BotPage] => [path, { ...none(), path, before: 0, last: "", statuses: [], bots: [] }]));
  for (const { path, bot, proof, status, fetches, last } of rows) {
    const page = pages.get(path)!, at = last.toISOString();
    if (page.last < at) page.last = at;
    if (bot !== null) { page.bots.push({ id: bot, name: botById(bot)?.name ?? bot, fetches }); continue; }
    put(page, { proof, status, fetches });
    const known = page.statuses.find(one => one.status === status);
    if (known) known.fetches += fetches; else page.statuses.push({ status, fetches });
  }
  for (const { path, fetches } of then) pages.get(path)!.before = fetches;
  for (const page of pages.values()) { page.bots.sort((a, b) => b.fetches - a.fetches || a.name.localeCompare(b.name)); page.statuses.sort((a, b) => b.fetches - a.fetches || a.status - b.status); }
  return { pages: [...pages.values()], of: found[0].of, exact: !rows.some(row => row.cut) };
}

/** What a site has for bots, and how its path looks. */
export const BOT_FILES = {
  robots: { label: "robots.txt", sql: "path = '/robots.txt'" },
  llms: { label: "llms.txt", sql: "path like '%/llms.txt' or path like '%/llms-full.txt'" },
  sitemaps: { label: "Sitemaps", sql: "path like '%sitemap%.xml' or path like '%sitemap%.xml.gz'" },
  markdown: { label: "Markdown", sql: "path like '%.md' or path like '%.mdx'" },
} as const;
export type BotFileKind = keyof typeof BOT_FILES;
export interface BotFile extends BotSums { id: BotFileKind; name: string; /** The most active first. */ bots: { id: string; name: string; fetches: number; missed: number }[] }
/** Who reads what a site has for bots: robots.txt, llms.txt, sitemaps and Markdown. All four are there, also when nobody asked for one. */
export async function botFiles(site: Site, range: Range, filters: BotFilters = {}): Promise<BotFile[]> {
  const kinds = Object.entries(BOT_FILES) as [BotFileKind, (typeof BOT_FILES)[BotFileKind]][], files = kinds.map(([id, { label }]): BotFile => ({ ...none(), id, name: label, bots: [] }));
  if (range.from >= range.to) return files;
  const params = new Params(), rows = rowsSql(params, site, range, filters);
  const found = await ask<{ kind: BotFileKind; bot: string; proof: string; status: number; fetches: number }>(site.id, `
    select case ${kinds.map(([id, { sql }]) => `when ${sql} then '${id}'`).join(" ")} end as kind, bot, proof, status, round(sum(hits))::bigint as fetches from ${rows} r where ${kinds.map(([, { sql }]) => sql).join(" or ")} group by 1, 2, 3, 4`, params.values);
  for (const row of found) {
    const file = files.find(file => file.id === row.kind)!, missed = MISSED.includes(row.status) ? row.fetches : 0, known = file.bots.find(bot => bot.id === row.bot);
    put(file, row);
    if (known) { known.fetches += row.fetches; known.missed += missed; } else file.bots.push({ id: row.bot, name: botById(row.bot)?.name ?? row.bot, fetches: row.fetches, missed });
  }
  for (const file of files) file.bots.sort((a, b) => b.fetches - a.fetches || a.name.localeCompare(b.name));
  return files;
}

export interface NeverFetched { pages: { path: string; /** Page views of people in the period. */ views: number; /** Fetches of other bots in the period. */ others: number }[]; of: number; /** False when one of these bots had so many pages that some of them have no row of their own, so it may have been there after all. */ sure: boolean }
/**
 * The pages that these bots have never fetched, as far back as anything is kept, though people opened them in the period or
 * other bots fetched them. An answer that was an error does not count as fetched. `bots` in the words of lib/bots/groups.ts.
 */
export async function neverFetched(site: Site, range: Period, bots: readonly string[], { limit = 100, offset = 0 } = {}): Promise<NeverFetched> {
  const params = new Params(), id = params.add(site.id), ids = params.add([...idsOf(bots)]), from = params.add(range.from), to = params.add(range.to);
  const found = await ask<{ path: string | null; views: number; others: number; of: number; sure: boolean }>(site.id, `
    with seen as materialized (select distinct path from frondsight.crawls where site_id = ${id} and span in ('hour', 'month') and bot = any(${ids}::text[]) and status < 400),
      known as (
        select e.path, count(*) as views, 0::bigint as others from frondsight.events e where e.site_id = ${id} and e.name = '$pageview' and e.ts >= ${from} and e.ts < ${to} and e.path is not null and ${notExcluded("e")} group by 1
        union all select c.path, 0, sum(c.hits) from frondsight.crawls c where c.site_id = ${id} and c.span = 'hour' and c.hour >= ${from} and c.hour < ${to} and c.path <> '' and c.status < 400 and c.bot <> all(${ids}::text[]) group by 1),
      never as (select path, sum(views)::bigint as views, sum(others)::bigint as others from known k where not exists (select 1 from seen where seen.path = k.path) group by 1),
      shown as (select *, count(*) over () as of from never order by views desc, others desc, path limit ${params.add(between(limit, 1, 100, 100))} offset ${params.add(between(offset, 0, 1_000_000, 0))})
    select s.*, sure from (select not exists (select 1 from seen where path = '') as sure) x left join shown s on true order by views desc, others desc, path`, params.values);
  return { pages: found.flatMap(({ path, views, others }) => (path === null ? [] : [{ path, views, others }])), of: found[0]?.of ?? 0, sure: found[0]?.sure ?? true };
}

/** The bots whose makers publish their addresses. When most of these cannot be confirmed, the address is not the visitor's. */
const LISTED = BOTS.filter(bot => bot.lists).map(bot => bot.id);
export interface BotState {
  /** The hours of the first and the latest fetch that are kept, whatever their proof. Null for both: nothing has come yet. */ first: string | null; last: string | null;
  /** The latest fetches, the newest first, for the page that waits for the first one. */ latest: { bot: string; name: string; proof: string; path: string; status: number; hour: string }[];
  /** In the last 24 hours, of bots whose addresses are published. */ checked: number; failed: number;
  /** More than half of them could not be confirmed, and there were at least twenty: the address that arrives is probably that of a proxy. */ proxy: boolean;
  /** Since when nothing came, when that is longer than a day though bots came on most days before. */ quiet: string | null;
}
/** How the connection of a site does. Cheap enough to be asked every few seconds while somebody sets it up. */
export async function botState(site: Site): Promise<BotState> {
  const [ends, latest, day] = await Promise.all([
    askOne<{ first: Date | null; last: Date | null; days: number }>(site.id, `with ends as (select (select min(hour) from frondsight.crawls where site_id = $1 and span = 'hour') as hour, (select min(hour) from frondsight.crawls where site_id = $1 and span = 'month') as month, (select max(hour) from frondsight.crawls where site_id = $1 and span = 'hour') as last)
      select least(hour, month) as first, last, (select count(*) from generate_series(0, 6) d where exists (select 1 from frondsight.crawls c where c.site_id = $1 and c.span = 'hour' and c.hour > last - (d + 1) * interval '1 day' and c.hour <= last - d * interval '1 day'))::int as days from ends`, [site.id]),
    ask<{ bot: string; proof: string; path: string; status: number; hour: Date }>(site.id, "select bot, proof, path, status, hour from frondsight.crawls where site_id = $1 and span = 'hour' order by hour desc, bot, path limit 5", [site.id]),
    askOne<{ checked: number; failed: number }>(site.id, "select coalesce(sum(hits), 0)::bigint as checked, coalesce(sum(hits) filter (where proof = 'failed'), 0)::bigint as failed from frondsight.crawls where site_id = $1 and span = 'hour' and hour > now() - interval '24 hours' and bot = any($2::text[])", [site.id, LISTED]),
  ]);
  const { checked = 0, failed = 0 } = day ?? {}, last = ends?.last ?? null;
  return {
    first: ends?.first?.toISOString() ?? null, last: last?.toISOString() ?? null, latest: latest.map(row => ({ ...row, name: botById(row.bot)?.name ?? row.bot, hour: row.hour.toISOString() })),
    checked, failed, proxy: checked >= 20 && failed > checked / 2, quiet: last && Date.now() - last.getTime() > 25 * 3_600_000 && ends!.days >= 5 ? last.toISOString() : null,
  };
}

/** How many fetches each site of a workspace took up in the current month, which runs in UTC like the plan. For the page that shows what a workspace uses, beside `botMonth`. */
export const botsBySite = (sites: readonly Site[]): Promise<{ id: string; name: string; fetches: number }[]> => Promise.all(sites.map(async site => ({ id: site.id, name: site.name, fetches: (await askOne<{ fetches: number }>(site.id, "select coalesce(sum(hits), 0)::bigint as fetches from frondsight.crawls where site_id = $1 and span = 'hour' and hour >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'", [site.id]))?.fetches ?? 0 })));
