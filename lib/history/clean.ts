import { channelNamed, classify, passedThrough, ruleFor, type ChannelRule } from "../ingest/channel.ts";
import { cleanCampaign, cleanName, cleanTag, hostOf, scrubPath } from "../ingest/privacy.ts";
import { MARKS, TAGS, type Tag } from "../links.ts";
import { COUNTS, type Counts, type Kind, type Line } from "./rows.ts";

/**
 * What another tool calls a thing, in the words that FrondSight uses, and every text through the same guard as an event. A page
 * runs this before anything leaves the browser, and the server runs it again, so doing it twice has to give the same.
 */
const named = (list: Record<string, string>) => new Map(Object.entries(list).flatMap(([ours, theirs]) => [ours, ...theirs.split("|")].map(name => [name.toLowerCase(), ours] as const)));
const OURS: Partial<Record<Kind, Map<string, string>>> = {
  device: named({ Desktop: "laptop", Mobile: "phone|smartphone|mobile phone", Tablet: "" }),
  browser: named({
    Edge: "microsoft edge|edge mobile", Opera: "opera mini|opera mobile|opera touch|opera gx", "Samsung Internet": "samsung browser", Safari: "mobile safari|safari (in-app)", Chrome: "mobile chrome|chrome mobile|chrome webview|android webview",
    Firefox: "mobile firefox|firefox mobile", "Facebook app": "facebook", "Instagram app": "instagram",
  }),
  os: named({ macOS: "mac|mac os|mac os x|os x|macintosh", iOS: "ipados", Android: "android os", Windows: "", ChromeOS: "chrome os|chromium os", Linux: "gnu/linux|ubuntu|debian|fedora|arch linux|mint|linux mint|centos|gentoo|suse|opensuse|red hat" }),
};
/** Some tools write who sent a visit as a name and not as a host. */
const SENT_BY = named({
  "google.com": "google", "bing.com": "bing", "duckduckgo.com": "duckduckgo", "yahoo.com": "yahoo|yahoo!", "ecosia.org": "ecosia", "yandex.ru": "yandex", "baidu.com": "baidu", "qwant.com": "qwant", "search.brave.com": "brave|brave search", "startpage.com": "startpage", "kagi.com": "kagi",
  "facebook.com": "facebook", "instagram.com": "instagram", "linkedin.com": "linkedin", "x.com": "x|twitter", "reddit.com": "reddit", "youtube.com": "youtube", "tiktok.com": "tiktok", "pinterest.com": "pinterest", "threads.com": "threads", "bsky.app": "bluesky", "news.ycombinator.com": "hacker news|hackernews",
  "t.me": "telegram", "whatsapp.com": "whatsapp", "discord.com": "discord", "snapchat.com": "snapchat", "github.com": "github", "producthunt.com": "product hunt|producthunt",
  "chatgpt.com": "chatgpt", "perplexity.ai": "perplexity", "claude.ai": "claude", "gemini.google.com": "gemini", "copilot.microsoft.com": "copilot", "grok.com": "grok", "chat.deepseek.com": "deepseek", "chat.mistral.ai": "mistral",
});

/** Pages and sources come again every day, and cleaning one costs more than remembering it. */
function remembered<T>(work: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>();
  return text => {
    const there = known.get(text);
    if (there !== undefined) return there;
    if (known.size >= 20_000) known.clear();
    const made = work(text);
    known.set(text, made);
    return made;
  };
}

let countries: Map<string, string> | undefined;
/** Everywhere this runs the English names of countries are known. "UK" and codes from before are other names of a code that counts. */
function namesOfCountries(): Map<string, string> {
  const found = new Map<string, string>(), names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }), letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  for (const code of letters.flatMap(a => letters.map(b => a + b))) if (code !== "ZZ" && Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`) { const name = names.of(code); if (name) found.set(name.toLowerCase(), code); }
  for (const [name, code] of Object.entries({ "united states of america": "US", usa: "US", uk: "GB", "great britain": "GB", turkey: "TR", "czech republic": "CZ", "ivory coast": "CI", "hong kong": "HK", macau: "MO", macao: "MO", "bosnia and herzegovina": "BA", "trinidad and tobago": "TT", "antigua and barbuda": "AG", burma: "MM", myanmar: "MM", palestine: "PS", swaziland: "SZ", congo: "CG", "democratic republic of the congo": "CD", "south korea": "KR", "north korea": "KP", russia: "RU", macedonia: "MK", "cape verde": "CV" })) found.set(name, code);
  return found;
}
/** The two letters of a country, from its code or its English name. */
export const countryCode = remembered((text: string): string | null => {
  const code = text.toUpperCase();
  return /^(ZZ|XX)$/.test(code) ? null : code !== "UK" && /^[A-Z]{2}$/.test(code) ? code : (countries ??= namesOfCountries()).get(text.toLowerCase()) ?? null;
});

/** A text wholly in round brackets is a tool's way to say that there is none, such as "(not set)". */
const said = (text: string | null | undefined): string | null => { const tidy = text?.trim(); return !tidy || /^\(.*\)$/.test(tidy) ? null : tidy; };
/** What Plausible notes down for a click on an ad that carried no medium. */
const CLICKS: Record<string, string> = { "(gclid)": "gclid", "(msclkid)": "msclkid" };
const clickOf = (medium: string | null | undefined): string | null => (medium && Object.hasOwn(CLICKS, medium) ? CLICKS[medium] : null);

const path = remembered(scrubPath), campaign = remembered(cleanCampaign), event = remembered(cleanName);
const system = (kind: Kind) => remembered((text: string) => OURS[kind]!.get(text.toLowerCase()) ?? (kind === "os" && /^windows\b/i.test(text) ? "Windows" : cleanTag(text)?.slice(0, 40) ?? null));
const device = system("device"), browser = system("browser"), os = system("os");
/** The host somebody came from, also when a tool wrote its name. Undefined for a text that is neither, null for one that says nothing. */
export const senderOf = remembered((text: string): string | null | undefined => {
  if (/^direct( ?\/ ?none)?$/i.test(text)) return null;
  const found = text.includes(".") || text.includes("://") ? hostOf(text.includes("://") ? text : `https://${text}`) : SENT_BY.get(text.toLowerCase());
  return found && passedThrough(found) ? null : found ?? undefined;
});

