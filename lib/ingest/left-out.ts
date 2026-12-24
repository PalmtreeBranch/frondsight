import { BlockList, isIP } from "node:net";
import { domainToASCII } from "node:url";
import { tx } from "../core/db.ts";
import { forgetSite } from "../core/sites.ts";
import { countryCode } from "../places/names.ts";
import { COUNTRIES } from "../search/countries.ts";
import { scrubPath } from "./privacy.ts";
import { skip, skippedOf, skippedWritten } from "./skipped.ts";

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
const pathOf = (text: string) => { const url = /^https?:\/\//i.test(text) ? URL.parse(text) : null; return url ? url.pathname + url.hash : text; };
/** A page as the reports show it, however somebody copied its address: without a slash at the end, a question mark and signs written in code. A page behind a hash is called as the script calls it. */
export function asShown(text: string): string {
  const route = /^([^?#]*)[^#]*#!?\/([^?#]+)/.exec(text), path = route ? `${route[1].replace(/\/$/, "")}/${route[2]}` : text.split(/[?#]/)[0];
  return path.includes("*") ? `/${path.split("/").filter(Boolean).map(part => (part.includes("*") ? part.split("*").map(piece => { try { return decodeURIComponent(piece); } catch { return piece; } }).join("*") : scrubPath(`/${part}`).slice(1))).join("/")}` : scrubPath(path);
}
/** What stands between the lines of a form, or would be read as something else, is written in code. */
const inForm = (path: string) => path.replace(/[\s,;?#%]/g, encodeURIComponent);
const EVERYBODY = "That would leave everybody out.";

/** One entry as it is kept, or a sentence about what is wrong with it. */
const READ: Record<LeftKind, (text: string) => string> = {
  paths(text) {
    const path = pathOf(text);
    if (!path.startsWith("/") || /\s/.test(path)) throw new Error(`"${text}" is not a page. Write it as it stands behind your domain, such as /pricing or /admin/*.`);
    if (path.split("*").length > STARS + 1) throw new Error(`"${text}" has more than ${STARS} stars.`);
    const shown = asShown(path), masks = (of: string) => of.match(/:id|:redacted/g)?.length ?? 0;
    if (/^\/\**$/.test(shown) && shown !== "/") throw new Error(`"${text}": ${EVERYBODY}`);
    // An id is not kept, so this page alone cannot be told from the others like it.
    if (masks(shown) > masks(path)) throw new Error(`The reports show "${text}" as ${shown}, together with all pages like it. Write ${shown} to leave out all of them.`);
    return shown;
  },
  addresses(text) {
    const [address, bits, more] = text.split("/"), kind = isIP(address), size = bits === undefined ? null : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
    if (!kind || more !== undefined || (size !== null && !(size >= 1 && size <= (kind === 4 ? 32 : 128)))) throw new Error(`"${text}" is not an address. Write 203.0.113.7 or 203.0.113.0/24.`);
    if (size !== null && size < (kind === 4 ? 8 : 16)) throw new Error(`"${text}" is far too large a range. ${size === 1 ? EVERYBODY : "A range begins at /8, or at /16 with IPv6."}`);
    return text.toLowerCase();
  },
  countries(text) {
    const code = text.toUpperCase(), found = CODES.has(code) ? code : byName.get(plain(text)) ?? countryCode(text);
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
/** Puts entries on one list and takes others off, and gives back what stands on it then. */
export async function changeLeftOut(siteId: string, kind: LeftKind, add: string[], remove: string[], dry = false): Promise<string[]> {
  return tx(async db => {
    const now = (await db.query("select left_out from frondsight.sites where id = $1 for no key update", [siteId])).rows[0].left_out as LeftOut, on = now[kind] ?? [], only = (entries: string[]) => readLeftOut({ paths: "", addresses: "", countries: "", hosts: "", [kind]: entries.join("\n") })[kind] ?? [];
    const gone = remove.length ? only(remove) : [], missing = gone.find(entry => !on.includes(entry));
    if (missing) throw new Error(`"${missing}" is not on the list.`);
    const next = { ...now, [kind]: [...new Set([...on.filter(entry => !gone.includes(entry)), ...(add.length ? only(add) : [])])] };
    if (!next[kind]!.length) delete next[kind];
    if (Object.values(next).flat().length > MOST) throw new Error(`${MOST} entries are the most. Take one away first.`);
    if (!dry) { await db.query("update frondsight.sites set left_out = $2 where id = $1", [siteId, next]); forgetSite(siteId); }
    return next[kind] ?? [];
  });
}
/** The lists as they stand in a form. Countries are written with their names. */
export const writeLeftOut = (lists: LeftOut): Record<LeftKind, string> => ({ paths: (lists.paths ?? []).map(inForm).join("\n"), addresses: (lists.addresses ?? []).join("\n"), countries: (lists.countries ?? []).map(code => NAMES.of(code) ?? code).join("\n"), hosts: (lists.hosts ?? []).join("\n") });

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

/** Ready to compare, for as long as somebody holds the lists that it was made from. */
const ready = new WeakMap<LeftOut, { paths: string[]; addresses: BlockList; countries: Set<string> }>();
function readyFor(lists: LeftOut) {
  const known = ready.get(lists);
  if (known) return known;
  const addresses = new BlockList();
  for (const entry of lists.addresses ?? []) { const [address, bits] = entry.split("/"), kind = isIP(address) === 6 ? "ipv6" : "ipv4"; if (bits) addresses.addSubnet(address, Number(bits), kind); else addresses.addAddress(address, kind); }
  const made = { /* Lists from before were kept as they were typed. */ paths: (lists.paths ?? []).map(asShown), addresses, countries: new Set(lists.countries) };
  ready.set(lists, made);
  return made;
}
/** Why a visit is not counted, or null when it is. The country is asked for only where a list needs it. */
export function whyLeftOut(lists: LeftOut | null | undefined, visit: { path: string; hostname: string; address: string; country: () => string | null }): Why | null {
  if (!lists) return null;
  if (lists.hosts?.some(entry => (entry.startsWith("*.") ? visit.hostname.endsWith(entry.slice(1)) : visit.hostname === entry))) return "host";
  if (lists.paths?.length && readyFor(lists).paths.some(entry => fits(entry, visit.path))) return "page";
  if (lists.addresses?.length) { const kind = isIP(visit.address); if (kind && readyFor(lists).addresses.check(visit.address, kind === 6 ? "ipv6" : "ipv4")) return "address"; }
  if (lists.countries?.length) { const country = visit.country(); if (country && readyFor(lists).countries.has(country)) return "country"; }
  return null;
}

/** How many were left out. They are gathered and written together with everything else that is not stored. */
export const countLeftOut = (siteId: string, why: Why, now: Date): void => skip(siteId, why, now);
export const leftOutWritten = skippedWritten;
/** How many were left out in the last seven days, by why. */
export const leftOutLately = async (siteId: string): Promise<Partial<Record<Why, number>>> => Object.fromEntries((await skippedOf(siteId)).map(row => [row.why, row.hits]));
