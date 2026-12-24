import { MARKS, tidyTag } from "../links.ts";

export const CHANNELS = ["Direct", "Organic search", "Paid search", "Organic social", "Paid social", "Display", "AI assistants", "Email", "Referral", "Partner", "Other campaign"] as const;

const match = (host: string, list: string[]) => list.some(entry => host === entry || host.endsWith(`.${entry}`) || (entry.endsWith(".") && (host.startsWith(entry) || host.includes(`.${entry}`))));

const SEARCH = ["bing.com", "duckduckgo.com", "yahoo.", "ecosia.org", "yandex.", "ya.ru", "baidu.com", "qwant.com", "startpage.com", "search.brave.com", "kagi.com", "seznam.cz", "naver.com", "mojeek.com", "com.google.android.googlequicksearchbox"];
/** Google has hundreds of hosts and only these are its search. A link in a Google document is a referral. */
const GOOGLE = /^(?:(?:images|lens|cse|encrypted|search|m)\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;
const SOCIAL = ["facebook.com", "messenger.com", "instagram.com", "linkedin.com", "lnkd.in", "t.co", "x.com", "twitter.com", "tiktok.com", "reddit.com", "youtube.com", "youtu.be", "pinterest.", "threads.net", "threads.com", "bsky.app", "mastodon.social", "snapchat.com", "news.ycombinator.com", "t.me", "telegram.org", "whatsapp.com", "wa.me", "discord.com",
  "com.linkedin.android", "com.facebook.katana", "com.instagram.android", "com.twitter.android", "com.reddit.frontpage"];
const AI = ["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "notebooklm.google.com", "copilot.microsoft.com", "you.com", "phind.com", "chat.mistral.ai", "grok.com", "meta.ai", "poe.com", "chat.deepseek.com"];
const MAIL = ["mail.google.com", "com.google.android.gm", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.yahoo.com", "mail.proton.me"];
/** People pass through these while they sign in or pay. Coming back from one says nothing about where a visit started. */
const PASSED_THROUGH = ["accounts.google.com", "login.microsoftonline.com", "login.live.com", "appleid.apple.com", "stripe.com", "paypal.com", "klarna.com", "adyen.com", "mollie.com", "paddle.com", "lemonsqueezy.com", "auth0.com", "okta.com", "accounts.dev", "workos.com", "bankid.com"];
export const passedThrough = (host: string) => match(host, PASSED_THROUGH);
const searchHost = (host: string) => GOOGLE.test(host) || match(host, SEARCH);

/** What Google Analytics takes for a paid link, and a few words more. */
const PAID = /^(?:(?:.*[^a-z])?cp[acmv](?:[^a-z].*)?|ppc|paid.*|retargeting|remarketing|display|banner|sponsored.*|ads?)$/;
/** Paid for by how often it is shown. From a search engine or a social network that is one of their ads like any other. */
const SHOWN = /^(?:.*[^a-z])?cpm(?:[^a-z].*)?$/;
/** "facebook-ads" says who and that it was paid for. */
const SOCIAL_SOURCE = /^(?:facebook|fb|instagram|ig|meta|linkedin|li|twitter|x|tiktok|reddit|youtube|yt|pinterest|threads|snapchat|bluesky|whatsapp|telegram|discord)([-_]?ads?)?$/;
const SEARCH_SOURCE = /^(?:google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|qwant|naver)([-_]?ads?)?$|^(adwords|microsoft[-_]?ads?)$/;
const AI_SOURCE = /^(?:chatgpt|openai|perplexity|claude|gemini|copilot|grok|deepseek|mistral)$/;

export interface Touch { referrerHost?: string | null; source?: string | null; medium?: string | null; campaign?: string | null; clickId?: string | null }

/** Campaign tags win over the referrer, because they say what you paid for or sent. */
export function classify({ referrerHost, source, medium, campaign, clickId }: Touch): (typeof CHANNELS)[number] {
  const host = referrerHost || "", src = (source || "").toLowerCase(), med = (medium || "").toLowerCase();
  const bySocial = SOCIAL_SOURCE.exec(src), bySearch = SEARCH_SOURCE.exec(src), ads = bySocial?.[1] || bySearch?.[1] || bySearch?.[2];
  // A source is written as a name or as a site: "facebook" and "facebook.com".
  const socialSource = !!bySocial || match(src, SOCIAL), searchSource = !!bySearch || searchHost(src);
  const social = match(host, SOCIAL) || socialSource, search = searchSource || (searchHost(host) && !match(host, AI));
  const mark = clickId ? MARKS[clickId] : undefined;
  if (mark?.source) return mark.channel;
  if (!social && (med === "display" || med === "banner" || (!search && SHOWN.test(med)))) return "Display";
  if (ads || PAID.test(med)) return social ? "Paid social" : /social/.test(med) ? "Paid social" : search || /search|cpc|ppc/.test(med) ? "Paid search" : "Other campaign";
  if (mark) return mark.channel;
  if (/^(e-?mail|newsletter)$/.test(med) || /^(e-?mail|newsletter)$/.test(src)) return "Email";
  if (/^(affiliate|partner|referral-program)$/.test(med) || src === "partner") return "Partner";
  if (match(host, AI) || match(src, AI) || AI_SOURCE.test(src)) return "AI assistants";
  if (/^social/.test(med) || socialSource) return "Organic social";
  if (med === "organic") return "Organic search";
  if (med === "referral") return "Referral";
  if (src || campaign) return searchSource ? "Organic search" : "Other campaign";
  if (!host) return "Direct";
  if (match(host, MAIL)) return "Email";
  if (searchHost(host)) return "Organic search";
  if (match(host, SOCIAL)) return "Organic social";
  return "Referral";
}

/** Your own rules, tried in order before the built-in ones: "campaign source is podcast-x" can be a channel of its own. */
export const RULE_FIELDS = { utm_source: "Campaign source", utm_medium: "Campaign medium", utm_campaign: "Campaign", referrer_host: "Referring site", landing_path: "First page" } as const;
export const RULE_OPS = { is: "is", contains: "contains", starts: "starts with" } as const;
export interface ChannelRule { id: string; field: keyof typeof RULE_FIELDS; op: keyof typeof RULE_OPS; value: string; channel: string }
export type Origin = Partial<Record<keyof typeof RULE_FIELDS, string | null>>;

/** What a rule and a visit are compared by. Campaign tags are stored tidied, so a rule for "Spring Sale" has to mean "spring-sale". */
export const comparable = (field: ChannelRule["field"], text: string) => (field.startsWith("utm_") ? tidyTag(text) : text.toLowerCase());

/** A channel that somebody wrote, spelled the way it is known here. Another spelling would become a channel of its own. */
export function channelNamed(name: string | null, rules?: Pick<ChannelRule, "channel">[]): string | null {
  return name && ([...CHANNELS, ...(rules ?? []).map(rule => rule.channel)].find(known => known.toLowerCase() === name.toLowerCase()) ?? name);
}

export function ruleFor(rules: ChannelRule[] | undefined, origin: Origin): string | null {
  for (const { field, op, value, channel } of rules ?? []) {
    const have = comparable(field, origin[field] ?? ""), want = comparable(field, value);
    if (have && (op === "is" ? have === want : op === "starts" ? have.startsWith(want) : have.includes(want))) return channel;
  }
  return null;
}
