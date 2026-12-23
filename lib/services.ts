import type { Params } from "./core/db.ts";
import { IN_ORDER, type Color } from "./colors.ts";

/**
 * The sites and apps that send visitors, by the name that people know. `t.co`, `x.com`, `twitter.com` and the tag `twitter`
 * are all X. A service says where somebody came from, and the channel (lib/ingest/channel.ts) says how: a visit from Google
 * is Organic search or Paid search. The two never say different things, and tests/services.test.ts goes through every host
 * and every tag to make sure.
 */
export const GROUPS = {
  search: "Search", social: "Social networks", ai: "AI assistants", mail: "Email", community: "Communities", news: "Blogs and news", review: "Reviews and maps", store: "App stores", work: "Work apps",
} as const;
export type Group = keyof typeof GROUPS;
export interface Service { name: string; group: Group; color: Color; hosts: string[]; tags: string[] }

/**
 * A host stands for itself and for everything below it, so `reddit.com` is also `old.reddit.com`. A dot at the end means any
 * country: `yahoo.` is yahoo.com and search.yahoo.co.jp. With `=` in front it is this host alone, because docs.google.com is
 * not the search of Google. A name with dots that begins with `com.` or `org.` is an app on Android. Tags are what people write
 * behind `utm_source=`, also with `ads` at the end.
 *
 * No two places of the first four kinds have the same letter on the same colour, and none within any other kind.
 */