/** Written out, because it runs three times for each of a million rows. */
const most = (n = 0, top = 1e9) => Math.min(n, top), numbers = ({ visitors, visits, pageviews, bounces, seconds, events }: Line): Counts => ({ visitors: most(visitors), visits: most(visits), pageviews: most(pageviews), bounces: most(bounces), seconds: most(seconds, 1e12), events: most(events) });

/** One line as it may be kept, or null when it says nothing or is an event of the other tool itself. */
export function tidy(line: Line): Line | null {
  const { day, kind, rest } = line, counts = numbers(line), text = said(line.value);
  if (!COUNTS.some(name => counts[name] > 0)) return null;
  if (kind === "source") {
    const tags = Object.fromEntries(TAGS.map(tag => [tag, tag === "utm_medium" && clickOf(line[tag]) ? line[tag] : campaign(said(line[tag]) ?? "")])) as Record<Tag, string | null>;
    if (rest) return { day, kind, value: null, channel: cleanTag(line.channel)?.slice(0, 40) ?? "Other campaign", rest, ...counts };
    const from = text ? senderOf(text) : null;
    // A name that is no host, such as "Newsletter", says as much as a tag.
    return { day, kind, value: from ?? null, ...tags, utm_source: tags.utm_source ?? (from === undefined ? campaign(text!) : null), ...counts };
  }
  if (rest) return { day, kind, value: null, rest, ...counts };
  if (kind === "all") return { day, kind, value: null, ...counts };
  if (kind === "event") { const name = text && !text.startsWith("$") ? event(text) : null; return name ? { day, kind, value: name, ...counts } : null; }
  const value = !text ? null : kind === "page" || kind === "entry" || kind === "exit" ? path(text) : kind === "country" ? countryCode(text) : kind === "device" ? device(text) : kind === "browser" ? browser(text) : kind === "os" ? os(text) : hostOf(text.includes("://") ? text : `https://${text}`);
  return { day, kind, value, ...counts };
}

/** What makes two tidy lines of one day and kind the same. */
export const sameAs = (line: Line): string => (line.kind === "source" ? `${line.rest ? 1 : 0}\n${line.value ?? ""}\n${line.channel ?? ""}\n${TAGS.map(tag => line[tag] ?? "").join("\n")}` : line.rest ? "\n" : line.value ?? "");
export function addTo(sum: Line, line: Line) { for (const name of COUNTS) sum[name] = (sum[name] ?? 0) + (line[name] ?? 0); }

/** One row as it stands in the table. */
export interface Row extends Counts, Record<Tag, string | null> { day: string; kind: Kind; value: string | null; channel: string | null; auto_channel: string | null; referrer_host: string | null; rest: boolean }
/** What has to be known of a site: which hosts are its own, because nobody comes from there, and its own rules for channels. */
export interface Place { own: (host: string) => boolean; rules?: ChannelRule[] }
/** The same hosts as `hostAllowed` in lib/ingest/origin.ts, which cannot run on a page. */
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/]+\.(local|localhost|test))$/;
export const placeOf = ({ hostnames, channel_rules }: { hostnames: string[]; channel_rules?: ChannelRule[] }): Place => ({ own: host => hostnames.length > 0 && (LOCAL.test(host) || hostnames.some(entry => host === entry || host.endsWith(`.${entry}`))), rules: channel_rules });
const NO_ORIGIN = { channel: null, auto_channel: null, referrer_host: null, utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null };

/** A tidy line as a row. A source gets its channel here, in the same way as a visit. */
export function rowFor(line: Line, { own, rules }: Place): Row {
  const { day, kind, rest = false } = line, counts = numbers(line);
  if (kind !== "source") return { day, kind, value: line.value ?? null, ...NO_ORIGIN, rest, ...counts };
  if (rest) { const channel = channelNamed(line.channel ?? null, rules); return { day, kind, value: null, ...NO_ORIGIN, channel, auto_channel: channel, rest, ...counts }; }
  const click = clickOf(line.utm_medium), referrer_host = line.value && !own(line.value) ? line.value : null, utm_medium = click ? null : line.utm_medium ?? null;
  const utm_source = line.utm_source ?? (click ? MARKS[click].source : null), utm_campaign = line.utm_campaign ?? null, utm_content = line.utm_content ?? null, utm_term = line.utm_term ?? null;
  const auto_channel = classify({ referrerHost: referrer_host, source: utm_source, medium: utm_medium, campaign: utm_campaign, clickId: click });
  return { day, kind, value: null, channel: ruleFor(rules, { utm_source, utm_medium, utm_campaign, referrer_host }) ?? auto_channel, auto_channel, referrer_host, utm_source, utm_medium, utm_campaign, utm_content, utm_term, rest, ...counts };
}
