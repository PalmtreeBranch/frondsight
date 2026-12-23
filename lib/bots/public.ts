import { BOTS, CLASSES, LISTS, type Bot, type BotClass, type Fetched, type Written } from "./data.ts";
import { companyId } from "./groups.ts";

/**
 * The list of bots for everybody, without an account: who makes each one, what it is for, how to prove it and how to keep it out.
 * It says no more about a bot than its maker does, and it says so where the name only stands in collections of others. The names
 * that only exist in robots.txt (`ROBOTS_ONLY`) and the makers whose bots come without a name (`UNNAMED`) belong below it.
 */
export { CLASSES, KINDS, ROBOTS_ONLY, UNNAMED } from "./data.ts";

/** The day on which the pages of the makers were read. */
export const BOTS_READ_ON = "2026-12-23";

/** One way to find out that a visit is of this bot, and not of somebody who writes its name. */
export interface BotProof { by: "list" | "name" | "signature"; text: string; /** Where it can be looked up. */ links: string[]; /** What to type, with ADDRESS for the address of the visit. */ command?: string }
export interface KeepOut {
  /** Lines for robots.txt. Null when it has no name that can stand there. */ robots: string | null; robotsText: string;
  /** A line for a server on Nginx, inside a `server` block. Null when there is no name to go by. */ nginx: string | null; nginxText: string;
}
export interface PublicBot extends Pick<Bot, "id" | "company" | "name" | "class" | "kind" | "does" | "agent" | "source"> {
  companyId: string; /** What to look for in a user agent. */ names: string[]; /** What else there is to know. */ notes: string[];
  /** The surest way first. Empty: anybody can send this name. */ proofs: BotProof[]; keepOut: KeepOut;
}

const either = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`);

function proofsOf({ company, lists = [], dns, dnsDocumented, keys }: Bot): BotProof[] {
  const all = lists.map(id => LISTS[id]), proofs: BotProof[] = [];
  const kept = all.filter((list): list is Fetched => "url" in list), read = all.filter((list): list is Written => "from" in list && list.basis === "operator page");
  if (kept.length) proofs.push({ by: "list", text: `${company} publishes the addresses that it comes from${kept.length > 1 ? ", in more than one list" : ""}.`, links: kept.map(list => list.url) });
  else if (read.length) proofs.push({ by: "list", text: `${company} names the addresses that it comes from on a page.`, links: read.map(list => list.from) });
  else if (all.length) proofs.push({ by: "list", text: `${company} publishes no list of addresses. We compare with those that are registered to ${company} at ARIN, RIPE NCC and APNIC.`, links: [] });
  if (dns) proofs.push({ by: "name", links: [], command: "host ADDRESS", text: `The address has a name that ends in ${either(dns)}, and that name leads back to the address.${dnsDocumented === false ? ` ${company} does not promise that, but it was so when we looked.` : ""}` });
  if (keys) proofs.push({ by: "signature", text: `Its requests can${proofs.length ? " also" : ""} carry a signature, which has to fit these public keys.`, links: [keys] });
  return proofs;
}

/** What may stand behind User-agent in robots.txt: a word without a version. By its standard (RFC 9309) that word is a part of the user agent. */
const TOKEN = /^[A-Za-z0-9_-]+$/;

function keepOutOf({ match, note, class: kind }: Bot): KeepOut {
  const tokens = match.filter(name => TOKEN.test(name));
  return {
    robots: tokens.length ? `${tokens.map(name => `User-agent: ${name}`).join("\n")}\nDisallow: /` : null,
    robotsText: !tokens.length ? "It has no name that can stand in robots.txt." : `robots.txt is a request, and it is up to the bot to follow it.${note?.includes("robots.txt") ? ` ${note}` : kind === "answer" ? " Some that open a page because a person asked do not." : ""}`,
    nginx: match.length ? `if ($http_user_agent ~* "${match.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}") { return 403; }` : null,
    nginxText: match.length ? "The server can refuse the name, whatever the bot thinks of robots.txt. That does not stop a bot that gives itself another name." : "The server cannot tell it by its name, because it has the user agent of a browser.",
  };
}

export const PUBLIC_BOTS: readonly PublicBot[] = BOTS.map(bot => {
  const { id, company, name, class: kind, kind: does, match, note, official, agentOfficial } = bot, proofs = proofsOf(bot);
  return {
    id, company, companyId: companyId(company), name, class: kind, kind: does, does: bot.does, agent: bot.agent, source: bot.source, names: match, proofs, keepOut: keepOutOf(bot),
    notes: [
      ...(note ? [note] : []), ...(proofs.length ? [] : ["There is no way to prove it: anybody can send this name."]),
      ...(official === false ? [`We found the name on no page of ${company}. It comes from public collections of user agents.`] : agentOfficial === false ? ["The name is on a page of its maker. The full user agent comes from public collections."] : []),
    ],
  };
});

const byId = new Map(PUBLIC_BOTS.map(bot => [bot.id, bot]));
/** The bot of a page such as /bots/gptbot. */
export const publicBot = (id: string): PublicBot | undefined => byId.get(id);
/** How many come for each reason, for the tabs above the list. */
export const PUBLIC_COUNTS = Object.fromEntries((Object.keys(CLASSES) as BotClass[]).map(kind => [kind, BOTS.filter(bot => bot.class === kind).length])) as Record<BotClass, number>;