const LIST: [name: string, group: Group, color: Color, hosts: string, tags?: string][] = [
  ["Google", "search", "blue", "=google. =www.google. =images.google. =lens.google. =cse.google. =encrypted.google. =search.google. =m.google. com.google.android.googlequicksearchbox", "google adwords"],
  ["Bing", "search", "teal", "bing.com", "bing microsoft"],
  ["DuckDuckGo", "search", "orange", "duckduckgo.com", "duckduckgo"],
  ["Yahoo", "search", "purple", "yahoo.", "yahoo"],
  ["Ecosia", "search", "green", "ecosia.org", "ecosia"],
  ["Yandex", "search", "yellow", "yandex. ya.ru", "yandex"],
  ["Baidu", "search", "red", "baidu.com", "baidu"],
  ["Qwant", "search", "purple", "qwant.com", "qwant"],
  ["Startpage", "search", "blue", "startpage.com", "startpage"],
  ["Brave Search", "search", "orange", "search.brave.com"],
  ["Kagi", "search", "yellow", "kagi.com", "kagi"],
  ["Seznam", "search", "red", "seznam.cz", "seznam"],
  ["Naver", "search", "green", "naver.com", "naver"],
  ["Mojeek", "search", "green", "mojeek.com", "mojeek"],

  ["Facebook", "social", "blue", "facebook.com fb.com fb.me com.facebook.katana", "facebook fb"],
  ["Messenger", "social", "purple", "messenger.com m.me com.facebook.orca", "messenger"],
  ["Instagram", "social", "pink", "instagram.com ig.me com.instagram.android", "instagram ig"],
  // The tag of ads that run on both, so it cannot say on which of them.
  ["Meta", "social", "blue", "", "meta"],
  ["LinkedIn", "social", "blue", "linkedin.com lnkd.in com.linkedin.android", "linkedin li"],
  ["X", "social", "teal", "x.com twitter.com t.co com.twitter.android", "x twitter"],
  ["TikTok", "social", "pink", "tiktok.com com.zhiliaoapp.musically", "tiktok"],
  ["Reddit", "social", "orange", "reddit.com redd.it com.reddit.frontpage", "reddit"],
  ["YouTube", "social", "red", "youtube.com youtu.be com.google.android.youtube", "youtube yt"],
  ["Pinterest", "social", "red", "pinterest. pin.it com.pinterest", "pinterest"],
  ["Threads", "social", "purple", "threads.net threads.com com.instagram.barcelona", "threads"],
  ["Bluesky", "social", "blue", "bsky.app", "bluesky bsky"],
  ["Mastodon", "social", "pink", "mastodon.social mastodon.online mstdn.social", "mastodon"],
  ["Snapchat", "social", "yellow", "snapchat.com com.snapchat.android", "snapchat"],
  ["Hacker News", "social", "orange", "news.ycombinator.com hn.algolia.com", "hackernews hacker-news hn"],
  ["Telegram", "social", "blue", "t.me telegram.org org.telegram.messenger", "telegram"],
  ["WhatsApp", "social", "green", "whatsapp.com wa.me com.whatsapp", "whatsapp"],
  ["Discord", "social", "purple", "discord.com discord.gg com.discord", "discord"],
  ["VK", "social", "blue", "vk.com", "vk"],
  ["Tumblr", "social", "teal", "tumblr.com", "tumblr"],

  ["ChatGPT", "ai", "green", "chatgpt.com chat.openai.com com.openai.chatgpt", "chatgpt openai"],
  ["Claude", "ai", "orange", "claude.ai com.anthropic.claude", "claude"],
  ["Perplexity", "ai", "teal", "perplexity.ai", "perplexity"],
  ["Gemini", "ai", "purple", "gemini.google.com com.google.android.apps.bard", "gemini"],
  ["NotebookLM", "ai", "blue", "notebooklm.google.com", "notebooklm"],
  ["Copilot", "ai", "blue", "copilot.microsoft.com copilot.com", "copilot"],
  ["Grok", "ai", "teal", "grok.com", "grok"],
  ["DeepSeek", "ai", "blue", "chat.deepseek.com", "deepseek"],
  ["Mistral", "ai", "orange", "chat.mistral.ai", "mistral"],
  ["Meta AI", "ai", "teal", "meta.ai", "meta-ai"],
  ["You.com", "ai", "blue", "you.com"],
  ["Phind", "ai", "green", "phind.com", "phind"],
  ["Poe", "ai", "purple", "poe.com", "poe"],

  ["Gmail", "mail", "red", "mail.google.com com.google.android.gm", "gmail"],
  ["Outlook", "mail", "blue", "outlook.live.com outlook.office.com outlook.office365.com com.microsoft.office.outlook", "outlook"],
  ["Yahoo Mail", "mail", "pink", "mail.yahoo.com"],
  ["Proton Mail", "mail", "blue", "mail.proton.me"],
  ["Mailchimp", "mail", "yellow", "mailchi.mp list-manage.com campaign-archive.com", "mailchimp"],
  ["Klaviyo", "mail", "green", "", "klaviyo"],
  ["Kit", "mail", "red", "", "convertkit"],
  ["Brevo", "mail", "green", "", "brevo sendinblue"],
  ["MailerLite", "mail", "red", "", "mailerlite"],
  ["Customer.io", "mail", "teal", "", "customer.io customerio"],

  ["GitHub", "community", "green", "github.com", "github"],
  ["GitLab", "community", "orange", "gitlab.com", "gitlab"],
  ["Stack Overflow", "community", "orange", "stackoverflow.com stackexchange.com superuser.com serverfault.com", "stackoverflow"],
  ["Product Hunt", "community", "orange", "producthunt.com", "producthunt product-hunt"],
  ["Indie Hackers", "community", "blue", "indiehackers.com", "indiehackers indie-hackers"],
  ["DEV", "community", "teal", "dev.to", "devto"],
  ["Lobsters", "community", "red", "lobste.rs", "lobsters"],
  ["Quora", "community", "red", "quora.com", "quora"],
  ["BetaList", "community", "orange", "betalist.com", "betalist"],

  ["Medium", "news", "blue", "medium.com", "medium"],
  ["Substack", "news", "purple", "substack.com", "substack"],
  ["beehiiv", "news", "yellow", "beehiiv.com", "beehiiv"],
  ["Hashnode", "news", "blue", "hashnode.com hashnode.dev", "hashnode"],
  ["Google News", "news", "pink", "news.google.com", "google-news googlenews"],
  ["Flipboard", "news", "red", "flipboard.com", "flipboard"],
  ["Feedly", "news", "green", "feedly.com", "feedly"],
  ["Wikipedia", "news", "blue", "wikipedia.org", "wikipedia"],

  ["Google Maps", "review", "yellow", "=maps.google. maps.app.goo.gl com.google.android.apps.maps", "google-maps googlemaps gmb"],
  ["Trustpilot", "review", "green", "trustpilot.com", "trustpilot"],
  ["G2", "review", "orange", "g2.com", "g2"],
  ["Capterra", "review", "purple", "capterra.", "capterra"],
  ["AlternativeTo", "review", "blue", "alternativeto.net", "alternativeto"],
  ["Crunchbase", "review", "red", "crunchbase.com", "crunchbase"],
  ["Yelp", "review", "orange", "yelp.", "yelp"],
  ["Tripadvisor", "review", "teal", "tripadvisor.", "tripadvisor"],

  ["App Store", "store", "teal", "apps.apple.com itunes.apple.com", "app-store appstore"],
  ["Google Play", "store", "teal", "play.google.com com.android.vending", "google-play googleplay"],
  ["Chrome Web Store", "store", "yellow", "chromewebstore.google.com", "chrome-web-store"],
  ["Shopify App Store", "store", "green", "apps.shopify.com"],
  ["WordPress.org", "store", "orange", "wordpress.org"],

  ["Slack", "work", "pink", "slack.com com.slack", "slack"],
  ["Microsoft Teams", "work", "teal", "teams.microsoft.com teams.live.com", "msteams"],
  ["Notion", "work", "orange", "notion.so notion.site notion.com", "notion"],
  ["Google Docs", "work", "green", "docs.google.com drive.google.com", "google-docs"],
  ["Trello", "work", "yellow", "trello.com", "trello"],
  ["Asana", "work", "red", "asana.com", "asana"],
  ["Atlassian", "work", "purple", "atlassian.net atlassian.com", "atlassian"],
  ["Linear", "work", "purple", "linear.app"],
  ["HubSpot", "work", "orange", "hubspot.com", "hubspot hs_email hs_automation"],
  ["Zapier", "work", "orange", "zapier.com", "zapier"],
];

