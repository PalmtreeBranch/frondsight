import { callOut, INSIDE, OutsideProblem } from "../../core/outside.ts";
import { linkOf } from "../links.ts";
import { decode, instant, isMerge, line, plain } from "../texts.ts";
import type { Found } from "../types.ts";
import { dig, list, text } from "./shape.ts";

/**
 * Feeds: RSS, Atom and JSON. Of each entry its title, its link and its time are read and nothing else, because the rest can be
 * megabytes and names people. They come from strangers, so they are searched word by word: a pattern over the whole text can
 * stand still for seconds, and with it the server. Nothing in them can name another file, because nobody here looks for that.
 */
const ENTRIES = 20, SEEN = 500, SIZE = 2_000_000, TIME = 10_000;

/** The next element with this name that is closed again. What it holds begins after the first ">". */
function element(xml: string, name: string, from = 0): { attributes: string; inside: string; end: number } | null {
  for (let start = xml.indexOf(`<${name}`, from); start >= 0; start = xml.indexOf(`<${name}`, start + 1)) {
    if (!/[\s>]/.test(xml[start + name.length + 1] ?? "")) continue;
    const open = xml.indexOf(">", start), end = open < 0 ? -1 : xml.indexOf(`</${name}>`, open);
    return end < 0 ? null : { attributes: xml.slice(start, open), inside: xml.slice(open + 1, end), end };
  }
  return null;
}
/** What is written in an element. A title is meant to be plain text, and many programs put HTML into it all the same. */
function said(entry: string, name: string): string {
  const found = element(entry, name), inside = found?.inside.slice(0, 20_000).trim();
  if (!found || !inside) return "";
  const packed = inside.startsWith("<![CDATA["), words = packed ? inside.slice(9, inside.indexOf("]]>", 9) < 0 ? undefined : inside.indexOf("]]>", 9)) : decode(inside);
  return packed || name === "description" || name === "content" || /type=["']x?html/i.test(found.attributes) || /<\/?[a-z]/i.test(words) ? plain(words) : decode(words);
}
const attribute = (tag: string, name: string) => decode(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)?.slice(1).find(Boolean) ?? "");
/** The page of an entry in Atom, which can have links to its pictures, its comments and itself. */
function pageOf(entry: string): string {
  const tags: string[] = [];
  // Whether it is a link at all is asked first, so the search for its end begins twenty times at most.
  for (let at = entry.indexOf("<link"); at >= 0 && tags.length < 20; at = entry.indexOf("<link", at + 1)) if (/\s/.test(entry[at + 5] ?? "")) { const end = entry.indexOf(">", at); if (end < 0) break; tags.push(entry.slice(at, Math.min(end, at + 4_000))); }
  return attribute(tags.find(tag => attribute(tag, "rel") === "alternate") ?? tags.find(tag => !attribute(tag, "rel")) ?? "", "href");
}

