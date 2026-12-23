import type { BrowserHit } from "./names.ts";
import { cleanName, hostOf, LONGEST, PROPERTIES, type cleanId, type cleanProps, type Left } from "./privacy.ts";

/**
 * What is wrong with a message of a page, in sentences for whoever is trying it out. It is read from the message alone. What the
 * settings of the site leave out, a full month and a workspace that takes in nothing are never told: anybody can ask from here.
 */
const LEFT: Record<Left, string> = {
  personal: "it can name a person",
  long: `it has more than ${LONGEST} characters`,
  kind: "it is no text, number, true or false",
  many: `${PROPERTIES} properties are the most`,
};
const ID = "looks like an address or a number of a person, or is too long. Send the id from your own database.";

type Cleaned = Pick<ReturnType<typeof cleanProps>, "why">;
export function whyLeft(about: Cleaned, person: Cleaned, user: ReturnType<typeof cleanId>, account: ReturnType<typeof cleanId>): string[] {
  return [...(user.rejected ? [`userId ${ID}`] : []), ...(account.rejected ? [`accountId ${ID}`] : []), ...[about, person].flatMap(({ why }) => [...why ?? []].map(([key, left]) => `The property ${key} is left out: ${LEFT[left]}.`))];
}
export function whyInvalid(hit: BrowserHit): string {
  if (!hostOf(hit.u)) return "The message says no page that it comes from.";
  if (typeof hit.n === "string" && hit.n.startsWith("$") && cleanName(hit.n)) return `${cleanName(hit.n)} is no command. The name of an event cannot start with $.`;
  return "An event needs a name of its own, and not one that looks like the address or the number of a person.";
}

export const whyHost = (host: string) => `${host} is not among the domains of this site.`;

/** How long what happened in an app may wait for a network. */
export const LATE = 48 * 3_600_000;
/** An app has to say more about itself than a page. Phones are not to be told apart by their address, and what is sent again after a lost answer must not count twice. */
export function whyApp({ vid, k, ago = 0 }: BrowserHit, event: boolean): string | null {
  if (typeof vid !== "string" || !/^[A-Za-z0-9-]{16,40}$/.test(vid)) return "An app has to say who is there: vid is an id that it makes itself, of 16 to 40 letters, digits or dashes.";
  if (event && (typeof k !== "string" || !/^[A-Za-z0-9-]{8,40}$/.test(k))) return "An app has to give every event a key of its own, so that one that is sent again counts once: k is 8 to 40 letters, digits or dashes.";
  return typeof ago === "number" && ago >= 0 && ago <= LATE ? null : "Only what happened in the last 48 hours is taken: ago is how many milliseconds have passed since then.";
}

const MOST = 5, ROOM = 1_000;
/** The same as a header: plain letters, with the rest written as in an address. No proxy on the way takes one of any length. */
export function whyHeader(told: string[]): Record<string, string> {
  if (!told.length) return {};
  const text = [...told.slice(0, MOST), ...(told.length > MOST ? [`And ${told.length - MOST} more.`] : [])].join(" ").replace(/[^\x20-\x24\x26-\x7e]+/g, part => encodeURIComponent(part.toWellFormed()));
  return { "x-frondsight-why": text.length > ROOM ? `${text.slice(0, ROOM).replace(/%[^%]{0,2}$/, "")}...` : text };
}