const words = (text = "") => text.split(" ").filter(Boolean);
export const SERVICES: readonly Service[] = LIST.map(([name, group, color, hosts, tags]) => ({ name, group, color, hosts: words(hosts), tags: words(tags) }));
const BY_NAME = new Map(SERVICES.map(service => [service.name, service]));
/** Every host and tag with its name, which is all that the database gets. Any country is written as `yahoo.`, `yahoo.co.` and `yahoo.com.`, what is left of an address without its last part. */
const NAMES: Record<string, string> = Object.fromEntries(SERVICES.flatMap(({ name, hosts, tags }) => [...tags, ...hosts].flatMap(key => (key.endsWith(".") ? [key, `${key}co.`, `${key}com.`] : [key]).map(each => [each, name]))));
const known = (key: string): string | undefined => (Object.hasOwn(NAMES, key) ? NAMES[key] : undefined);

const ADS = /[-_]?ads?$/, COUNTRY = /^[a-z]{2,3}$/;
/** The name of a service, from a host or from what somebody wrote as a campaign source. `serviceSql` takes the same steps in the same order. */
export function serviceName(source: string | null | undefined): string | null {
  if (!source) return null;
  const key = source.toLowerCase(), parts = key.split("."), part = (fromEnd: number) => parts[parts.length - fromEnd] ?? "", last = part(1);
  return known(key) ?? (ADS.test(key) ? known(key.replace(ADS, "")) : undefined) ?? known(`${part(3)}.${part(2)}.${last}`) ?? known(`${part(2)}.${last}`)
    ?? (COUNTRY.test(last) ? known(`=${key.slice(0, -last.length)}`) ?? known(`${part(2)}.`) ?? known(`${part(3)}.${part(2)}.`) : undefined) ?? null;
}
export const serviceOf = (source: string | null | undefined): Service | null => BY_NAME.get(serviceName(source) ?? "") ?? null;
/** What stands in a list of sources: the name of the service, and of an unknown one what it was called. */
export const sourceName = (source: string): string => serviceName(source) ?? source;
/** What somebody meant by a filter: "x", "Twitter" and "t.co" are X. What is no service stays as it is and means that one source. */
export const serviceNamed = (text: string): string => SERVICES.find(({ name }) => name.toLowerCase() === text.trim().toLowerCase())?.name ?? sourceName(text.trim());

