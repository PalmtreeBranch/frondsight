import { looksPersonal } from "../ingest/privacy.ts";
import { KINDS, type NoteKind } from "./types.ts";

/**
 * Links to what somebody wrote elsewhere. The same post has many addresses, and most of them name the person who wrote it. So
 * a link is kept in one form that says which post it is and nothing else, wherever the service has such a form. That form
 * tells doubles as well. Used on the page and on the server.
 */
export interface Service {
  /** Its name in SERVICES, or its host. */ id: string; label: string;
  /** Where its visitors come from, as the browser says it. */ hosts: readonly string[]; /** The same as campaign sources that people write. */ sources: readonly string[];
  /** For the tags of a link that is posted there. */ medium: string;
}
const service = (id: string, label: string, hosts: string, sources: string, medium = "social"): Service => ({ id, label, hosts: hosts.split(" "), sources: sources.split(" "), medium });
export const SERVICES = {
  x: service("x", "X", "x.com twitter.com t.co com.twitter.android", "x twitter"),
  linkedin: service("linkedin", "LinkedIn", "linkedin.com lnkd.in com.linkedin.android", "linkedin li"),
  reddit: service("reddit", "Reddit", "reddit.com redd.it com.reddit.frontpage", "reddit"),
  hackernews: service("hackernews", "Hacker News", "news.ycombinator.com", "hackernews hacker-news hn"),
  bluesky: service("bluesky", "Bluesky", "bsky.app", "bluesky bsky"),
  mastodon: service("mastodon", "Mastodon", "mastodon.social", "mastodon"),
  youtube: service("youtube", "YouTube", "youtube.com youtu.be", "youtube yt"),
  producthunt: service("producthunt", "Product Hunt", "producthunt.com", "producthunt product-hunt ph", "referral"),
  threads: service("threads", "Threads", "threads.net threads.com", "threads"),
  facebook: service("facebook", "Facebook", "facebook.com fb.com fb.me com.facebook.katana", "facebook fb"),
  instagram: service("instagram", "Instagram", "instagram.com com.instagram.android", "instagram ig"),
  tiktok: service("tiktok", "TikTok", "tiktok.com", "tiktok"),
  github: service("github", "GitHub", "github.com", "github", "referral"),
  gitlab: service("gitlab", "GitLab", "gitlab.com", "gitlab", "referral"),
} as const;
const below = (host: string, hosts: readonly string[]) => hosts.some(name => host === name || host.endsWith(`.${name}`));

/** Whether a visit came from there, by the site that sent it or by the campaign source in its link. */
export const isFrom = ({ hosts, sources }: Pick<Service, "hosts" | "sources">, referrer: string | null, source: string | null) => !!referrer && below(referrer, hosts) || !!source && (sources.includes(source) || below(source, hosts));
/** The service behind a host, or the host as one of its own. */
export const serviceAt = (host: string): Service => Object.values(SERVICES).find(({ hosts }) => below(host, hosts)) ?? { id: host, label: host, hosts: [host], sources: [host], medium: "referral" };
/** What a source of visits is called, so that t.co, x.com and the tag "twitter" are one. Null for a visit without any. */
export function serviceFor(referrer: string | null, source: string | null): Pick<Service, "id" | "label"> | null {
  const known = Object.values(SERVICES).find(one => isFrom(one, source ? null : referrer, source));
  return known ?? (source || referrer ? { id: source ?? referrer!, label: source ?? referrer! } : null);
}

export interface Linked {
  link: string; service: Service;
  /** It leads to one single post, so the link says which one. */ post: boolean;
  /** When it was written, where its address holds that. */ at?: Date;
  /** A post on Bluesky under the name of who wrote it. Only Bluesky knows the number behind that name (sources/bluesky.ts). */ named?: { handle: string; id: string };
}

/** Numbers that count the time first. What comes out is only believed when it can be true. */
const born = (ms: number, now: number, since = 2006) => (ms >= Date.UTC(since, 0) && ms <= now + 86_400_000 ? { at: new Date(ms) } : {});
const shifted = (id: string, bits: bigint, epoch = 0) => Number(BigInt(id) >> bits) + epoch;
/** X counts from November 2010 on. The numbers before that hold no time. */
const X_EPOCH = 1_288_834_974_657, X_FIRST = 30_000_000_000n;
const LETTERS = "234567abcdefghijklmnopqrstuvwxyz";
/** The number of a post on Bluesky is the time in millionths of a second, then ten bits by chance, five bits for each letter. */
const blueskyTime = (id: string) => Number([...id].reduce((sum, letter) => sum * 32n + BigInt(LETTERS.indexOf(letter)), 0n) >> 10n) / 1_000;
const LINKEDIN: Record<string, string> = { activity: "activity", share: "share", ugcpost: "ugcPost" };

/** What a link says about whoever shared it, or about a click on an ad. */
const SHARED = /^(?:utm_\w+|gad_\w+|gclid|gbraid|wbraid|fbclid|msclkid|yclid|ttclid|twclid|li_fat_id|rdt_cid|sccid|epik|igsh|igshid|mibextid|rcm|si|share_id|_r|_t)$/i;
const decoded = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };

