import type { Site } from "../core/sites.ts";
import { date } from "../format.ts";
import { filterLabel, type FilterKey, type Filters } from "../query/filters.ts";
import { isoDate, type Range } from "../query/range.ts";
import { answerTo, LINES, type Said } from "./answers.ts";
import { openSearch } from "./connection.ts";
import { COUNTRIES } from "./countries.ts";
import { askable, DEVICES, narrowed } from "./filters.ts";
import { googleDay, isSearchProblem, SEARCH_SAID, type Line, type Question } from "./google.ts";
import { nameOfProperty } from "./property.ts";

/** What people typed at Google before they came, and on which pages, from which countries and with which devices they arrived. */
export const SEARCH_LISTS = {
  query: { label: "Search terms", rest: "Other terms, and terms that Google does not show" },
  page: { label: "Pages", rest: "Other pages" },
  country: { label: "Countries", rest: "Other countries" },
  device: { label: "Devices", rest: "Other devices" },
} as const;
export type SearchList = keyof typeof SEARCH_LISTS;
export const isSearchList = (value: unknown): value is SearchList => typeof value === "string" && Object.hasOwn(SEARCH_LISTS, value);

export interface SearchNumbers {
  clicks: number; /** How often Google showed the site. */ shown: number; /** Clicks by times shown, from 0 to 1. */ rate: number | null;
  /** The average place among the answers, 1 for the first. Null when it was not shown. */ position: number | null;
}
export interface SearchRow extends SearchNumbers {
  /** A term, a page, a country in two letters, or a device by the name that our own lists use. Null when Google does not know it. */ value: string | null;
  /** The same in the period before. Null when Google does not say it, and that is not the same as none. */ before: SearchNumbers | null;
}
export interface SearchDay extends Omit<SearchNumbers, "clicks" | "shown"> { day: string; /** Null for a day that Google has not counted yet. */ clicks: number | null; shown: number | null }
export interface SearchReport {
  by: SearchList; property: { siteUrl: string; name: string };
  /** The days of the period, and those of the one before that it is held against. */ asked: { from: string; to: string }; compared: { from: string; to: string } | null;
  /** The last day that Google has counted. Null when it has counted none of the period yet. */ until: string | null;
  /** Those that brought clicks, the most first. */ rows: SearchRow[];
  /** Those that were shown, and nobody clicked. The most shown first. */ unclicked: SearchRow[];
  /** Everything beyond the rows with clicks. For terms this is also what Google keeps to itself, because few people typed it. Null when nothing is left. */ rest: SearchNumbers | null;
  total: SearchNumbers; before: SearchNumbers | null; days: SearchDay[];
  /** The filters that Google cannot follow, so the numbers are for everybody there. */ left: FilterKey[];
  /** What has to be said beside the numbers, in whole sentences. */ notes: string[];
  /** When Google said it. */ at: Date | null;
}

const DAY = 86_400_000, MONTHS = 16, SLOW = 3;
export const plusDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY), earlier = (a: string, b: string) => (a < b ? a : b), later = (a: string, b: string) => (a > b ? a : b);
/** Google keeps sixteen months. */
const oldestDay = (today: string) => { const [year, month, day] = today.split("-").map(Number); return new Date(Date.UTC(year, month - 1 - MONTHS, day)).toISOString().slice(0, 10); };
const written = (day: string) => date(`${day}T12:00:00Z`, "UTC");

/** Sums, and the position weighted by how often it was shown. An average of averages would be wrong. */
export function addUpLines(lines: readonly Line[]): SearchNumbers {
  let clicks = 0, shown = 0, places = 0, placed = 0;
  for (const [, c, s, position] of lines) { clicks += c; shown += s; if (position !== null) { places += position * s; placed += s; } }
  return { clicks, shown, rate: shown ? clicks / shown : null, position: placed ? places / placed : null };
}
const numbers = (line: Line): SearchNumbers => addUpLines([line]);
/** What a total holds beyond its rows. */
function beyond(total: SearchNumbers, lines: readonly Line[]): SearchNumbers | null {
  const listed = addUpLines(lines), clicks = Math.max(0, total.clicks - listed.clicks), shown = Math.max(0, total.shown - listed.shown), place = shown && total.position !== null ? (total.position * total.shown - (listed.position ?? 0) * listed.shown) / shown : null;
  return clicks || shown ? { clicks, shown, rate: shown ? Math.min(1, clicks / shown) : null, position: place !== null && place >= 1 ? place : null } : null;
}

