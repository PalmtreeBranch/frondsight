import { Busy } from "../../core/gate.ts";
import { callOut, OutsideProblem } from "../../core/outside.ts";
import { Limiter } from "../../ingest/ratelimit.ts";
import { isOnHost } from "../links.ts";
import { decode, holdsWord, instant, isDomain, plain } from "../texts.ts";
import { dig, list, Refused, text, type Hit, type Look } from "./shape.ts";

/**
 * Hacker News, through the search of Algolia, which needs no key and allows 10,000 calls an hour from one address. Names of
 * people are not asked for. The pages themselves are never read: their terms forbid that.
 */
const SEARCH = "https://hn.algolia.com/api/v1/search_by_date", ITEM = "https://hacker-news.firebaseio.com/v0/item/";
const holder = globalThis as unknown as { __frondsightHackerNews?: Limiter };
/** 8,000 an hour for the whole install, whoever wants to know, so there is always something left below what is allowed. */
const few = () => (holder.__frondsightHackerNews ??= new Limiter(125, 500, 1)).allow("all");
export const itemLink = (id: string) => `https://news.ycombinator.com/item?id=${id}`;

/** The newest hundred stories and comments with this word, or with a link to this domain. The search looks for words and not for hosts, so every hit is looked at again here. */
export async function searchHackerNews(word: string, { since, signal }: { since?: Date; signal?: AbortSignal } = {}): Promise<Hit[]> {
  const domain = isDomain(word), params = new URLSearchParams({
    query: `"${word}"`, tags: "(story,comment)", restrictSearchableAttributes: `url,story_text,comment_text${domain ? "" : ",title"}`, typoTolerance: "false", hitsPerPage: "100",
    ...(since ? { numericFilters: `created_at_i>${Math.floor(since.getTime() / 1000)}` } : {}), attributesToRetrieve: "title,url,story_text,comment_text,created_at", attributesToHighlight: "none",
  });
  if (!few()) throw new Busy("Hacker News is asked as often as it allows right now. Try again in a minute.");
  const answer = await callOut(`${SEARCH}?${params}`, { ours: true, hosts: ["hn.algolia.com"], most: 3_000_000, timeout: 10_000, signal });
  if ([401, 403, 404, 410, 429].includes(answer.status)) throw new Refused(`The search of Hacker News no longer answers us (${answer.status}).`);
  if (answer.status === 400) throw new Error("Hacker News cannot search for this.");
  if (!answer.ok) throw new Error(`The search of Hacker News has a problem of its own right now (${answer.status}).`);
  const body = answer.json();
  if (!Array.isArray(dig(body, "hits"))) throw new OutsideProblem("strange");
  return list(body, "hits").slice(0, 100).flatMap(hit => {
    const id = text(hit, "objectID"), title = text(hit, "title"), url = text(hit, "url"), html = text(hit, "comment_text") || text(hit, "story_text"), wrote = plain(html).trim();
    // A long address is cut off where people read it, and whole only behind that.
    const words = `${wrote} ${[...html.matchAll(/\shref="([^"]{1,1000})/g)].map(([, link]) => decode(link)).join(" ")}`;
    if (!/^\d{1,12}$/.test(id) || !(domain ? isOnHost(url, word) || holdsWord(words, word) : holdsWord(title, word) || holdsWord(words, word) || holdsWord(url, word))) return [];
    return [{ at: instant(dig(hit, "created_at")), link: itemLink(id), title, says: title || wrote, words: `${title} ${url} ${words}` }];
  });
}

/** One story or comment, asked for by its number. One that is gone is said to be, or nothing comes back for it at all. */
export async function lookAtHackerNews(id: string, signal?: AbortSignal): Promise<Look> {
  const answer = await callOut(`${ITEM}${id}.json`, { ours: true, hosts: ["hacker-news.firebaseio.com"], most: 1_000_000, timeout: 5_000, signal });
  if (!answer.ok) throw new Error(`Hacker News has a problem of its own right now (${answer.status}).`);
  const item = answer.json();
  if (item === null || dig(item, "deleted") === true || dig(item, "dead") === true) return { state: "gone" };
  if (text(item, "id") !== id) throw new OutsideProblem("strange");
  return { state: "there", link: itemLink(id), at: instant(dig(item, "time")), title: text(item, "title"), words: plain(text(item, "text")) };
}
