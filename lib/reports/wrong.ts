/** What a program asked that cannot be answered, in one sentence for a person and one word for the program. These words never change again. */
export type Word = "unknown_argument" | "twice" | "missing" | "wrong_value" | "not_json" | "too_slow" | "no_right" | "full" | "needs_you" | "switched_off" | "unknown_name" | "not_found" | "taken" | "too_large" | "locked" | "busy" | "our_fault";
const STATUS: Partial<Record<Word, number>> = { no_right: 403, locked: 402, full: 403, needs_you: 403, switched_off: 403, unknown_name: 404, not_found: 404, taken: 409, too_large: 413, our_fault: 500, busy: 503 };

export class Wrong extends Error {
  readonly word: Word; readonly status: number; /** The setting or the field that it is about. */ readonly field?: string; /** What could have stood there. */ readonly known?: readonly unknown[];
  constructor(word: Word, message: string, { field, known }: { field?: string; known?: readonly unknown[] } = {}) { super(message); this.word = word; this.status = STATUS[word] ?? 400; this.field = field; this.known = known; }
}
/** Pages and routes each have a copy of this file, so `instanceof` knows only half of them. */
export const isWrong = (error: unknown): error is Wrong => error instanceof Error && typeof (error as Partial<Wrong>).word === "string" && typeof (error as Partial<Wrong>).status === "number";

/** How many letters are wrong, missing, added or swapped. */
function apart(a: string, b: string): number {
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? before[j - 2] + 1 : Infinity);
    before = last; last = row;
  }
  return last[b.length];
}
const bare = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The name that was meant, when one is near enough to say so. */
export function meant(name: string, known: readonly string[]): string | undefined {
  const asked = bare(name.slice(0, 80)); if (!asked) return undefined;
  const [best] = known.map(one => ({ one, off: apart(asked, bare(one)) })).sort((a, b) => a.off - b.off);
  return best && best.off <= Math.min(3, Math.floor(Math.max(asked.length, 3) / 3)) ? best.one : undefined;
}
/** For a sentence that ends with what was meant. */
export const didYouMean = (name: string, known: readonly string[]): string => { const one = meant(name, known); return one ? ` Did you mean ${JSON.stringify(one)}?` : ""; };
/** How a name that somebody sent is said back to them. */
export const quoted = (name: unknown): string => JSON.stringify(String(name).slice(0, 80));
