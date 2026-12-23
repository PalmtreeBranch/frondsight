import { BOTS, type Bot } from "./data.ts";

/**
 * Finds the bot behind a user agent. Nearly everybody who comes is a person, so saying no has to cost next to nothing: the text
 * is gone through once, and names are only compared where it has the last four letters of one. Nothing in here keeps what it
 * was given.
 */
const LONGEST = 2_000;
const small = (code: number) => (code >= 65 && code <= 90 ? code + 32 : code);
/** Four letters, without regard to case, in one number. Other signs can fall together, which costs a comparison and changes nothing. */
const push = (four: number, code: number) => (four << 8) | ((code | 32) & 255), slot = (four: number) => Math.imul(four, 0x9e3779b1) >>> 20;
interface Name { name: string; at: number }
class Names {
  private readonly ends = new Uint8Array(4_096);
  private readonly names = new Map<number, Name[]>();
  constructor(all: Name[]) {
    for (const { name, at } of all) {
      let four = 0;
      for (let i = name.length - 4; i < name.length; i++) four = push(four, name.charCodeAt(i));
      this.ends[slot(four)] = 1;
      this.names.set(four, [...(this.names.get(four) ?? []), { name, at }]);
    }
  }
  /** The place in the list of the first name that stands in the text, or -1. With `any`, that of any name. */
  find(text: string, length: number, any = false): number {
    let four = 0, first = Infinity;
    for (let i = 0; i < length; i++) {
      four = push(four, text.charCodeAt(i));
      if (this.ends[slot(four)] === 0) continue;
      const some = this.names.get(four);
      if (some) for (const { name, at } of some) if (at < first && stands(text, i + 1 - name.length, name)) { if (any) return at; first = at; }
    }
    return first === Infinity ? -1 : first;
  }
}
function stands(text: string, from: number, name: string): boolean {
  if (from < 0) return false;
  for (let i = 0; i < name.length; i++) if (small(text.charCodeAt(from + i)) !== name.charCodeAt(i)) return false;
  return true;
}
const all = BOTS.flatMap((bot, at) => bot.match.map(part => ({ name: part.toLowerCase(), at }))), agents = new Names(all);
/** Some programs write "\/" into JSON for "/". */
const lines = new Names(all.flatMap(({ name, at }) => (name.includes("/") ? [{ name, at }, { name: name.replaceAll("/", "\\/"), at }] : [{ name, at }])));

/** The bot that names itself in this user agent. Of several names in it, the one that stands first in the list counts. */
export const findBot = (userAgent: string | null | undefined): Bot | undefined => (userAgent ? BOTS[agents.find(userAgent, Math.min(userAgent.length, LONGEST))] : undefined);
export const isKnownBot = (userAgent: string | null | undefined): boolean => findBot(userAgent) !== undefined;

const byId = new Map(BOTS.map(bot => [bot.id, bot]));
export const botById = (id: string): Bot | undefined => byId.get(id);

const signedOnly = BOTS.filter(bot => !bot.match.length && bot.keys).map(bot => ({ bot, host: new URL(bot.keys!).host }));
/**
 * The bot that only its signature shows: it comes with the user agent of a browser, and names whose keys to look at. The header
 * is a plain text, a dictionary or the full address of the keys, so what counts is the host. Anybody can write it, and only a
 * signature that holds makes a bot of whoever sent it.
 */
export function findSigned(signatureAgent: string | null | undefined): Bot | undefined {
  if (!signatureAgent) return undefined;
  const hosts = [...signatureAgent.slice(0, 500).matchAll(/"https:\/\/([a-z0-9.-]{1,253})(?=[":/])/gi)].map(match => match[1].toLowerCase());
  return signedOnly.find(({ host }) => hosts.includes(host))?.bot;
}

/** Whether a line of a log can be about a bot at all. The lines of people are thrown away after this look, before anybody reads what is in them. */
export const mayNameBot = (line: string): boolean => lines.find(line, line.length, true) >= 0 || signedOnly.some(({ host }) => line.includes(host));
