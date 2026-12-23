import { AD_PLATFORMS } from "../ads.ts";
import { channelNamed, classify, ruleFor } from "../ingest/channel.ts";
import { cleanTag } from "../ingest/privacy.ts";
import { parseSpend, type Spend, type SpendSite } from "../spend.ts";

/**
 * What was paid for ads on one day, or in one period. `currency` is what the amount is in, and left out it is that of the site.
 * `impressions` and `clicks` are null when nobody said them, which is not the same as none.
 */
export interface Cost extends Spend { currency?: string; impressions?: number | null; clicks?: number | null }
/** What has to be known about a site to read its costs. `convert` says that other currencies are counted as well. */
export interface CostSite extends SpendSite { convert?: boolean }

export const PLATFORMS = ["google", "microsoft", "meta", "linkedin", "tiktok", "reddit", "x"] as const;
export type Platform = (typeof PLATFORMS)[number];
export interface PlatformFacts {
  label: string; channel: "Paid search" | "Paid social";
  /** What the costs are called when nobody says otherwise. */ source: string;
  /** What visits from there are called as well. `meta` and `facebook` are the same place to buy an ad. */ also: readonly string[];
  /** How to get a file with a line for each day and campaign. */ file: string;
}
const known = (value: string) => { const { label, channel, source, costs } = AD_PLATFORMS.find(platform => platform.value === value)!; return { label, channel, source, file: costs }; };
export const PLATFORM: Record<Platform, PlatformFacts> = {
  google: { ...known("google"), also: ["adwords", "googleads"] },
  // A report comes as a .zip or an .xlsx. The download above the table is the one that gives a .csv.
  microsoft: { ...known("microsoft"), also: ["microsoft", "msn", "bingads", "msads"], file: "Open Campaigns, split the table by day under Segment, and add the columns Campaign ID and Spend. Then use the download above the table, and choose .csv. A report gives a .zip or an .xlsx, and neither can be read here." },
  meta: { ...known("meta"), also: ["meta", "fb", "instagram", "ig", "messenger", "msg", "audience-network", "an", "threads"] },
  linkedin: { ...known("linkedin"), also: ["li", "lnkd"] },
  tiktok: { ...known("tiktok"), also: ["tt"] },
  reddit: { label: "Reddit", channel: "Paid social", source: "reddit", also: ["rdt"], file: "In the dashboard of Reddit Ads, show the columns for the campaign and the amount spent, break the table down by day, and export it as CSV." },
  x: { label: "X", channel: "Paid social", source: "x", also: ["twitter"], file: "In X Ads, open the campaigns, export the data with a line for each day, and choose CSV." },
};
const BY_SOURCE = new Map(PLATFORMS.flatMap(platform => [PLATFORM[platform].source, ...PLATFORM[platform].also].map(source => [source, platform] as const)));
/** Which platform a source means, however somebody wrote it: "facebook", "fb-ads" and "facebook.com" are Meta. */
export function platformOf(source: string | null | undefined): Platform | null {
  const name = (source ?? "").toLowerCase().trim().replaceAll("_", "-");
  return BY_SOURCE.get(name) ?? BY_SOURCE.get(name === "t.co" ? "x" : name.replace(/^(www|m|l|lm)\./, "").replace(/\.com$/, "").replace(/[-_ ]?ads?$/, "")) ?? null;
}
/** Both mean the same place to buy an ad. */
export const alike = (a: string | null, b: string | null): boolean => a === b || (platformOf(a) !== null && platformOf(a) === platformOf(b));

/**
 * The channel a cost belongs to. The rules of the site come first, the same way they do for a visit, and then what the row or the
 * form says. `auto` is the channel without those rules, given only when one of them changed it. The same as in lib/spend.ts.
 */
export function channelOf(site: SpendSite, source: string | null, campaign: string | null, said: readonly (string | null | undefined)[] = []): Pick<Spend, "channel" | "auto"> | null {
  const by = (from: string | null | undefined) => { const channel = from ? classify({ source: from, medium: "paid", campaign }) : "Other campaign"; return channel === "Other campaign" ? null : channel; };
  const own = ruleFor(site.channel_rules, { utm_source: source, utm_campaign: campaign }), [row, named, form] = said, platform = platformOf(source);
  const auto = channelNamed(cleanTag(row), site.channel_rules) ?? by(named) ?? channelNamed(cleanTag(form), site.channel_rules) ?? by(source) ?? (platform ? PLATFORM[platform].channel : null) ?? (own ? "Other campaign" : null);
  if (!auto) return null;
  return own && own !== auto ? { channel: own, auto } : { channel: auto };
}

const cents = (amount: number) => Math.round(amount * 100) / 100;
/** What makes two rows the same cost. A campaign that got another name keeps its number. */
export const keyOf = (row: Cost) => (row.id ? `api:${row.id}` : JSON.stringify([row.from, row.to, row.auto ?? row.channel, row.source, row.currency ?? "", row.campaignId ? `#${row.campaignId}` : row.campaign]));
/** Not known and three are three, but two times not known stays not known. */
const both = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b ?? null : a + (b ?? 0));
/** One campaign can have several rows for the same day, one for each ad or device. A row with an id of its own stands for itself, and the last one counts. */
export function addUpCosts(rows: readonly Cost[]): Cost[] {
  const sums = new Map<string, Cost>();
  for (const row of rows) {
    const key = keyOf(row), same = sums.get(key);
    sums.set(key, same && !row.id ? { ...same, amount: cents(same.amount + row.amount), impressions: both(same.impressions, row.impressions), clicks: both(same.clicks, row.clicks) } : { ...row });
  }
  return [...sums.values()];
}
/** What all of them cost together. Give it rows in one currency. */
export const totalOf = (rows: readonly Pick<Cost, "amount">[]) => cents(rows.reduce((sum, { amount }) => sum + amount, 0));

/** "SEK", however it was written, or null. */
export const currencyIn = (text: unknown): string | null => /^[a-z]{3}$/i.exec(String(text ?? "").trim())?.[0].toUpperCase() ?? null;
/** What to say about an amount that a site does not count. */
export const otherCurrency = (currency: string, site: string) => `the amount is in ${currency}, and this site counts in ${site}. Change it to ${site} first, or let this site count other currencies as well, in its settings.`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A whole number from somebody's program. Null when it was left out. */
function counted(value: unknown, what: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`Give ${what} as a whole number.`);
  return number;
}
/** One row from the API or a form, with the names of `POST /api/v1/spend`. Throws a sentence that says what to change. A row with 0 takes away what was there. */
export function parseCost(input: any, site: CostSite): Cost {
  const given = input && typeof input === "object" && !Array.isArray(input) ? input : null, asked = given?.currency, currency = asked ? currencyIn(asked) : site.currency;
  if (!currency) throw new Error("Give the currency as three letters, such as SEK.");
  if (currency !== site.currency && !site.convert) throw new Error(capital(otherCurrency(currency, site.currency)));
  const { currency: _, ...rest } = given ?? {}, row = parseSpend(given ? rest : input, site);
  return { ...row, currency, impressions: counted(given.impressions, "impressions"), clicks: counted(given.clicks, "clicks") };
}
