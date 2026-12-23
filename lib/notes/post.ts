import { kept } from "../core/kept.ts";
import { callOut, OutsideProblem } from "../core/outside.ts";
import type { Site } from "../core/sites.ts";
import { linkOf, type SERVICES } from "./links.ts";
import { lookAtBluesky } from "./sources/bluesky.ts";
import { lookAtHackerNews } from "./sources/hackernews.ts";
import { type Look, text } from "./sources/shape.ts";
import { forgetPost } from "./store.ts";
import { line } from "./texts.ts";
import type { Note } from "./types.ts";

/**
 * What a post says, asked for when somebody opens the box of a note. It is shown and not kept: whoever wrote it can change or
 * delete it, and then it is gone here as well. Our server asks, so nobody over there learns who is looking.
 *
 * One function for each service that answers without a key and allows it. Of all others there is only the link.
 */
type Asked = (link: string, signal?: AbortSignal) => Promise<Look>;
const failed = (name: string, status: number) => new Error(`${name} did not answer as it should (${status}).`);

/** Whether a post on X is still there. Its words are theirs to show, on their page. */
const lookAtX: Asked = async (link, signal) => {
  const answer = await callOut(`https://publish.x.com/oembed?${new URLSearchParams({ url: link, omit_script: "1", dnt: "1", hide_thread: "1" })}`, { ours: true, hosts: ["publish.x.com"], most: 200_000, timeout: 5_000, signal });
  if (answer.status === 404) return { state: "gone" };
  if (answer.status === 401 || answer.status === 403) return { state: "closed" };
  if (!answer.ok) throw failed("X", answer.status);
  if (!text(answer.json(), "url")) throw new OutsideProblem("strange");
  return { state: "there", link, at: null, title: "", words: "" };
};
/** The title of a video. */
const lookAtYouTube: Asked = async (link, signal) => {
  const answer = await callOut(`https://www.youtube.com/oembed?${new URLSearchParams({ url: link, format: "json" })}`, { ours: true, hosts: ["www.youtube.com"], most: 200_000, timeout: 5_000, signal });
  if (answer.status === 404) return { state: "gone" };
  if (answer.status === 401 || answer.status === 403) return { state: "closed" };
  if (!answer.ok) throw failed("YouTube", answer.status);
  const title = line(text(answer.json(), "title"), 200);
  if (!title) throw new OutsideProblem("strange");
  return { state: "there", link, at: null, title, words: "" };
};
const LOOK: Partial<Record<keyof typeof SERVICES, Asked>> = {
  hackernews: (link, signal) => lookAtHackerNews(link.slice(link.indexOf("=") + 1), signal),
  bluesky: (link, signal) => { const [, , , , who, , id] = link.split("/"); return lookAtBluesky(who, id, signal); },
  x: lookAtX, youtube: lookAtYouTube,
};
/** Which services can be asked about a post, and how the links to their posts begin. */
export const ASKED: Partial<Record<keyof typeof SERVICES, string>> = { hackernews: "https://news.ycombinator.com/item?id=", bluesky: "https://bsky.app/profile/did:", x: "https://x.com/i/status/", youtube: "https://www.youtube.com/watch?v=" };
/** A post of each service that everybody knows and that has been there for years. */
const SURE: Partial<Record<keyof typeof SERVICES, string>> = { hackernews: "https://news.ycombinator.com/item?id=8863", bluesky: "https://bsky.app/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3jx77xtydbu2e", x: "https://x.com/i/status/463440424141459456", youtube: "https://www.youtube.com/watch?v=jNQXAC9IVRw" };
const holder = globalThis as unknown as { __frondsightSure?: Map<string, { until: number; there: Promise<boolean> }> };
/** Whether a service still tells posts that are there from others. When it changes its answers, every post would look gone, and notes of years would go with them. */
function isSound(service: keyof typeof SERVICES, signal?: AbortSignal): Promise<boolean> {
  const known = (holder.__frondsightSure ??= new Map()), last = known.get(service);
  if (last && last.until > Date.now()) return last.there;
  const there = LOOK[service]!(SURE[service]!, signal).then(look => look.state === "there");
  known.set(service, { until: Date.now() + 3_600_000, there });
  there.catch(() => known.delete(service));
  return there;
}
/** Asks for one post, or gives null when nobody can be asked. Throws when no answer came that can be believed, because that says nothing about the post. */
export async function lookAt(link: string, signal?: AbortSignal): Promise<Look | null> {
  const linked = linkOf(link), service = linked?.service.id as keyof typeof SERVICES, look = linked?.post && !linked.named ? LOOK[service] : undefined;
  if (!look) return null;
  const found = await look(linked!.link, signal);
  if (found.state === "gone" && !await isSound(service, signal)) throw new Error(`${linked!.service.label} says of every post that it is gone.`);
  return found;
}

export interface Shown {
  /** `there` with its words, `link` when there is nothing but the link, `silent` when no answer came, `gone` when the note went with it. */ state: "there" | "link" | "silent" | "gone";
  title: string; text: string; /** When it was written, if that is not known from the note. */ at: string | null;
}
const nothing = (state: Shown["state"]): Shown => ({ state, title: "", text: "", at: null });
/**
 * What stands behind the link of a note, for whoever has opened its box. A post that is gone takes its note along. The answer is
 * plain text of a stranger, so a page puts it in quotation marks and never makes a link of it. It is for members and keys: whoever
 * has only a link to a page of FrondSight never sees such a note, and nobody is asked on their behalf.
 */
export async function postBehind(site: Site, note: Pick<Note, "link">): Promise<Shown> {
  if (!note.link || !linkOf(note.link)?.post) return nothing("link");
  let look: Look | null;
  // A minute, so opening and closing the box does not ask each time.
  try { look = await kept(site.id, `post ${note.link}`, 60, () => lookAt(note.link!)); } catch { return nothing("silent"); }
  if (!look || look.state === "closed") return nothing("link");
  if (look.state === "there") return look.title || look.words ? { state: "there", title: line(look.title, 300), text: line(look.words, 5_000), at: look.at && new Date(look.at).toISOString() } : nothing("link");
  await forgetPost(note.link);
  return nothing("gone");
}
