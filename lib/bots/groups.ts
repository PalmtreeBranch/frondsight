import { BOTS, CLASSES, KINDS, type Bot, type BotClass, type BotKind } from "./data.ts";
import { botById } from "./known.ts";

/**
 * Bots by one word, in settings, in addresses and in questions: the id of a bot such as "gptbot", or a whole group such as
 * "company:openai", "class:training" or "kind:seo".
 */
/** A company as it stands in an address, such as "common-crawl". */
export const companyId = (company: string) => company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The names of all companies by their ids. */
export const COMPANIES: ReadonlyMap<string, string> = new Map(BOTS.map(bot => [companyId(bot.company), bot.company]));

const groupsOf = (bot: Bot) => [bot.id, `company:${companyId(bot.company)}`, `class:${bot.class}`, ...(bot.kind ? [`kind:${bot.kind}`] : [])];
const all = new Map<string, Set<string>>();
for (const bot of BOTS) for (const word of groupsOf(bot)) all.set(word, (all.get(word) ?? new Set()).add(bot.id));

/** The words that mean something, each once. A bot that is no longer in the list falls out. */
export const wordsIn = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((word): word is string => typeof word === "string" && all.has(word)))].sort() : []);
/** The ids of every bot that one of the words means. */
export const idsOf = (words: readonly string[]): Set<string> => new Set(words.flatMap(word => [...(all.get(word) ?? [])]));
/** What a word means, for people. */
export function nameOf(word: string): string {
  const [what, id] = word.split(":");
  return id === undefined ? botById(word)?.name ?? word : what === "company" ? COMPANIES.get(id) ?? id : what === "class" ? CLASSES[id as BotClass]?.label ?? id : KINDS[id as BotKind] ?? id;
}
