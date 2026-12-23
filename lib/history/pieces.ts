import { TAGS } from "../links.ts";
import { addTo, rowFor, type Place } from "./clean.ts";
import { rowsIn, rowText } from "./csv.ts";
import { linesOf, type Opened } from "./files.ts";
import { gather, type Group, type Look } from "./look.ts";
import { COLUMNS, COUNTS, each, isDay, KINDS, LISTS, listOf, type Days, type Line } from "./rows.ts";

/** A piece is a small file of the same form as the template, so a server takes in only one kind of text. */
const HEAD = [...COLUMNS, "channel", "rest"], FIRST = rowText(HEAD);
/** Servers in front of FrondSight, and Next.js itself, often refuse more than a megabyte at once. */
const LONGEST = 900_000, MOST_ROWS = 8_000;

/** An address goes through the guard twice, and what was written as %25 has to come out as % both times. */
const again = (path: string) => path.replace(/[%?#]/g, encodeURIComponent);
const lineText = (line: Line): string => rowText([
  line.day, listOf[line.kind], line.value && (line.kind === "page" || line.kind === "entry" || line.kind === "exit") ? again(line.value) : line.value, ...TAGS.map(tag => line[tag]),
  ...COUNTS.map(name => line[name] || ""), line.channel, line.rest ? 1 : "",
]);
const sizeOf = (text: string) => (/^[\0-\x7f]*$/.test(text) ? text.length : new TextEncoder().encode(text).length);

/**
 * Keeps the largest lines of a crowded day and adds up the rest in one line that says so. Sources keep one for each channel, so
 * that channels go on being right.
 */
export function fold<T extends Line>({ kind, day, lines }: { kind: Line["kind"]; day: string; lines: T[] }, most: number, channelOf: (line: T) => string | null): Line[] {
  const sorted = [...lines].sort((a, b) => (b.visitors ?? 0) - (a.visitors ?? 0) || (b.pageviews ?? 0) + (b.events ?? 0) - (a.pageviews ?? 0) - (a.events ?? 0)), rests = new Map<string | null, Line>();
  for (const line of sorted.slice(most)) {
    const channel = kind === "source" ? channelOf(line) : null, rest = rests.get(channel);
    if (rest) addTo(rest, line); else rests.set(channel, { ...Object.fromEntries(COUNTS.map(name => [name, line[name] ?? 0])), day, kind, value: null, ...(channel ? { channel } : {}), rest: true });
  }
  return [...sorted.slice(0, most), ...rests.values()];
}

/**
 * Cuts the chosen days into pieces for the server, always in the same way, so that an upload that broke off can go on: whatever
 * number is in `have` is there already and is not given again. `place` is needed for the channels of what is added up.
 */
export async function* piecesOf(opened: Opened, look: Pick<Look, "days" | "crowded">, days: Days, { have = [], place = { own: () => false } }: { have?: number[]; place?: Place } = {}): AsyncGenerator<{ n: number; text: string; done: number; all: number }> {
  const chosen = each(days), totals = new Set(look.days.map(([day]) => day).filter(day => chosen.has(day))), there = new Set(have);
  let n = 0, size = 0, texts: string[] = [];
  const cut = () => { const piece = { n: n++, text: FIRST + texts.join("") }; size = 0; texts = []; return piece; };
  const kept = (group: Group) => { const most = look.crowded[group.day]?.[KINDS.indexOf(group.kind)] ?? Infinity; return group.lines.length > most ? fold(group, most, line => rowFor(line, place).channel) : group.lines; };
  for await (const { groups, done, all } of gather(linesOf(opened))) {
    for (const group of groups) if (totals.has(group.day)) for (const line of kept(group)) {
      const text = lineText(line), more = sizeOf(text);
      if (texts.length >= MOST_ROWS || (texts.length && size + more > LONGEST)) { const piece = cut(); if (!there.has(piece.n)) yield { ...piece, done, all }; }
      texts.push(text); size += more;
    }
  }
  if (texts.length) { const piece = cut(); if (!there.has(piece.n)) yield { ...piece, done: opened.size, all: opened.size }; }
}

const BROKEN = "This piece of the file cannot be read. Load the page again, and the upload goes on where it was.", isCount = (text: string) => /^\d{1,13}$/.test(text);
/** Lines out of a piece. Whoever sends one that this page did not make gets nothing in. */
export function linesIn(text: string): Line[] {
  if (text.length > LONGEST + 100_000 || !text.startsWith(FIRST)) throw new Error(BROKEN);
  const [, ...rows] = rowsIn(text);
  if (rows.length > MOST_ROWS) throw new Error(BROKEN);
  return rows.map(row => {
    const [day, list, value, ...more] = row, tags = more.slice(0, TAGS.length), counts = more.slice(TAGS.length, -2), [channel, rest] = more.slice(-2);
    if (row.length !== HEAD.length || !isDay(day) || !Object.hasOwn(LISTS, list) || !counts.every(count => !count || isCount(count))) throw new Error(BROKEN);
    return { day, kind: LISTS[list as keyof typeof LISTS], value, ...Object.fromEntries(TAGS.map((tag, i) => [tag, tags[i]])), ...Object.fromEntries(COUNTS.map((name, i) => [name, Number(counts[i] || 0)])), channel, ...(rest ? { rest: true } : {}) };
  });
}
