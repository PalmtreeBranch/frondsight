/** Answers and messages from outside can be anything at all, so nothing in them is taken for granted. */
export function dig(value: unknown, ...names: (string | number)[]): unknown {
  let at = value;
  for (const name of names) at = at && typeof at === "object" && Object.hasOwn(at, name) ? (at as Record<string | number, unknown>)[name] : undefined;
  return at;
}
export const text = (value: unknown, ...names: (string | number)[]): string => { const found = dig(value, ...names); return typeof found === "string" ? found : typeof found === "number" ? String(found) : ""; };
export const list = (value: unknown, ...names: (string | number)[]): unknown[] => { const found = dig(value, ...names); return Array.isArray(found) ? found : []; };

/** A service that we ask answered, and does not want to be asked. Whoever hears this stops for a day. */
export class Refused extends Error {
  readonly refused = true;
}
export const isRefused = (error: unknown): boolean => (error as { refused?: unknown } | null)?.refused === true;

/** What a search found, before a site decides whether it wants it. Only the headline may be kept. */
export interface Hit { at: Date | null; link: string; title: string; /** What somebody reads there, to show it once. */ says: string; /** All of it with its links, to look for words in. */ words: string }
/** One post, asked for by its address. `closed` is one that only somebody who is signed in over there may see. */
export type Look = { state: "there"; link: string; at: Date | null; title: string; words: string } | { state: "gone" } | { state: "closed" };