/** What a value of Google's is called here. */
const ours = (by: SearchList, value: string): string | null => (by === "country" ? COUNTRIES.get(value.toLowerCase()) ?? null : by === "device" ? DEVICES.get(value.toUpperCase()) ?? null : value);
/** Between these days Google counted wrongly, as it says itself. */
const WRONG = { from: "2025-05-13", to: "2026-04-27" };
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export interface SearchAsk { by?: SearchList; filters?: Filters; /** Only what people typed exactly like this: the pages it leads to, or its days. */ term?: string | null; now?: Date; signal?: AbortSignal }
/**
 * One look at Search Console: the totals, the days, and the rows of one list, held against the period before. It asks Google at
 * most three questions, and for six hours it gives the same answers without asking. The days are Google's, which begin at
 * midnight in California. Throws a `SearchProblem` whose text is for the page.
 */
export async function searchReport(site: Site, range: Range, { by = "query", filters = {}, term = null, now = new Date(), signal }: SearchAsk = {}): Promise<SearchReport> {
  const { connection, property, later: out } = await openSearch(site), { groups: asked, left, nothing } = askable(filters, property), groups = term === null ? asked : narrowed(asked, { dimension: "query", operator: "equals", expression: term });
  const today = googleDay(now), oldest = oldestDay(today), day = (at: Date) => isoDate(at, site.timezone);
  const first = day(range.from), last = earlier(day(new Date(range.to.getTime() - 1)), today), from = later(first, oldest), compares = range.versus !== "none" && day(range.previousFrom) >= oldest;
  // With pages Google counts every page that it showed, and without them the site once. A total has to be counted like its rows.
  const byPage = by === "page" || groups.some(group => group.filters?.some(({ dimension }) => dimension === "page"));
  const report: SearchReport = { by, property: { siteUrl: property.siteUrl, name: nameOfProperty(property.siteUrl) }, asked: { from: first, to: last }, compared: null, until: null, rows: [], unclicked: [], rest: null, total: addUpLines([]), before: null, days: [], left, notes: [], at: null };
  if (left.length) report.notes.push(`Google cannot filter by ${list(left.map(key => filterLabel(key).toLowerCase()))}, so ${left.length > 1 ? "these filters do" : "this filter does"} not count here.`);
  if (out.length) report.notes.push(`The terms of ${list(out)} are not in these numbers, because ${out.length > 1 ? "these domains were" : "this domain was"} added after Search Console was connected.`);
  if (first < oldest) report.notes.push(`Google keeps ${MONTHS} months, so these numbers begin on ${written(oldest)}.`);
  if (nothing || from > last) return report;

  const ask = (question: Omit<Question, "dimensionFilterGroups" | "aggregationType">): Promise<Said> => answerTo(connection, { ...question, ...(groups.length ? { dimensionFilterGroups: groups } : {}), ...(byPage ? { aggregationType: "byPage" as const } : {}) }, signal);
  // Both periods in one question. They can lie a year apart, and Google keeps fewer days than fit into one answer. Four weeks at least, to tell how far Google has counted.
  const start = later(oldest, earlier(compares ? day(range.previousFrom) : from, plusDays(last, -27))), counted = await ask({ startDate: start, endDate: last, dimensions: ["date"], rowLimit: LINES });
  const until = lastCounted(counted.lines.map(([[at]]) => at).sort(), start, last, today), within = (a: string, b: string) => counted.lines.filter(([[at]]) => at >= a && at <= b);
  report.at = counted.at;
  if (until === null || until < from) { report.notes.push("Google counts two to three days late, so there is nothing yet for this period. Choose a longer one."); return report; }
  Object.assign(report, { until, total: addUpLines(within(from, until)), days: daysOf(counted.lines, from, last, until) });
  if (until < last) report.notes.push(`Google counts two to three days late. These numbers reach until ${written(until)}.`);

  const current = await ask({ startDate: from, endDate: last, dimensions: [by], rowLimit: LINES });
  // As many days as have been counted. Otherwise everything would seem to fall for as long as a period goes on.
  const previous = compares && from === first ? { from: day(range.previousFrom), to: earlier(plusDays(day(range.previousFrom), daysBetween(from, until)), day(new Date(Math.max(range.previousFrom.getTime(), range.previousTo.getTime() - 1)))) } : null;
  let old: Said | null = null;
  if (previous) {
    Object.assign(report, { compared: previous, before: addUpLines(within(previous.from, previous.to)) });
    if (current.lines.length) try { old = await ask({ startDate: previous.from, endDate: previous.to, dimensions: [by], rowLimit: LINES }); } catch (error) {
      if (!isSearchProblem(error)) throw error;
      report.notes.push("Google did not answer for the period before, so there are only the totals to compare with.");
    }
  } else if (range.versus !== "none" && first >= oldest) report.notes.push(`Google keeps ${MONTHS} months, so there is nothing to compare this period with.`);

  const known = new Map(old?.lines.map(line => [line[0][0], line])), rows = current.lines.map((line): SearchRow => { const then = known.get(line[0][0]); return { value: ours(by, line[0][0]), ...numbers(line), before: then ? numbers(then) : null }; });
  report.rows = rows.filter(row => row.clicks > 0);
  report.unclicked = rows.filter(row => row.clicks === 0 && row.shown > 0).sort((a, b) => b.shown - a.shown);
  report.rest = beyond(report.total, current.lines.filter(line => line[1] > 0));
  report.at = current.at < counted.at ? current.at : counted.at;
  if (byPage) report.notes.push("With pages Google counts every page that it showed, so these numbers can be higher than those of the whole site.");
  if ([{ from, to: until }, ...(previous ? [previous] : [])].some(period => period.from <= WRONG.to && period.to >= WRONG.from)) report.notes.push(`Google says that it counted times shown, click rate and position wrongly from ${written(WRONG.from)} to ${written(WRONG.to)}. The clicks are right.`);
  if ([counted, current, old].some(said => said?.late)) report.notes.push(SEARCH_SAID.later);
  return report;
}

