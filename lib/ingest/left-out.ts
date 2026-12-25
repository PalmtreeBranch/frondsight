import { BlockList, isIP } from "node:net";
import { domainToASCII } from "node:url";
import { sql } from "../core/db.ts";
import { COUNTRIES } from "../search/countries.ts";

/**
 * What a site does not count although its script sends it: pages, addresses of visitors, countries and hosts. It is compared
 * while a visit arrives, and nothing of what is left out is stored but how many there were on a day, and why.
 */
export interface LeftOut { paths?: string[]; addresses?: string[]; countries?: string[]; hosts?: string[] }
export type LeftKind = keyof LeftOut;
/** The word under which it is counted, for each list. */
export const WHY = { paths: "page", addresses: "address", countries: "country", hosts: "host" } as const;
export type Why = (typeof WHY)[LeftKind];
const MOST = 200, STARS = 5, LONGEST = 200;

const NAMES = new Intl.DisplayNames(["en"], { type: "region" }), CODES = new Set(COUNTRIES.values()), plain = (text: string) => text.normalize("NFD").replace(/[^\p{L}]/gu, "").toLowerCase();
const byName = new Map([...CODES].map(code => [plain(NAMES.of(code) ?? code), code]));
const pathOf = (text: string) => { const url = /^https?:\/\//i.test(text) ? URL.parse(text) : null; return url ? url.pathname : text; };

/** One entry as it is kept, or a sentence about what is wrong with it. */
const READ: Record<LeftKind, (text: string) => string> = {
  paths(text) {
    const path = pathOf(text);
    if (!path.startsWith("/") || /\s/.test(path)) throw new Error(`"${text}" is not a page. Write it as it stands behind your domain, such as /pricing or /admin/*.`);
    if (path.split("*").length > STARS + 1) throw new Error(`"${text}" has more than ${STARS} stars.`);
    return path;
  },
  addresses(text) {
    const [address, bits, more] = text.split("/"), kind = isIP(address), size = bits === undefined ? null : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
    if (!kind || more !== undefined || (size !== null && !(size >= 1 && size <= (kind === 4 ? 32 : 128)))) throw new Error(`"${text}" is not an address. Write 203.0.113.7 or 203.0.113.0/24.`);
    return text.toLowerCase();
  },
  countries(text) {
    const code = text.toUpperCase(), found = CODES.has(code) ? code : byName.get(plain(text));
    if (!found) throw new Error(`"${text}" is not a country that we know. Write its English name, or its two letters such as SE.`);
    return found;
  },
  hosts(text) {
    const url = /^https?:\/\//i.test(text) ? URL.parse(text) : null, wide = !url && text.startsWith("*."), host = url ? url.hostname : domainToASCII(wide ? text.slice(2) : text).toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) throw new Error(`"${text}" is not a host. Write staging.example.com, or *.example.com for everything below it.`);
    return `${wide ? "*." : ""}${host.replace(/^www\./, "")}`;
  },
};
/** Reads the lists as somebody wrote them, one entry in each line. Throws a sentence that can be shown. */
export function readLeftOut(given: Record<LeftKind, unknown>): LeftOut {
  const lists: LeftOut = {};
  for (const kind of Object.keys(READ) as LeftKind[]) {
    const lines = String(given[kind] ?? "").slice(0, 60_000).split(/[\n,;]/).map(line => line.trim()).filter(Boolean);
    for (const line of lines) if (line.length > LONGEST) throw new Error(`An entry has ${LONGEST} characters at most.`);
    const entries = [...new Set(lines.map(READ[kind]))];
    if (entries.length) lists[kind] = entries;
  }
  if (Object.values(lists).flat().length > MOST) throw new Error(`${MOST} entries are the most. Take one away first.`);
  return lists;
}
/** The lists as they stand in a form. Countries are written with their names. */
export const writeLeftOut = (lists: LeftOut): Record<LeftKind, string> => ({ paths: (lists.paths ?? []).join("\n"), addresses: (lists.addresses ?? []).join("\n"), countries: (lists.countries ?? []).map(code => NAMES.of(code) ?? code).join("\n"), hosts: (lists.hosts ?? []).join("\n") });

export interface RouteRuleInput { includeHosts?: unknown; includePaths?: unknown; excludePaths?: unknown }
export interface RouteRuleSet { includeHosts?: string[]; includePaths?: string[]; excludePaths?: string[] }

function parseRuleList(value: unknown, kind: "hosts" | "paths"): string[] {
  const raw = Array.isArray(value) ? value.map(item => String(item ?? "")).join("\n") : String(value ?? "");
  const lines = raw.slice(0, 60_000).split(/[\n,;]/).map(line => line.trim()).filter(Boolean);
  for (const line of lines) if (line.length > LONGEST) throw new Error(`An entry has ${LONGEST} characters at most.`);
  return [...new Set(lines.map(READ[kind]))];
}

/** Validates surface route rules (includeHosts, includePaths, excludePaths) using the same host/path rules as exclusions. */
export function readRouteRules(given: RouteRuleInput): RouteRuleSet {
  const rules: RouteRuleSet = {};
  const includeHosts = parseRuleList(given.includeHosts, "hosts");
  const includePaths = parseRuleList(given.includePaths, "paths");
  const excludePaths = parseRuleList(given.excludePaths, "paths");
  if (includeHosts.length) rules.includeHosts = includeHosts;
  if (includePaths.length) rules.includePaths = includePaths;
  if (excludePaths.length) rules.excludePaths = excludePaths;
  if (includeHosts.length + includePaths.length + excludePaths.length > MOST) throw new Error(`${MOST} entries are the most. Take one away first.`);
  return rules;
}

/** Formats route rules for text inputs or textareas. */
export const writeRouteRules = (rules: RouteRuleSet | null | undefined): { includeHosts: string; includePaths: string; excludePaths: string } => ({
  includeHosts: (rules?.includeHosts ?? []).join(", "),
  includePaths: (rules?.includePaths ?? []).join(", "),
  excludePaths: (rules?.excludePaths ?? []).join(", "),
});

/** Whether a text fits a pattern with stars. Its pieces are looked for one after the other, so no pattern can take long. */
export function fits(pattern: string, value: string): boolean {
  const pieces = pattern.split("*"), first = pieces[0], last = pieces.at(-1)!;
  if (pieces.length === 1) return value === pattern;
  // /admin/* means what is below it, and the page itself.
  if (pieces.length === 2 && pattern.endsWith("/*") && value === pattern.slice(0, -2)) return true;
  if (value.length < first.length + last.length || !value.startsWith(first) || !value.endsWith(last)) return false;
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) { const found = value.indexOf(piece, at); if (found < 0) return false; at = found + piece.length; }
  return at <= value.length - last.length;
}

