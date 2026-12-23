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

/** A time from outside: seconds or milliseconds since 1970, or a text. Without a time zone it is taken for UTC. */
export function instant(value: unknown): Date | null {
  if (typeof value === "string" && /^\d{9,13}$/.test(value)) return instant(Number(value));
  if (typeof value === "string" ? value.length > 60 : typeof value !== "number") return null;
  const bare = typeof value === "string" && /^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?\s*$/.test(value);
  const at = new Date(typeof value === "number" ? (value > 1e11 ? value : value * 1_000) : bare ? `${(value as string).trim().replace(" ", "T")}Z` : value as string);
  return Number.isFinite(at.getTime()) ? at : null;
}
