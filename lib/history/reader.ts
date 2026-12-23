import { callOut, OutsideProblem, type Answer, type Call } from "../core/outside.ts";
import type { Look } from "./look.ts";
import { SOURCES, type Days, type Kind, type Line, type Source } from "./rows.ts";

/**
 * What every reader has in common that asks another tool with the customer's own key. It asks for a while, gives back what it
 * heard and where it goes on from, and never touches the database. The key is with the customer's own account over there, so it
 * can end at any moment, and so can the patience of the service.
 */
export interface Given { /** What somebody pasted. */ key: string; /** The website, or the property at Google, when the key is good for several. */ website?: string }
export interface Choice { id: string; name: string }
export interface Asking {
  /** The time zone of the site. */ timezone: string; now: Date; signal?: AbortSignal;
  /** Lives for one round, for what is good for an hour, and is written down nowhere. */ memory: Map<string, unknown>;
}
export interface Reading extends Asking {
  /** The days that are wanted. They can become fewer on the way. */ days: Days;
  /** What the last answer gave back, and nothing at the beginning. */ cursor: unknown;
  /** After this moment of `performance.now()` nothing new is asked, and what is there is given back. */ until?: number;
}
export interface Read {
  lines: Line[]; /** Without it, everything has been read. */ cursor?: unknown;
  /** How far it is, in any measure of its own. */ done: number; of: number;
  /** What the page has to say about this import. */ notes?: string[]; /** Lists that turned out to be of no use. */ drop?: Kind[];
  /** From this day on everything is there, except the lists in `open`. */ whole?: string; open?: Kind[];
  /** Days that were completed just now. */ full?: [first: string, last: string];
}
export interface Reader {
  /** Takes the few things that are needed out of what was typed, as one text to be sealed. Throws a sentence when it is no key. */
  keyOf(given: Given): string;
  /** Whether the key is good for several websites, and nobody has said which one. */
  isOpen(key: string): boolean;
  /** What it is good for, to choose from. */
  choices(key: string, at: Asking): Promise<Choice[]>;
  /** The mark that `look` gives, to see whether a new key is for the same website. */
  markOf(key: string, at: Asking): Promise<string>;
  /** Asks what there is, and stores nothing. */
  look(key: string, at: Asking): Promise<Look>;
  next(key: string, at: Reading): Promise<Read>;
}

/** Why a reader stops. With `minutes` it goes on by itself after that, longer each time when it `grows`. Without them somebody has to do something first. No text means that nothing is wrong and it only has to be patient. */
export class Pause extends Error {
  readonly minutes: number | null; readonly grows: boolean;
  constructor(text: string, minutes: number | null = null, grows = false) { super(text); this.name = "Pause"; this.minutes = minutes; this.grows = grows; }
}
/** Pages and routes each have a copy of this file, so `instanceof` knows only half of them. */
export const isPause = (error: unknown): error is Pause => (error as { name?: unknown } | null | undefined)?.name === "Pause";
/** What a page can show when a reader has to stop. In the background it would go on by itself, but here somebody waits. */
export function plainly(error: unknown, source: Source): Error {
  if (!isPause(error)) return error as Error;
  const again = error.minutes === null ? "" : error.minutes > 30 ? " Try again in an hour or so." : " Try again in a few minutes.";
  return new Error(error.message ? `${error.message}${again}` : `${SOURCES[source]} wants us to wait a little before we ask more. Try again in a minute.`);
}

/** One call to an address that stands in our own code. Whatever goes wrong on the way passes by itself. */
export async function askOutside(who: string, address: string, hosts: readonly string[], call: Omit<Call, "ours" | "hosts">): Promise<Answer> {
  try { return await callOut(address, { timeout: 15_000, ...call, ours: true, hosts }); }
  catch (error) { if (!(error instanceof OutsideProblem)) throw error; throw new Pause(error.why === "large" ? `${who} sent more than can be read at once.` : `${who} does not answer right now.`, 3, true); }
}
/** The answer as an object, because a service that is being repaired sends a page for people. */
export function objectIn(who: string, answer: Answer): Record<string, any> {
  let said: unknown;
  try { said = answer.json(); } catch { /* said below */ }
  if (!said || typeof said !== "object" || Array.isArray(said)) throw new Pause(`${who} answered with something that cannot be read.`, 10, true);
  return said;
}
/** Words out of an answer for the page. An address of a person or a key in them has no business there. */
export const wordsOf = (text: unknown): string => (typeof text === "string" ? text.replace(/\s+/g, " ").replace(/\S*@\S*/g, "…").replace(/\b(?:dft?|sk|rk|ya29)[_.][\w.-]{6,}/g, "…").trim().slice(0, 200) : "");
/** A number out of an answer, which can come as a text. Everything else is 0. */
export const countOf = (value: unknown): number => { const n = typeof value === "string" && value.trim() ? Number(value) : value; return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 1e12) : 0; };
export const listIn = (value: unknown): any[] => (Array.isArray(value) ? value : []);
