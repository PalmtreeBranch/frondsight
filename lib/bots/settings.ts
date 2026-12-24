import { one } from "../core/db.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import type { Bot } from "./data.ts";
import { idsOf, wordsIn } from "./groups.ts";

/** What a site wants to know about bots. It stands in the column `bots` of the site. */
export interface BotSettings {
  /** What is not counted from now on, in the words of lib/bots/groups.ts. */
  off: string[];
  /** Only what is proven is counted. The visit that people make to test the connection is not, so it is not kept then. */
  proven: boolean;
  /** The page and its place in the menu are not shown. What comes is counted all the same. */
  hidden: boolean;
  /** What the page does not show, in the same words as `off`. It is counted all the same, and takes its room in the month. */
  unseen: string[];
}
const read = (value: unknown): BotSettings => { const found = (value ?? {}) as Partial<Record<keyof BotSettings, unknown>>; return { off: wordsIn(found.off), proven: found.proven === true, hidden: found.hidden === true, unseen: wordsIn(found.unseen) }; };

export const botSettings = (site: Pick<Site, "id"> & { bots?: unknown }): BotSettings => read(site.bots);
/** Whoever calls this has checked that the person may change settings (`manage`). What is left out stays as it was. */
export async function saveBotSettings(siteId: string, change: Partial<BotSettings>): Promise<BotSettings> {
  const next = read(change), given = (Object.keys(next) as (keyof BotSettings)[]).filter(key => change[key] !== undefined);
  const site = await one<{ bots: unknown }>("update frondsight.sites set bots = bots || $2::jsonb where id = $1 returning bots", [siteId, JSON.stringify(Object.fromEntries(given.map(key => [key, next[key]])))]);
  forgetSite(siteId);
  if (!site) throw new Error("This site no longer exists.");
  return read(site.bots);
}
/** Whether a site does not want to count this bot. */
export function leavesOut({ off }: BotSettings): (bot: Bot) => boolean {
  const ids = idsOf(off);
  return bot => ids.has(bot.id);
}