/** The post behind an address of one of the services that number theirs. */
function postAt(url: URL, now: number): Omit<Linked, "service" | "post"> | null {
  const host = url.hostname.replace(/^(?:www|m|mobile|old|new|np|amp|music)\./, ""), path = decoded(url.pathname);
  if (host === "x.com" || host === "twitter.com") {
    const id = path.match(/\/status(?:es)?\/(\d{1,19})(?!\d)/)?.[1];
    return id ? { link: `https://x.com/i/status/${id}`, ...(BigInt(id) > X_FIRST ? born(shifted(id, 22n, X_EPOCH), now) : {}) } : null;
  }
  if (host === "linkedin.com") {
    const [, kind, id] = path.match(/(?:urn:li:|-)(activity|share|ugcPost)[:-](\d{15,19})(?!\d)/i) ?? [];
    return id ? { link: `https://www.linkedin.com/feed/update/urn:li:${LINKEDIN[kind.toLowerCase()]}:${id}`, ...born(shifted(id, 22n), now) } : null;
  }
  if (host === "reddit.com" || host === "redd.it") {
    const [, id, comment] = (host === "redd.it" ? path.match(/^\/([a-z\d]{4,10})\/?$/i) : path.match(/^(?:\/(?:r|u|user)\/[^/]+)?\/(?:comments|gallery)\/([a-z\d]{2,10})(?:\/[^/]*(?:\/([a-z\d]{2,10}))?)?\/?$/i)) ?? [];
    return id ? { link: `https://www.reddit.com/comments/${id.toLowerCase()}${comment ? `/_/${comment.toLowerCase()}` : ""}` } : null;
  }
  if (host === "news.ycombinator.com") {
    // The address of a story can point at one of its comments.
    const id = path === "/item" ? /^#(\d{1,12})$/.exec(url.hash)?.[1] ?? /^\d{1,12}$/.exec(url.searchParams.get("id") ?? "")?.[0] : undefined;
    return id ? { link: `https://news.ycombinator.com/item?id=${id}` } : null;
  }
  if (host === "bsky.app") {
    const [, who, id] = path.match(/^\/profile\/([\w.:-]{3,253})\/post\/([2-7a-z]{13})\/?$/) ?? [];
    return id ? { link: `https://bsky.app/profile/${who}/post/${id}`, ...born(blueskyTime(id), now, 2022), ...(who.startsWith("did:") ? {} : { named: { handle: who, id } }) } : null;
  }
  if (host === "youtube.com" || host === "youtu.be") {
    const id = host === "youtu.be" ? path.slice(1) : path === "/watch" ? url.searchParams.get("v") : path.match(/^\/(?:shorts|live|embed|v)\/([^/]+)/)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? { link: `https://www.youtube.com/watch?v=${id}` } : null;
  }
  if (host === "producthunt.com" && /^\/(?:posts|products)\/[^/]+/.test(path)) return { link: `https://www.producthunt.com${url.pathname.replace(/\/$/, "")}` };
  return null;
}
/** Every server of Mastodon has an address of its own, so its posts are known by the shape: a name and a long number. */
const MASTODON = /^\/(?:web\/)?(?:@[^/]+|users\/[^/]+\/statuses|statuses)\/(\d{15,20})\/?$/;

/**
 * Reads the address of a page or a post, or gives null when it is none that can be opened: only http and https can. What says
 * who shared it is left out, and so are a name and a password in front of the host. Google hides the address it means behind
 * one of its own.
 */
export function linkOf(address: unknown, now = Date.now()): Linked | null {
  if (typeof address !== "string" || address.length > 2_000) return null;
  let url = URL.parse(address.trim());
  for (let hidden = 0; url && hidden < 3 && /^(?:www\.)?google\.com$/.test(url.hostname) && url.pathname === "/url"; hidden++) url = URL.parse(url.searchParams.get("url") || url.searchParams.get("q") || "") ?? null;
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, ""), post = postAt(url, now);
  if (post) return { ...post, service: serviceAt(host), post: true };
  url.username = url.password = "";
  const mastodon = MASTODON.exec(decoded(url.pathname));
  if (mastodon && [host, "mastodon"].includes(serviceAt(host).id)) return { link: `${url.origin}${url.pathname.replace(/\/$/, "")}`, service: { ...SERVICES.mastodon, hosts: [host] }, post: true, ...born(shifted(mastodon[1], 16n), now, 2016) };
  if (/^(?:mobile\.)?(?:x|twitter)\.com$/.test(host)) url.search = "";
  // Taking one away writes all the others anew, so an address without any stays exactly as it came.
  for (const name of [...url.searchParams.keys()]) if (SHARED.test(name) && (name !== "si" || /youtu|spotify/.test(host))) url.searchParams.delete(name);
  return { link: url.href, service: serviceAt(host), post: false };
}

/** Whether an address holds the mail address or the number of somebody. The one of a post never counts: names there are public, and "@name@server" is one. */
export const linkIsPersonal = ({ link, post }: Pick<Linked, "link" | "post">) => !post && looksPersonal(decoded(link));
/** Whether an address leads to this host, or to one below it. */
export const isOnHost = (address: unknown, host: string) => { const there = typeof address === "string" ? URL.parse(address)?.hostname : undefined; return !!there && below(there, [host]); };

/** The service behind a link that is kept, or null for none. */
export const serviceOf = (link: string | null): Service | null => (link ? linkOf(link)?.service ?? null : null);
/** What a note is called where it says nothing itself, such as "Post on Bluesky". */
export function titleOf({ kind, text, link }: { kind: NoteKind; text: string; link: string | null }): string {
  if (text) return text;
  const service = serviceOf(link);
  return kind === "mention" && service ? `${service.id === "youtube" ? "Video" : service.id === service.label ? "Link" : "Post"} on ${service.label}` : service && kind === "note" ? `Link to ${service.label}` : KINDS[kind];
}
