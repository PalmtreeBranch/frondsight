/**
 * Which property of Search Console belongs to a site, and which of its pages. A property is either a whole domain with everything
 * below it (`sc-domain:example.com`), or one address with its scheme (`https://www.example.com/`). The hostnames of a site mean
 * the same as the first kind.
 */
export interface Property {
  /** Exactly as Google writes it. Another form gives the same refusal as a missing right. */ siteUrl: string;
  /** The hosts of the site that it covers, with everything below them. */ hosts: string[];
  /** It holds more than this site, so every question names the hosts. */ narrowed: boolean;
}

/** An expression that Google reads is at most this long. */
export const LONGEST = 4_096;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Every address on these hosts and below them, up to the slash after the host. The expressions go by the rules of RE2. */
export const wholeSite = (hosts: readonly string[]) => `^https?://([^/]+\\.)?${hosts.length > 1 ? `(${hosts.map(literal).join("|")})` : literal(hosts[0])}(:\\d+)?/`;

/** One part of a path as it is kept here: decoded, cut at 80 characters, with :id and :redacted in place of ids and of what names a person. */
function onePart(part: string): string {
  if (part === ":id" || part === ":redacted") return "[^/?#]+";
  const written = literal(new URL(`http://x/${part.replace(/[?#]|%(?![0-9a-f]{2})/gi, encodeURIComponent)}`).pathname.slice(1));
  // Nobody has seen yet whether Google writes the letter or its code, so both fit.
  return (/[^\x00-\x7f]/.test(part) ? `(${written}|${literal(part)})` : written) + (part.length >= 80 ? "[^/?#]*" : "");
}
const partsOf = (path: string) => path.split("/").slice(1).map(onePart).join("/");
/** What comes after the host for one page. A path of 300 characters was cut as well, so its end stays open. */
const oneEnd = (path: string) => { const parts = partsOf(path); return parts + (path.length >= 300 ? "" : `${parts && "/?"}([?#].*)?$`); };
/** The same for "/blog/*", which is the page above as well, and for "/blog*", which is whatever begins like that. */
const belowEnd = (start: string) => (/.\/$/.test(start) ? `${partsOf(start.slice(0, -1))}([/?#].*)?$` : partsOf(start));

/** The addresses of these pages, each written the way it is kept here, or with a * at the end for everything below. */
export function pagesPattern(hosts: readonly string[], paths: readonly string[]): string {
  const ends = paths.map(path => (path.endsWith("*") ? belowEnd(path.slice(0, -1)) : oneEnd(path)));
  return wholeSite(hosts) + (ends.length > 1 ? `(${ends.join("|")})` : ends[0]);
}
/** The addresses that have one of these texts in their path, in small or capital letters. */
export const textPattern = (hosts: readonly string[], texts: readonly string[]) =>
  `(?i)${wholeSite(hosts)}[^?#]*(${texts.map(text => { const written = encodeURI(text); return written === text ? literal(text.replace(/^\//, "")) : `${literal(text)}|${literal(written)}`; }).join("|")})`;

interface Listed { siteUrl: string; permissionLevel?: string }
/** What of Google's list can be read. An account without properties gets an answer without a list. */
export function usable(answer: unknown): string[] {
  const list = (answer as { siteEntry?: unknown } | null)?.siteEntry;
  return (Array.isArray(list) ? list : []).filter((item): item is Listed => typeof item?.siteUrl === "string" && item.siteUrl.length <= 1_000 && item.permissionLevel !== "siteUnverifiedUser" && (/^sc-domain:[^\s/]+$/.test(item.siteUrl) || /^https?:\/\//.test(item.siteUrl) && URL.canParse(item.siteUrl)))
    .map(item => item.siteUrl).slice(0, 5_000);
}

const bare = (siteUrl: string) => (siteUrl.startsWith("sc-domain:") ? siteUrl.slice(10) : new URL(siteUrl).hostname).replace(/^www\./, "");
/** 0 fits exactly, 1 and 2 are one address of the site with https or http, 3 is a domain above it, 9 is something else. */
function rank(siteUrl: string, host: string): number {
  if (siteUrl.startsWith("sc-domain:")) { const domain = siteUrl.slice(10); return domain === host ? 0 : host.endsWith(`.${domain}`) ? 3 : 9; }
  const url = new URL(siteUrl);
  return url.pathname !== "/" || bare(siteUrl) !== host ? 9 : url.protocol === "https:" ? 1 : 2;
}
/** What a property covers of a site. A property that has nothing to do with its hostnames counts whole, because somebody chose it. */
export function propertyOf(siteUrl: string, hostnames: readonly string[]): Property {
  const under = siteUrl.startsWith("sc-domain:") && !hostnames.includes(bare(siteUrl)) ? hostnames.filter(host => rank(siteUrl, host) === 3) : [];
  return under.length ? { siteUrl, hosts: under, narrowed: true } : { siteUrl, hosts: [bare(siteUrl)], narrowed: false };
}
/**
 * What a site shows of a property. `agreed` are the domains that it had when whoever connected it last had a say: the numbers
 * are those of their account, and somebody else can add a domain to a site. What came since and is not below one of these waits
 * for them, and stands in `later`. Whoever agreed to the whole property agreed to every part of it.
 */
export function readOf(siteUrl: string, hostnames: readonly string[], agreed: readonly string[] = hostnames): Property & { later: string[] } {
  const before = propertyOf(siteUrl, agreed), within = (host: string) => before.hosts.some(one => host === one || host.endsWith(`.${one}`));
  if (!before.narrowed) return { ...propertyOf(siteUrl, hostnames), later: [] };
  const still = hostnames.filter(within);
  // A site that has none of these domains any more goes on with them. With nothing to narrow it down to, the whole property would stand there.
  return { ...before, hosts: still.length ? still : before.hosts, later: hostnames.filter(host => rank(siteUrl, host) < 9 && !within(host)) };
}
/** Whether a property has to do with a site at all. Other people's sites can stand in the same list. */
export const fits = (siteUrl: string, hostnames: readonly string[]) => hostnames.some(host => rank(siteUrl, host) < 9 || bare(siteUrl) === host || bare(siteUrl).endsWith(`.${host}`));
/** Whether it covers one of these hostnames, or a part of one. What only stands below one does not count: a site can say that its domain is co.uk. */
export const covers = (siteUrl: string, hostnames: readonly string[]) => hostnames.some(host => rank(siteUrl, host) < 9 || bare(siteUrl) === host);
/** The property for the first hostname that has one, or nothing, and then a person has to choose. */
export function chooseProperty(urls: readonly string[], hostnames: readonly string[]): Property | null {
  for (const host of hostnames) {
    const [best] = urls.map(siteUrl => ({ siteUrl, place: rank(siteUrl, host) })).filter(({ place }) => place < 9).sort((a, b) => a.place - b.place);
    if (best) return propertyOf(best.siteUrl, hostnames);
  }
  return null;
}
/** How to call a property on a page. */
export const nameOfProperty = (siteUrl: string) => (siteUrl.startsWith("sc-domain:") ? `${siteUrl.slice(10)} with everything below it` : siteUrl);
