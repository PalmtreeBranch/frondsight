export const CHANNELS = ["Direct", "Organic search", "Paid search", "Organic social", "Paid social", "AI assistants", "Email", "Referral", "Partner", "Other campaign"] as const;

const match = (host: string, list: string[]) => list.some(entry => host === entry || host.endsWith(`.${entry}`) || (entry.endsWith(".") && (host.startsWith(entry) || host.includes(`.${entry}`))));

const SEARCH = ["google.", "bing.com", "duckduckgo.com", "yahoo.", "ecosia.org", "yandex.", "baidu.com", "qwant.com", "startpage.com", "search.brave.com", "kagi.com", "seznam.cz", "naver.com"];
const SOCIAL = ["facebook.com", "instagram.com", "linkedin.com", "lnkd.in", "t.co", "x.com", "twitter.com", "tiktok.com", "reddit.com", "youtube.com", "youtu.be", "pinterest.", "threads.net", "threads.com", "bsky.app", "mastodon.social", "snapchat.com", "news.ycombinator.com"];
const AI = ["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "copilot.microsoft.com", "you.com", "phind.com", "chat.mistral.ai", "grok.com", "chat.deepseek.com"];
const MAIL = ["mail.google.com", "outlook.live.com", "outlook.office.com", "mail.yahoo.com", "mail.proton.me"];

const PAID = /^(cpc|ppc|paid|paidsearch|paid[-_ ]?social|cpm|cpv|display|retargeting|ads?)$/i;
const SOCIAL_SOURCE = /^(facebook|fb|instagram|ig|meta|linkedin|li|twitter|x|tiktok|reddit|youtube|pinterest|threads|snapchat|bluesky)$/i;
const SEARCH_SOURCE = /^(google|bing|duckduckgo|yahoo|adwords|google[-_ ]?ads)$/i;

export interface Touch { referrerHost?: string | null; source?: string | null; medium?: string | null; campaign?: string | null; clickId?: string | null }

/** Campaign tags win over the referrer, because they say what you paid for or sent. */
export function classify({ referrerHost, source, medium, campaign, clickId }: Touch): (typeof CHANNELS)[number] {
  const host = referrerHost || "", src = (source || "").toLowerCase(), med = (medium || "").toLowerCase();
  const social = match(host, SOCIAL) || SOCIAL_SOURCE.test(src), search = SEARCH_SOURCE.test(src) || (match(host, SEARCH) && !match(host, AI));
  if (clickId === "gclid" || clickId === "msclkid") return "Paid search";
  if (PAID.test(med)) return social ? "Paid social" : /social/.test(med) ? "Paid social" : search || /search|cpc|ppc/.test(med) ? "Paid search" : "Other campaign";
  // Facebook and TikTok add a click id to unpaid links as well, so on its own it only says "social".
  if (clickId === "fbclid" || clickId === "ttclid") return "Organic social";
  if (/^(e-?mail|newsletter)$/.test(med) || /^(e-?mail|newsletter)$/.test(src)) return "Email";
  if (/^(affiliate|partner|referral-program)$/.test(med) || src === "partner") return "Partner";
  if (match(host, AI) || match(src, AI)) return "AI assistants";
  if (/^social/.test(med) || (src && SOCIAL_SOURCE.test(src))) return "Organic social";
  if (med === "organic") return "Organic search";
  if (src || campaign) return SEARCH_SOURCE.test(src) ? "Organic search" : "Other campaign";
  if (!host) return "Direct";
  if (match(host, MAIL)) return "Email";
  if (match(host, SEARCH)) return "Organic search";
  if (match(host, SOCIAL)) return "Organic social";
  return "Referral";
}