/**
 * The last day that is counted. Days on which a site was not shown are missing in Google's answer. So for a small one the last
 * day in it can lie further back than what Google has counted, and only a site that is shown nearly every day says it exactly.
 */
function lastCounted(days: string[], from: string, to: string, today: string): string | null {
  const last = days.at(-1), usual = earlier(to, plusDays(today, -SLOW));
  if (to < plusDays(today, -10) || last === undefined) return usual >= from ? usual : null;
  const daily = days.length > 10 && days.length >= .9 * (daysBetween(days[0], last) + 1);
  return last >= usual || daily ? last : usual;
}
/** Every day of the period. One that is counted and missing in the answer had nothing. */
function daysOf(lines: readonly Line[], from: string, to: string, until: string): SearchDay[] {
  const known = new Map(lines.map(line => [line[0][0], line])), days: SearchDay[] = [];
  for (let day = from; day <= to; day = plusDays(day, 1)) { const line = known.get(day); days.push(line ? { day, ...numbers(line) } : { day, clicks: day <= until ? 0 : null, shown: day <= until ? 0 : null, rate: null, position: null }); }
  return days;
}

/** What is said on a visit, before the terms. It is a guess about many people, and never about this one. */
export const GUESS = "Google does not say what this person typed. Over the last 28 days people who came to this page from Google typed most often:";
const TOP = 3, FEWEST = 10;
/**
 * At most three terms that brought at least ten clicks each to a page in 28 days. Nothing about the visit goes into it, not its
 * day, its country or its device, because with these a guess would become a statement about one person. Null when there is
 * nothing to say, and also when Google does not answer: a visit can be shown without it.
 */
export async function guessFor(site: Site, page: string, { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {}): Promise<{ terms: string[]; from: string; to: string } | null> {
  try {
    const { connection, property } = await openSearch(site), to = plusDays(googleDay(now), -SLOW), from = plusDays(to, -27), { groups, left } = askable({ page }, property);
    if (left.length || page.endsWith("*")) return null;
    const { lines } = await answerTo(connection, { startDate: from, endDate: to, dimensions: ["query"], dimensionFilterGroups: groups, aggregationType: "byPage", rowLimit: 25 }, signal);
    const terms = lines.filter(([, clicks]) => clicks >= FEWEST).slice(0, TOP).map(([[term]]) => term);
    return terms.length ? { terms, from, to } : null;
  } catch (error) { if (isSearchProblem(error)) return null; throw error; }
}
