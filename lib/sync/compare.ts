/** What a change to the mapping means for the rows that were read before it. Runs in the browser too, so the form can say it first. */
import { idColumns, linesOf, type Line, type Mapping, type SubscriptionStream } from "./mapping.ts";
import { intervalIn, statusIn } from "./worth.ts";

export interface Difference {
  /** Lines that are no longer there. */
  gone: string[];
  /** Read again from the start, so old rows follow the new line. */
  again: string[];
  /** Read other rows than before, or in another way. What they brought has to go first, or it would stand next to the new rows. */
  other: string[];
  /** Properties that no line gives an account any more. */
  props: string[];
  /** The same, from lines that are gone. They stay as they were last read, unless what those lines brought is removed too. */
  stale: string[];
}

/** Postgres keeps the keys of an object in its own order, so the order says nothing. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b || (a === undefined && b === null) || (a === null && b === undefined)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => same((a as any)[key], (b as any)[key]));
};
const rowsOf = ({ stream }: Line) => ({ table: stream.table, id: idColumns(stream), where: stream.where });

type Said = string | { column: string; means?: Record<string, string> } | undefined;
/** Another column, or a word that was understood before and now means something else. A word that nobody could place until now changes nothing that is stored. */
function turned(a: Said, b: Said, means: (word: string, own?: Record<string, any>) => string | undefined): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a.column !== b.column) return !same(a, b);
  return Object.keys({ ...a.means, ...b.means }).some(word => { const before = means(word, a.means); return before !== undefined && before !== means(word, b.means); });
}

/**
 * Whether what every subscription was worth has to be worked out anew. A table only knows the price of today, so a new price
 * that was noticed since is lost with that. It is only done when what is stored could be wrong. A price that somebody wrote
 * down and changes later counts from that day on.
 */
function reworked(a: SubscriptionStream, b: SubscriptionStream): boolean {
  const written = typeof a.amount === "number" && typeof b.amount === "number";
  return (["started", "paid_from", "trial_ends", "quantity", "currency", "stripe_subscription"] as const).some(key => !same(a[key], b[key])) || (!written && a.amount !== b.amount) || (["canceled", "ends", "ended"] as const).some(key => a[key] && a[key] !== b[key])
    || (a.divide_by ?? 1) !== (b.divide_by ?? 1) || !a.prices !== !b.prices || (!!a.plans && !!b.plans && !same(a.plans, b.plans)) || turned(a.status, b.status, statusIn) || turned(a.interval, b.interval, intervalIn);
}

/** Every property the lines of a mapping give an account. */
export const givenKeys = (mapping: Mapping) => (mapping.accounts ?? []).flatMap(stream => Object.keys(stream.props ?? {}));

export function compare(before: Mapping, after: Mapping): Difference {
  const lines = new Map(linesOf(after).map(line => [line.stream.name, line])), accounts = new Set((after.accounts ?? []).map(stream => stream.name)), difference: Difference = { gone: [], again: [], other: [], props: [], stale: [] };
  for (const line of linesOf(before)) {
    const { name } = line.stream, next = lines.get(name);
    if (next?.kind !== line.kind) difference.gone.push(name);
    // An account is the same one, whichever rows speak of it.
    else if (line.kind !== "accounts" && (!same(rowsOf(line), rowsOf(next)) || (line.kind === "subscriptions" && reworked(line.stream, next.stream as SubscriptionStream)))) difference.other.push(name);
    else if (!same(line.stream, next.stream)) difference.again.push(name);
  }
  const given = new Set(givenKeys(after)), left = (still: boolean) => [...new Set((before.accounts ?? []).filter(stream => accounts.has(stream.name) === still).flatMap(stream => Object.keys(stream.props ?? {})))].filter(key => !given.has(key));
  difference.props = left(true); difference.stale = left(false).filter(key => !difference.props.includes(key));
  return difference;
}
