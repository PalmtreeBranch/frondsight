import { addTo, sameAs, tidy } from "./clean.ts";
import { linesOf, type Opened, type Step } from "./files.ts";
import { COUNTS, joined, KINDS, shares, type Counts, type Days, type Kind, type Line } from "./rows.ts";
import { crc32 } from "./zip.ts";

/** What a day had of one list, equal lines already added up. */
export interface Group { day: string; kind: Kind; lines: Line[] }
/** How many lines wait for others of their day. An export is sorted by days, so this is far more than one day has. */
const HELD = 50_000;

/** Tidies lines and adds up those that became equal. A day of a list comes in one group, unless the file jumps back and forth between days. */
export async function* gather(steps: AsyncIterable<Step>, most = HELD): AsyncGenerator<Omit<Step, "lines"> & { groups: Group[] }> {
  const open = new Map<string, Map<string, Line>>();
  let held = 0, last: Omit<Step, "lines"> = { done: 0, all: 0, bad: 0, problems: [] };
  const letGo = (until: number): Group[] => {
    const groups: Group[] = [];
    for (const [key, lines] of open) {
      if (held <= until) break;
      open.delete(key); held -= lines.size;
      const [{ day, kind }] = lines.values();
      groups.push({ day, kind, lines: [...lines.values()] });
    }
    return groups;
  };
  for await (const { lines, ...step } of steps) {
    for (const given of lines) {
      const line = tidy(given);
      if (!line) continue;
      const key = `${line.kind} ${line.day}`, same = sameAs(line);
      let group = open.get(key);
      if (!group) open.set(key, group = new Map());
      const there = group.get(same);
      if (there) addTo(there, line); else { group.set(same, line); held++; }
    }
    last = step;
    yield { ...step, groups: held > most ? letGo(most / 2) : [] };
  }
  yield { ...last, groups: letGo(0) };
}

/** What a list is called by where it is shown before it is stored: a page, or the host or the tag that somebody came with. */
const called = ({ kind, value, utm_source }: Line): string | null => value ?? (kind === "source" ? utm_source ?? "Direct" : null);
export type Largest = [name: string, visitors: number][];
const FEW = 5, NAMES = 20_000;
/** Adds up names, of which a file can have any number. When there are too many of them the small half goes, because only the largest ones are of interest. */
export function largestOf(): { add(lines: Line[]): void; few(): Largest } {
  let sums = new Map<string, number>();
  const sorted = () => [...sums].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
  return {
    add(lines) { for (const line of lines) { const name = line.rest ? null : called(line); if (name) sums.set(name, (sums.get(name) ?? 0) + (line.visitors ?? 0)); } if (sums.size > NAMES) sums = new Map(sorted().slice(0, NAMES / 2)); },
    few: () => sorted().slice(0, FEW),
  };
}

/** One day before anything is stored. `rows` is how much room it takes up. */
export type DayLook = [day: string, visitors: number, visits: number, pageviews: number, rows: number];
export interface Look {
  /** What a file or a service has, from its first day to its last. `missing` are the lists that it does not have. */
  first: string; last: string; days: DayLook[]; sums: Pick<Counts, "visitors" | "visits" | "pageviews">; lists: Kind[]; missing: Kind[];
  /** The five largest sources and pages with their visitors, so that somebody sees whether it is the right one. Google Analytics has none, because there they would cost questions. */
  largest: { source: Largest; page: Largest };
  /** The days it speaks for. Where nothing was counted for a week or longer, another import may have something. */
  stretches: Days;
  /** Days with more rows than there is room for in a day, and how many of each kind they keep. */
  crowded: Record<string, number[]>;
  /** Rows that could not be read, with the first few of them in words, and days with lists but without a total. */
  bad: number; problems: string[]; without: number;
  /** Tells whether it is the same file as before, so that an upload that broke off goes on where it was. */
  mark: string;
  /** From a service that is asked with a key: what the website is called there, the time zone that its days are counted in, about how many minutes it takes, and what has to be said about it. With `about`, `rows` is only a guess, so nothing is left out for want of room before it is read. */
  name?: string; timezone?: string; minutes?: number; notes?: string[]; about?: true;
}
/** From this many days without anything on, a hole is one. */
const HOLE = 7;

/** Counts what comes in, whoever reads it: files here, and a service in `DayLook`s that it made itself. */
export function lookOf(days: DayLook[], more: Omit<Look, "first" | "last" | "days" | "sums" | "stretches" | "missing">): Look {
  const sorted = days.filter(([, ...counts]) => counts.slice(0, 3).some(n => n > 0)).sort((a, b) => (a[0] < b[0] ? -1 : 1)), sum = (at: 1 | 2 | 3) => sorted.reduce((all, day) => all + day[at], 0);
  if (!sorted.length) throw new Error("There is nothing in it that was counted.");
  return { ...more, first: sorted[0][0], last: sorted.at(-1)![0], days: sorted, sums: { visitors: sum(1), visits: sum(2), pageviews: sum(3) }, stretches: joined(sorted.map(([day]) => [day, day]), HOLE - 1), missing: KINDS.filter(kind => !more.lists.includes(kind)) };
}

/** Reads everything once and stores nothing. `onStep` hears how far it is. */
export async function lookThrough(opened: Opened, onStep?: (done: number, all: number) => void): Promise<Look> {
  const totals = new Map<string, Counts>(), rows = new Map<string, number[]>(), marks = new Map<string, string>();
  const marked: Opened = { ...opened, parts: opened.parts.map(part => ({ ...part, bytes: async function* () { let sum = 0; for await (const chunk of part.bytes()) { sum = crc32(chunk, sum); yield chunk; } marks.set(part.name, `${part.size}.${sum}`); } })) };
  const sources = largestOf(), pages = largestOf();
  let bad = 0, problems: string[] = [];
  for await (const step of gather(linesOf(marked))) {
    for (const { day, kind, lines } of step.groups) {
      let counts = rows.get(day);
      if (!counts) rows.set(day, counts = KINDS.map(() => 0));
      counts[KINDS.indexOf(kind)] += lines.length;
      if (kind === "source") sources.add(lines); else if (kind === "page") pages.add(lines);
      if (kind === "all") for (const line of lines) { const sum = totals.get(day) ?? totals.set(day, Object.fromEntries(COUNTS.map(name => [name, 0])) as Counts).get(day)!; for (const name of COUNTS) sum[name] += line[name] ?? 0; }
    }
    ({ bad, problems } = step);
    onStep?.(step.done, step.all);
  }
  if (!totals.size && rows.size) throw new Error('There are no totals in this file. Every day needs a row with the list "total".');
  const crowded: Record<string, number[]> = {}, lists = new Set<Kind>();
  const days = [...totals].map(([day, { visitors, visits, pageviews }]): DayLook => {
    const counts = rows.get(day)!, kept = shares(counts);
    counts.forEach((n, i) => { if (n) lists.add(KINDS[i]); });
    if (kept.some((n, i) => n < counts[i])) crowded[day] = kept;
    return [day, visitors, visits, pageviews, kept.reduce((sum, n) => sum + n, 0)];
  });
  const text = [...marks.values()].sort().join(" ");
  return lookOf(days, { lists: KINDS.filter(kind => lists.has(kind)), crowded, bad, problems, largest: { source: sources.few(), page: pages.few() }, without: rows.size - totals.size, mark: `1.${opened.size}.${crc32(new TextEncoder().encode(text)).toString(16)}` });
}
