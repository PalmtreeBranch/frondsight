import { Gate } from "../../core/gate.ts";
import { callOut, OutsideProblem, type Answer } from "../../core/outside.ts";
import { isOnHost } from "../links.ts";
import { holdsWord, instant, isDomain, plain } from "../texts.ts";
import { dig, list, Refused, text, type Hit, type Look } from "./shape.ts";

/**
 * Bluesky lets anybody search what everybody can read, without a key. It asks for no more than a handful of calls at a time,
 * so there are two for the whole install, whoever wants to know. A second page answers with 403, so nobody asks for one.
 */
const SEARCH = "https://api.bsky.app/xrpc/app.bsky.feed.searchPosts", ONE = "https://embed.bsky.app/oembed";
const holder = globalThis as unknown as { __frondsightBluesky?: Gate };
const ask = (address: string, timeout: number, signal?: AbortSignal): Promise<Answer> => (holder.__frondsightBluesky ??= new Gate({ each: 2, all: 2, line: 50, patience: 10_000 }))
  .run("bluesky", () => callOut(address, { ours: true, hosts: ["api.bsky.app", "embed.bsky.app"], most: 3_000_000, timeout, signal }));

/** Somebody who wants to be read only by those who are signed in. Bluesky asks everybody to respect that, and its search does not do it. */
const isClosed = (post: unknown) => list(post, "author", "labels").some(label => text(label, "val") === "!no-unauthenticated");
const linksIn = (record: unknown) => [dig(record, "embed", "external", "uri"), dig(record, "embed", "media", "external", "uri"), ...list(record, "facets").flatMap(facet => list(facet, "features").map(feature => dig(feature, "uri")))];

function hitOf(post: unknown): (Hit & { links: unknown[] }) | null {
  const [, id] = /^at:\/\/did:[^/]+\/app\.bsky\.feed\.post\/([\w.~:-]{1,100})$/.exec(text(post, "uri")) ?? [], did = text(post, "author", "did");
  if (!id || !/^did:[\w:.-]{3,200}$/.test(did) || isClosed(post)) return null;
  const record = dig(post, "record"), says = text(record, "text"), wrote = instant(dig(record, "createdAt")), seen = instant(dig(post, "indexedAt"));
  // An app can write any time it likes. Nobody can have read a post before it was there, so the earlier of the two is true.
  return { at: wrote && seen ? new Date(Math.min(wrote.getTime(), seen.getTime())) : seen ?? wrote, link: `https://bsky.app/profile/${did}/post/${id}`, title: "", says, words: says, links: linksIn(record) };
}
/** The newest posts, at most a hundred. `more` says that even the oldest of them came after `since`, so there can be others that did. */
async function search(params: Record<string, string>, limit: number, since?: Date, signal?: AbortSignal) {
  const answer = await ask(`${SEARCH}?${new URLSearchParams({ ...params, sort: "latest", limit: String(limit) })}`, 10_000, signal);
  if ([401, 403, 404, 410].includes(answer.status)) throw new Refused(`Bluesky no longer answers searches without an account (${answer.status}).`);
  if (answer.status === 429) throw new Refused("Bluesky asks to be left alone for a while (429).");
  // This is about the one word, and nobody else has to go without because of it.
  if (answer.status === 400) throw new Error("Bluesky cannot search for this.");
  if (!answer.ok) throw new Error(`Bluesky has a problem of its own right now (${answer.status}).`);
  const body = answer.json(), posts = list(body, "posts");
  if (!Array.isArray(dig(body, "posts"))) throw new OutsideProblem("strange");
  return { hits: posts.slice(0, limit).flatMap(post => hitOf(post) ?? []), more: posts.length >= limit && !posts.some(post => (instant(dig(post, "indexedAt")) ?? 0) < (since ?? 0)) };
}

/**
 * The newest posts with this word, or with a link to this domain. Bluesky finds more than it was asked for, so every post is
 * looked at again here. Most of the time nothing is new since the last look, and ten posts weigh a sixth of a hundred.
 */
export async function searchBluesky(word: string, { since, signal }: { since?: Date; signal?: AbortSignal } = {}): Promise<Hit[]> {
  const domain = isDomain(word), found = new Map<string, Hit>();
  const ways: Record<string, string>[] = domain ? [{ q: "*", domain: word }, { q: `"${word}"` }] : [{ q: `"${word}"`, ...(since ? { since: since.toISOString() } : {}) }];
  for (const way of ways) {
    const few = since && await search(way, 10, since, signal), { hits } = few && !few.more ? few : await search(way, 100, since, signal);
    for (const { links, ...hit } of hits) if (!(since && hit.at && hit.at < since) && (domain && links.some(link => isOnHost(link, word)) || holdsWord(hit.words, word))) found.set(hit.link, hit);
  }
  return [...found.values()];
}

/** One post under the number or the name of whoever wrote it. The number is what stays, so the link that comes back holds that. */
export async function lookAtBluesky(who: string, id: string, signal?: AbortSignal): Promise<Look> {
  const answer = await ask(`${ONE}?${new URLSearchParams({ url: `https://bsky.app/profile/${who}/post/${id}` })}`, 4_000, signal);
  if (answer.status === 404) return { state: "gone" };
  if (answer.status === 401 || answer.status === 403) return { state: "closed" };
  if (answer.status === 429) throw new Refused("Bluesky asks to be left alone for a while (429).");
  if (!answer.ok) throw new Error(`Bluesky has a problem of its own right now (${answer.status}).`);
  const html = text(answer.json(), "html").slice(0, 100_000), [, did, number] = /data-bluesky-uri="at:\/\/(did:[\w:.-]{3,200})\/app\.bsky\.feed\.post\/([\w.~:-]{1,100})"/.exec(html) ?? [];
  if (!did) throw new OutsideProblem("strange");
  const from = html.indexOf("<p"), to = html.indexOf("</p>", from), end = html.lastIndexOf("</a></blockquote>");
  return { state: "there", link: `https://bsky.app/profile/${did}/post/${number}`, at: end < 0 ? null : instant(html.slice(html.lastIndexOf(">", end - 1) + 1, end)), title: "", words: from < 0 || to < 0 ? "" : plain(html.slice(from, to)).trim() };
}
/** The address of a post with the number of whoever wrote it, in place of their name. Null when not everybody can read it. Throws when Bluesky does not answer. */
export async function withNumber({ handle, id }: { handle: string; id: string }): Promise<string | null> { const look = await lookAtBluesky(handle, id); return look.state === "there" ? look.link : null; }