/** Server-side surface route guardrails: prevents marketing and portal sites from cross-contaminating even on one domain. */
export function whyOutsideRoute(rules: RouteRuleSet | null | undefined, visit: { path: string; hostname: string }): Why | null {
  if (!rules) return null;
  if (rules.includeHosts?.length && !rules.includeHosts.some(entry => fits(entry, visit.hostname))) return "host";
  if (rules.includePaths?.length && !rules.includePaths.some(entry => fits(entry, visit.path))) return "page";
  if (rules.excludePaths?.length && rules.excludePaths.some(entry => fits(entry, visit.path))) return "page";
  return null;
}

/** Ready to compare, for as long as somebody holds the lists that it was made from. */
const ready = new WeakMap<LeftOut, { addresses: BlockList; countries: Set<string> }>();
function readyFor(lists: LeftOut) {
  const known = ready.get(lists);
  if (known) return known;
  const addresses = new BlockList();
  for (const entry of lists.addresses ?? []) { const [address, bits] = entry.split("/"), kind = isIP(address) === 6 ? "ipv6" : "ipv4"; if (bits) addresses.addSubnet(address, Number(bits), kind); else addresses.addAddress(address, kind); }
  const made = { addresses, countries: new Set(lists.countries) };
  ready.set(lists, made);
  return made;
}
/** Why a visit is not counted, or null when it is. The country is asked for only where a list needs it. */
export function whyLeftOut(lists: LeftOut | null | undefined, visit: { path: string; hostname: string; address: string; country: () => string | null }): Why | null {
  if (!lists) return null;
  if (lists.hosts?.some(entry => (entry.startsWith("*.") ? visit.hostname.endsWith(entry.slice(1)) : visit.hostname === entry))) return "host";
  if (lists.paths?.some(entry => fits(entry, visit.path))) return "page";
  if (lists.addresses?.length) { const kind = isIP(visit.address); if (kind && readyFor(lists).addresses.check(visit.address, kind === 6 ? "ipv6" : "ipv4")) return "address"; }
  if (lists.countries?.length) { const country = visit.country(); if (country && readyFor(lists).countries.has(country)) return "country"; }
  return null;
}

