import { one } from "../core/db.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { BOTS, CLASSES, KINDS, type Bot } from "./data.ts";
import { botById } from "./known.ts";

/** What a site wants to know about bots. It stands in the column `bots` of the site. */
export interface BotSettings {
  /** What is not counted from now on: ids of bots such as "gptbot", or a whole group: "company:openai", "class:training", "kind:seo". */
  off: string[];
  /** Only what is proven is counted. The visit that people make to test the connection is not, so it does not arrive then. */
  proven: boolean;
  /** The page and its place in the menu are not shown. What comes is counted all the same. */
  hidden: boolean;
}

/** A company as it stands in an address, such as "common-crawl". */
export const companyId = (company: string) => company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const COMPANIES: ReadonlyMap<string, string> = new Map(BOTS.map(bot => [companyId(bot.company), bot.company]));

const isGroup = (word: string) => { const [what, id] = word.split(":"); return what === "company" ? COMPANIES.has(id) : what === "class" ? Object.hasOwn(CLASSES, id) : what === "kind" && Object.hasOwn(KINDS, id); };
/** The words that mean something, each once. A bot that is no longer in the list falls out. */
const cleaned = (off: unknown): string[] => (Array.isArray(off) ? [...new Set(off.filter((word): word is string => typeof word === "string" && (!!botById(word) || isGroup(word))))].sort() : []);
const settingsIn = (value: unknown): BotSettings => { const found = (value ?? {}) as Partial<Record<keyof BotSettings, unknown>>; return { off: cleaned(found.off), proven: found.proven === true, hidden: found.hidden === true }; };

export const botSettings = (site: Pick<Site, "id"> & { bots?: unknown }): BotSettings => settingsIn(site.bots);
/** Whoever calls this has checked that the person may change settings (`manage`). What is left out stays as it was. */
export async function saveBotSettings(siteId: string, change: Partial<BotSettings>): Promise<BotSettings> {
  const next = settingsIn({ ...change, ...(change.off ? { off: cleaned(change.off) } : {}) }), only = Object.fromEntries(Object.keys(change).filter(key => key in next && change[key as keyof BotSettings] !== undefined).map(key => [key, next[key as keyof BotSettings]]));
  const site = await one<{ bots: unknown }>("update frondsight.sites set bots = bots || $2::jsonb where id = $1 returning bots", [siteId, JSON.stringify(only)]);
  forgetSite(siteId);
  if (!site) throw new Error("This site no longer exists.");
  return settingsIn(site.bots);
}
/** Whether a site does not want to count this bot. */
export function leavesOut(settings: BotSettings): (bot: Bot) => boolean {
  if (!settings.off.length) return () => false;
  const off = new Set(settings.off);
  return bot => off.has(bot.id) || off.has(`company:${companyId(bot.company)}`) || off.has(`class:${bot.class}`) || (!!bot.kind && off.has(`kind:${bot.kind}`));
}