export interface Entry { at: Date; title: string; link: string | null }
interface Raw { when: string; title: string; about: string; link: string }
function entryOf({ when, title, about, link }: Raw, base: string, own: boolean): Entry[] {
  // Some write the address of a page as it stands in their own pages, without the host.
  const at = instant(when.trim()), page = link.trim() ? linkOf(URL.parse(link.trim(), base)?.href) : null;
  // Commits have feeds too. A merge only names a branch, and often a person.
  if (!at || isMerge(title)) return [];
  // Without a title there are only the words themselves. Those of others are not kept.
  const words = line(title, 200) || (own && !page?.post ? line(about, 200) : "");
  return words || page ? [{ at, title: words, link: page?.link ?? null }] : [];
}
/** An id is an address only when it looks like one. */
const address = (text: string) => (/^\s*https?:\/\//i.test(text) ? text : "");

/** The newest entries of a feed, whatever the order in which they stand there. `own` is for a feed of one's own, whose entries may have no title. Null when this is no feed at all. */
export function readFeed(body: string, base: string, own = false): { title: string; entries: Entry[] } | null {
  const newest = (raws: Raw[]) => raws.flatMap(raw => entryOf(raw, base, own)).sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, ENTRIES);
  if (body.slice(0, 1_000).trimStart().startsWith("{")) {
    let feed: unknown;
    try { feed = JSON.parse(body); } catch { return null; }
    const entries = newest(list(feed, "items").slice(0, SEEN).map(item => ({
      when: text(item, "date_published") || text(item, "date_modified"), title: text(item, "title"), about: text(item, "summary") || text(item, "content_text") || plain(text(item, "content_html").slice(0, 20_000)),
      link: text(item, "url") || text(item, "external_url") || address(text(item, "id")),
    })));
    return entries.length || Array.isArray(dig(feed, "items")) && text(feed, "version").includes("jsonfeed") ? { title: line(text(feed, "title"), 100), entries } : null;
  }
  if (!/<(?:rss|feed|rdf:RDF)[\s>]/i.test(body.slice(0, 5_000))) return null;
  const tag = element(body, "entry") ? "entry" : "item", raws: Raw[] = [], first = body.search(/<(?:entry|item)[\s>]/);
  for (let one = element(body, tag); one && raws.length < SEEN; one = element(body, tag, one.end)) {
    const { inside, attributes } = one, read = (...names: string[]) => { for (const name of names) { const found = said(inside, name); if (found) return found; } return ""; };
    raws.push({ when: read("published", "updated", "pubDate", "dc:date"), title: read("title"), about: read("description", "summary", "content"), link: tag === "entry" ? pageOf(inside) : read("link") || address(read("guid")) || attribute(attributes, "rdf:about") });
  }
  return { title: line(said(first < 0 ? body.slice(0, 20_000) : body.slice(0, first), "title"), 100), entries: newest(raws) };
}

/** What a server says about the version it gave, to ask next time whether there is another one. */
export interface Version { etag?: string; modified?: string }
export type Fetched = { feed: { title: string; entries: Entry[] }; version: Version; address: string } | "same";
/** What stands at an address in place of a feed. A page often says in its head where its feed is. */
export class NoFeed extends Error {
  readonly page: { html: string; address: string };
  constructor(page: { html: string; address: string }) { super("There is no feed at this address. It has to be RSS, Atom or JSON Feed."); this.page = page; }
}

/** Reads a feed that somebody named. Every step that it leads on to is looked at like the first one. What went wrong is thrown as a sentence. `outside` is for one that may not lead into the own network of an install. */
export async function fetchFeed(address: string, { own = false, outside, version = {}, signal }: { own?: boolean; outside?: true; version?: Version; signal?: AbortSignal } = {}): Promise<Fetched> {
  const answer = await callOut(address, {
    most: SIZE, timeout: TIME, follow: 3, signal, guard: outside,
    headers: { accept: "application/atom+xml, application/rss+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, */*;q=0.1", ...(version.etag ? { "if-none-match": version.etag } : {}), ...(version.modified ? { "if-modified-since": version.modified } : {}) },
  }).catch(error => { const why = error instanceof OutsideProblem && error.why; throw why === "large" ? new Error("This feed is larger than 2 MB. Many have a smaller one for their newest entries.") : why === "private" && outside ? new Error(INSIDE) : error; });
  if (answer.status === 304) return "same";
  if ([404, 410].includes(answer.status)) throw new Error("There is nothing at this address any more.");
  if ([401, 403].includes(answer.status)) throw new Error(`This address does not let everybody read it (${answer.status}).`);
  if (answer.status === 429) throw new Error("This server asks to be left alone for a while (429).");
  if (!answer.ok) throw new Error(`The server of this feed has a problem of its own right now (${answer.status}).`);
  const body = answer.text().replace(/^\ufeff/, ""), feed = readFeed(body, answer.address, own);
  if (!feed) throw new NoFeed({ html: body, address: answer.address });
  const head = (name: string) => answer.headers.get(name)?.slice(0, 200) || undefined;
  return { feed, address: answer.address, version: { etag: head("etag"), modified: head("last-modified") } };
}
export const foundIn = (entries: Entry[], kind: "release" | "mention"): Found[] => entries.map(({ at, title, link }) => ({ kind, at, text: title, link }));
