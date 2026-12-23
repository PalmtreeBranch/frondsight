import { LISTS, type Bot } from "./data.ts";
import { fetchesLists, isFetched, isListed, isListedNow, isSigned } from "./fetched.ts";
import { hasName } from "./names.ts";
import type { Signed } from "./signature.ts";

/**
 * Whether a visit is from the bot that it names. The maker's lists of addresses come first, then the name of the address, then a
 * signature. "none": the maker offers no way that could be tried. "failed": there is one and it did not confirm the visit,
 * which is not the same as a false bot: lists have gaps, and the test that everybody makes when setting this up ends here too.
 */
export type Proof = "list" | "name" | "signature" | "none" | "failed";
export const PROVEN: readonly Proof[] = ["list", "name", "signature"];
/** What a visit says about itself. `address` as `addressIn` gives it, `at` in milliseconds. */
export interface Claim { bot: Bot; address?: string; signed?: Signed; at: number }

/** One of its lists holds for an hour only, so a newer one is asked for before a visit is called unproven. */
const renews = (bot: Bot) => fetchesLists() && !!bot.lists?.some(id => { const list = LISTS[id]; return isFetched(list) && (list.hours ?? 24) <= 1; });

/** What can be said without asking anybody. Undefined: somebody has to be asked, with `prove`. */
export function proveNow({ bot, address, signed }: Claim): Proof | undefined {
  if (address && isListed(bot, address)) return "list";
  if ((address && (bot.dns || renews(bot))) || (signed && bot.keys)) return undefined;
  return bot.lists || bot.dns || bot.keys ? "failed" : "none";
}

/** The other ways, one after the other. It can take a few seconds, so nobody waits for it with an answer. */
export async function prove({ bot, address, signed, at }: Claim): Promise<Proof> {
  if (address && (renews(bot) ? await isListedNow(bot, address) : isListed(bot, address))) return "list";
  if (address && bot.dns && await hasName(address, bot.dns)) return "name";
  const good = signed && bot.keys ? await isSigned(bot, signed, at) : false;
  // Without any keys to check it with, a signature says nothing in either direction.
  return good ? "signature" : good === undefined && !bot.lists && !bot.dns ? "none" : "failed";
}
