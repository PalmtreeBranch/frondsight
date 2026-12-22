/** What a change to the mapping means for the rows that were read before it. Runs in the browser too, so the form can say it first. */
import { idColumns, type AccountStream, type EventStream, type Mapping } from "./mapping.ts";

export interface Difference {
  /** Lines that are no longer there. */
  gone: string[];
  /** Read again from the start, so old rows follow the new line. */
  again: string[];
  /** Read other rows than before. What they brought has to go first, or it would stand next to the new rows. */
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
const byName = <T extends { name: string }>(list?: T[]) => new Map((list ?? []).map(stream => [stream.name, stream]));
const rowsOf = (stream: AccountStream | EventStream) => ({ table: stream.table, id: idColumns(stream), where: stream.where });

/** Every property the lines of a mapping give an account. */
export const givenKeys = (mapping: Mapping) => (mapping.accounts ?? []).flatMap(stream => Object.keys(stream.props ?? {}));

export function compare(before: Mapping, after: Mapping): Difference {
  const old = { ...Object.fromEntries(byName<AccountStream | EventStream>(before.accounts)), ...Object.fromEntries(byName<AccountStream | EventStream>(before.events)) };
  const accounts = byName(after.accounts), events = byName(after.events), difference: Difference = { gone: [], again: [], other: [], props: [], stale: [] };
  for (const [name, stream] of Object.entries(old)) {
    const next = "time" in stream ? events.get(name) : accounts.get(name);
    if (!next) difference.gone.push(name);
    else if ("time" in stream && !same(rowsOf(stream), rowsOf(next))) difference.other.push(name);
    else if (!same(stream, next)) difference.again.push(name);
  }
  const given = new Set(givenKeys(after)), left = (still: boolean) => [...new Set((before.accounts ?? []).filter(stream => accounts.has(stream.name) === still).flatMap(stream => Object.keys(stream.props ?? {})))].filter(key => !given.has(key));
  difference.props = left(true); difference.stale = left(false).filter(key => !difference.props.includes(key));
  return difference;
}
