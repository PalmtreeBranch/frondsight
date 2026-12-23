import { TAGS, type Tag } from "../links.ts";

/**
 * History from another tool comes as totals: what a day had of one thing, and nothing about a single person. Every reader gives
 * these lines, whatever its file or its service looks like, and whatever comes after it knows only them.
 *
 * Files are read in the browser, so everything here works on a page as well as on the server.
 */
export const KINDS = ["all", "source", "page", "entry", "exit", "country", "device", "browser", "os", "host", "event"] as const;
export type Kind = (typeof KINDS)[number];
export const COUNTS = ["visitors", "visits", "pageviews", "bounces", "seconds", "events"] as const;
export type Counts = Record<(typeof COUNTS)[number], number>;
/** For a source the value is where the visit came from. `rest` is what was too small to stand alone, added up, and only then a source says its channel. */
export interface Line extends Partial<Counts>, Partial<Record<Tag, string | null>> { day: string; kind: Kind; value?: string | null; channel?: string | null; rest?: boolean }

/** Who counted, as the page calls them. */
export const SOURCES = { plausible: "Plausible", umami: "Umami", datafast: "DataFast", google: "Google Analytics", csv: "A file of your own", own: "FrondSight" } as const;
export type Source = keyof typeof SOURCES;
export const isSource = (value: unknown): value is Source => typeof value === "string" && Object.hasOwn(SOURCES, value);

/** The names of the lists in a file of one's own, and in the pieces that a page sends to the server. */
export const LISTS = { total: "all", source: "source", page: "page", entry_page: "entry", exit_page: "exit", country: "country", device: "device", browser: "browser", operating_system: "os", host: "host", event: "event" } as const satisfies Record<string, Kind>;
export const listOf = Object.fromEntries(Object.entries(LISTS).map(([list, kind]) => [kind, list])) as Record<Kind, keyof typeof LISTS>;
export const COLUMNS = ["date", "list", "value", ...TAGS, "visitors", "visits", "pageviews", "bounces", "visit_duration", "events"] as const;

/** How many rows a day of a site may have. The largest ones stay, and the rest is added up in one row that says so. */
export const DAY_ROWS = 3_000;
/** What is kept free for those rows: one of each kind, and one of every channel. */
const RESTS = 40;
/** How many rows of each kind a crowded day keeps. Whoever needs less than an equal part leaves the rest of it to the others. */
export function shares(rows: number[], most = DAY_ROWS): number[] {
  if (rows.reduce((sum, n) => sum + n, 0) <= most) return [...rows];
  const kept = rows.map(() => 0), order = rows.map((_, i) => i).sort((a, b) => rows[a] - rows[b]);
  order.reduce((left, i, place) => left - (kept[i] = Math.min(rows[i], Math.floor(left / (order.length - place)))), most - RESTS);
  return kept;
}

const DAY = 86_400_000, count = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY, named = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
/** A day that exists. JavaScript turns 31 February into March, and Postgres refuses it with everything that comes along. */
export const isDay = (text: unknown): text is string => typeof text === "string" && /^(?:19|20)\d\d-\d\d-\d\d$/.test(text) && Number.isFinite(count(text)) && named(count(text)) === text;
export const moveDay = (day: string, by: number) => named(count(day) + by);

/** Stretches of days, the first and the last one counted, in order and with a day or more between them. */
export type Days = [first: string, last: string][];
/** Puts stretches in order and joins what touches. `hole` is how many days may be missing between two that still belong together. */
export function joined(days: Days, hole = 0): Days {
  const out: [number, number][] = [];
  for (const [first, last] of days.map(([first, last]) => [count(first), count(last)]).filter(([first, last]) => first <= last).sort((a, b) => a[0] - b[0])) {
    const before = out.at(-1);
    if (before && first <= before[1] + 1 + hole) before[1] = Math.max(before[1], last); else out.push([first, last]);
  }
  return out.map(([first, last]) => [named(first), named(last)]);
}
/** The days of `days` that are not among `others`. */
export function without(days: Days, others: Days): Days {
  return joined(others).reduce<Days>((left, [first, last]) => left.flatMap(([from, to]): Days => (last < from || first > to ? [[from, to]] : [...(from < first ? [[from, moveDay(first, -1)]] as Days : []), ...(to > last ? [[moveDay(last, 1), to]] as Days : [])])), joined(days));
}
export const shared = (days: Days, others: Days): Days => without(days, without(days, others));
export const howMany = (days: Days): number => days.reduce((sum, [first, last]) => sum + count(last) - count(first) + 1, 0);
/** Every single day, to look one up quickly. */
export const each = (days: Days): Set<string> => new Set(days.flatMap(([first, last]) => Array.from({ length: count(last) - count(first) + 1 }, (_, i) => named(count(first) + i))));
