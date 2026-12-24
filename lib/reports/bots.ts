import { nameOf, wordsIn } from "../bots/groups.ts";
import { botSettings, saveBotSettings, type BotSettings } from "../bots/settings.ts";
import { object } from "./args.ts";
import type { Change } from "./types.ts";
import { quoted, Wrong } from "./wrong.ts";

/** What a site counts of the bots, and what of that its page shows, as Settings, Bots has it. */
const WORDS = 'the id of a bot such as "gptbot", "company:openai", "class:training" or "kind:seo"';
const list = (description: string) => ({ type: "array", items: { type: "string" }, description }), either = (description: string) => ({ type: "boolean", description });
function words(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(word => typeof word !== "string")) throw new Wrong("wrong_value", `${field} must be a list of texts: ${WORDS}.`, { field });
  const asked = value.map(word => word.trim().toLowerCase()), unknown = asked.find(word => !wordsIn([word]).length);
  if (unknown !== undefined) throw new Wrong("wrong_value", `No bot, company or purpose goes by ${quoted(unknown)}. Write ${WORDS}.`, { field });
  return wordsIn(asked);
}
const flag = (value: unknown, field: string): boolean => { if (typeof value !== "boolean") throw new Wrong("wrong_value", `${field} must be true or false.`, { field }); return value; };

export const botChanges: Change[] = [
  {
    name: "save_bots", title: "Change what is counted of bots", right: "manage",
    input: object({
      off: list(`What is not counted from now on, as the whole list: ${WORDS}. Take the list that get_bots has under settings, and change it. An empty list counts everything.`), proven: either("Count only visits that are confirmed by address, name or signature."),
      unseen: list("What is counted and not shown on the page Bots, in the same words and also as the whole list."), hidden: either("Hide the page Bots and its place in the menu. Counting goes on."),
    }),
    description: "Changes which visits of bots are counted, and what the page Bots shows. What you leave out stays as it is. A visit that was not counted cannot be brought back, so try it with dry first: the answer says what would be different.",
    async run(site, args, _by, { dry }) {
      const now = botSettings(site), change: Partial<BotSettings> = {
        ...(args.off !== undefined ? { off: words(args.off, "off") } : {}), ...(args.unseen !== undefined ? { unseen: words(args.unseen, "unseen") } : {}),
        ...(args.proven !== undefined ? { proven: flag(args.proven, "proven") } : {}), ...(args.hidden !== undefined ? { hidden: flag(args.hidden, "hidden") } : {}),
      };
      if (!Object.keys(change).length) throw new Wrong("missing", "Give at least one of off, proven, unseen and hidden.");
      const next = dry ? { ...now, ...change } : await saveBotSettings(site.id, change), fresh = next.off.filter(word => !now.off.includes(word)), again = now.off.filter(word => !next.off.includes(word));
      return { settings: next, ...(fresh.length ? { noLongerCounted: fresh.map(nameOf) } : {}), ...(again.length ? { countedAgain: again.map(nameOf) } : {}), ...(dry ? { dry: true } : {}) };
    },
  },
];
