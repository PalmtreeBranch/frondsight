import { cleanText, looksPersonal } from "../ingest/privacy.ts";
import { READ, TEXT } from "./types.ts";

/**
 * Words from outside, on their way to one plain line under a chart. They come from strangers, so each is cut before it is
 * searched, and no search can take longer than the text is long.
 */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”" };
const letter = (code: number) => (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "");
export const decode = (text: string) => text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, (all, hex, dec, name) => (hex ? letter(parseInt(hex, 16)) : dec ? letter(Number(dec)) : NAMED[name.toLowerCase()] ?? all));
/** What a page with these tags would show as text. Some write only where a paragraph begins, and others only where it ends. */
export const plain = (html: string) => decode(html.replace(/<\/?(?:br|p|div|li|h\d|hr)\b[^<>]*>/gi, " ").replace(/<[^<>]*>/g, ""));
/** One line without marks that nobody sees. Counted as the database and the form count, so an emoji is two. */
export const line = (text: unknown, most: number = TEXT.other): string => (typeof text === "string" ? cleanText(cleanText(text, READ).replace(/\s+/g, " ").trim(), most).trim() : "");

const MERGE = /^Merge (?:pull request #\d+ from |(?:remote-tracking )?branch(?:es)? ')/;
/** What tools and people sign a commit with. Most of it names somebody. */
const TRAILER = /^(?:[a-z][a-z-]{1,30}-by:|see merge request\b|change-id:|(?:pull request|pr|issue|refs?|link|close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s*(?:[#!]\d|https?:\/\/))/i;
export const isMerge = (message: string) => MERGE.test(message);
/** The first line of a commit. Of a merge it is the next one, because the first only names a branch and often a person. A merge without words of its own gives nothing. */
export function subject(message: unknown): string {
  if (typeof message !== "string") return "";
  const [first = "", ...rest] = message.slice(0, READ).split("\n").map(one => one.trim()).filter(Boolean);
  return line(isMerge(first) ? rest.find(one => !TRAILER.test(one)) ?? "" : first);
}
/** The word before the colon, as in "fix(login): stop the loop". */
export const typeOf = (text: string) => /^([a-z]{2,20})(?:\([^()]{0,60}\))?!?:/i.exec(text)?.[1].toLowerCase() ?? null;

const MAIL = /[^\s@/?&=<>()[\]"',;:]{1,64}(?:@|%40)[^\s@/?&=<>()[\]"',;:]{1,255}\.[a-z]{2,}/gi, NUMBER = /(?<![\w-])(?:\+\d|0{1,2}[1-9])[\d\s()-]{5,30}\d(?![\w-])/g;
/**
 * A text that somebody else wrote, without mail addresses and telephone numbers. The rest of it is still worth reading. When
 * it looks personal even then, nothing of it is kept.
 */
export function guarded(text: string, guard: boolean): string {
  if (!guard || !looksPersonal(text)) return text;
  const left = text.replace(MAIL, "…").replace(NUMBER, "…");
  return looksPersonal(left) ? "" : left;
}

/** Whether a word to look for is the name of a site, such as example.com. Those are looked for in links as well. */
export const isDomain = (word: string) => word.length <= 253 && /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]{2,59})$/i.test(word);
/**
 * Whether a word stands in a text by itself. Compared as text, never as a pattern. For a domain that is stricter:
 * "my-example.com" and "example.com.org" belong to somebody else.
 */
export function holdsWord(text: string, word: string): boolean {
  const low = text.toLowerCase(), want = word.toLowerCase(), domain = isDomain(want);
  if (!want) return false;
  const joins = (sign: string | undefined) => sign !== undefined && (/[\p{L}\p{N}]/u.test(sign) || domain && sign === "-");
  for (let at = low.indexOf(want); at >= 0; at = low.indexOf(want, at + 1)) {
    const after = low[at + want.length];
    if (!joins(low[at - 1]) && !joins(after) && !(domain && after === "." && joins(low[at + want.length + 1]))) return true;
  }
  return false;
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
/** A year, and the month by its name or behind the year. Nobody can tell what 05/06 is, and `Date` makes a day of "Version 2". */
const DATE = new RegExp(`^\\d{4}([-/])\\d{2}\\1\\d{2}(?!\\d)|\\b\\d{1,2}[ -]${MONTH}[.,]?[ -]\\d{2}(?:\\d{2})?\\b|\\b${MONTH}\\.? \\d{1,2}\\b.* \\d{4}\\b`, "i");
const ZONE = /\d\s*(?:[ap]m\s*)?(?:Z|UTC?|GMT|[ECMP][SD]T)\b|:\d{2}(?:\.\d+)?\s*[+-]\d{2}(?::?\d{2})?\b/i;
/**
 * A time from outside: seconds or milliseconds since 1970, or a text. One that names no time zone is of the zone that is given,
 * and never of the one that this server happens to stand in.
 */
export function instant(value: unknown, zone = "UTC"): Date | null {
  if (typeof value === "string" && /^\d{9,13}$/.test(value)) return instant(Number(value));
  const sure = (at: number) => (Number.isFinite(new Date(at).getTime()) ? new Date(at) : null);
  if (typeof value === "number") return sure(value > 1e11 ? value : value * 1_000);
  if (typeof value !== "string" || value.length > 100) return null;
  // IFTTT writes "December 24, 2026 at 09:30AM".
  const text = value.trim().replace(/ at (?=\d)/i, " ").replace(/(\d)([ap]m)\b/i, "$1 $2");
  if (!DATE.test(text)) return null;
  if (ZONE.test(text)) return sure(Date.parse(text));
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/.exec(text), clock = Date.parse(iso ? `${iso[1]}T${iso[2] ?? "00:00"}Z` : `${text} UTC`);
  if (zone === "UTC" || !sure(clock)) return sure(clock);
  const ahead = (at: number) => Date.parse(`${new Date(at).toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T")}Z`) - Math.floor(at / 1_000) * 1_000;
  return sure(clock - ahead(clock - ahead(clock)));
}