// How many were left out. A rush of them must not become a rush of writes, so they are gathered for some seconds.
interface Gathered { hits: Map<string, number>; timer?: NodeJS.Timeout; told?: boolean }
const holder = globalThis as unknown as { __frondsightSkipped?: Gathered };
const EVERY = 5_000, MANY = 10_000;
export function countLeftOut(siteId: string, why: Why, now: Date): void {
  const gathered = (holder.__frondsightSkipped ??= { hits: new Map<string, number>() } as Gathered), key = `${siteId}\n${now.toISOString().slice(0, 10)}\n${why}`;
  if (gathered.hits.has(key) || gathered.hits.size < MANY) gathered.hits.set(key, (gathered.hits.get(key) ?? 0) + 1);
  gathered.timer ??= setTimeout(() => { void leftOutWritten(); }, EVERY).unref();
}
/** True once per pending batch of left-out visits, so routes can flush them with `after()` before serverless freeze. */
export function firstLeftOut(): boolean {
  const gathered = holder.__frondsightSkipped;
  if (!gathered?.hits.size || gathered.told) return false;
  gathered.told = true;
  return true;
}
/** Stores what was gathered. When the database is away it is kept for the next time. */
export async function leftOutWritten(): Promise<void> {
  const gathered = holder.__frondsightSkipped;
  if (!gathered) return;
  clearTimeout(gathered.timer); gathered.timer = undefined; gathered.told = false;
  const rows = [...gathered.hits].map(([key, hits]) => [...key.split("\n"), hits] as [string, string, string, number]);
  gathered.hits.clear();
  if (!rows.length) return;
  try {
    await sql(`insert into frondsight.skipped as s (site_id, day, why, hits) select t.site, t.day, t.why, t.hits from unnest($1::text[], $2::date[], $3::text[], $4::bigint[]) as t (site, day, why, hits) join frondsight.sites o on o.id = t.site order by 1, 2, 3
      on conflict (site_id, day, why) do update set hits = s.hits + excluded.hits`, [rows.map(row => row[0]), rows.map(row => row[1]), rows.map(row => row[2]), rows.map(row => row[3])]);
  } catch (error) {
    console.error("[frondsight] what was left out could not be counted:", (error as Error).message);
    for (const [site, day, why, hits] of rows) { const key = `${site}\n${day}\n${why}`; gathered.hits.set(key, (gathered.hits.get(key) ?? 0) + hits); }
    gathered.timer ??= setTimeout(() => { void leftOutWritten(); }, EVERY * 6).unref();
  }
}
/** How many were left out in the last seven days, by why. */
export const leftOutLately = async (siteId: string): Promise<Partial<Record<Why, number>>> =>
  Object.fromEntries((await sql<{ why: Why; hits: number }>("select why, sum(hits)::float8 as hits from frondsight.skipped where site_id = $1 and day > current_date - 7 group by why", [siteId])).map(row => [row.why, row.hits]));