/** Where a visit, a lead, an account or an event came from. A tag says more than the site that the click came from. */
export const sourceSql = (alias: string) => `coalesce(${alias}.utm_source, ${alias}.referrer_host)`;
/**
 * The same as `sourceName` as an expression, so that a list by service counts nobody twice who came from two addresses of one
 * service. Null without a source. It takes a column as it is stored, in lower case, and about a second for a million visits.
 */
export function serviceSql(params: Params, source: string): string {
  const names = `${params.add(JSON.stringify(NAMES))}::jsonb`, part = (fromEnd: number) => `split_part(${source}, '.', -${fromEnd})`, look = (what: string) => `${names} ->> (${what})`;
  return `case when ${source} is not null then coalesce(${look(source)}, case when ${source} like '%ad' or ${source} like '%ads' then ${look(`regexp_replace(${source}, '[-_]?ads?$', '')`)} end, `
    + `${look(`${part(3)} || '.' || ${part(2)} || '.' || ${part(1)}`)}, ${look(`${part(2)} || '.' || ${part(1)}`)}, `
    + `case when ${part(1)} ~ '^[a-z]{2,3}$' then coalesce(${look(`'=' || left(${source}, -length(${part(1)}))`)}, ${look(`${part(2)} || '.'`)}, ${look(`${part(3)} || '.' || ${part(2)} || '.'`)}) end, ${source}) end`;
}

/** The small drawing beside a name: its first letter on one of our eight colours. Logos belong to others. */
export interface ServiceLook { letter: string; color: Color }
export function serviceLook(source: string): ServiceLook {
  const service = BY_NAME.get(source) ?? serviceOf(source);
  if (service) return { letter: service.name[0].toUpperCase(), color: service.color };
  const name = source.toLowerCase().replace(/^www\./, ""), letter = /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?";
  let sum = 0;
  for (const sign of name) sum = (sum * 31 + sign.codePointAt(0)!) % 1_000_003;
  return { letter: letter.toUpperCase(), color: IN_ORDER[sum % IN_ORDER.length] };
}

/**
 * Places where ads are bought, with the sources under which their visits arrive. One account of Meta runs ads on Facebook and on
 * Instagram, so a cost of `facebook` and a visit from `meta` belong together. For each tag also with `ads` at its end.
 */
export const PLATFORMS = {
  google: { name: "Google", tags: ["google", "adwords"] }, microsoft: { name: "Microsoft", tags: ["bing", "microsoft"] }, meta: { name: "Meta", tags: ["facebook", "fb", "meta", "instagram", "ig"] }, linkedin: { name: "LinkedIn", tags: ["linkedin", "li"] },
  tiktok: { name: "TikTok", tags: ["tiktok"] }, reddit: { name: "Reddit", tags: ["reddit"] }, x: { name: "X", tags: ["x", "twitter"] },
} as const;
export type Platform = keyof typeof PLATFORMS;
export function platformOf(source: string | null | undefined): Platform | null {
  const key = (source ?? "").toLowerCase(), is = (text: string) => (Object.keys(PLATFORMS) as Platform[]).find(platform => (PLATFORMS[platform].tags as readonly string[]).includes(text));
  return is(key) ?? is(key.replace(ADS, "")) ?? null;
}
