import type { Site } from "../core/sites.ts";
import { several } from "../format.ts";
import { besides, filterLabel, testsOf, type FilterKey, type Filters } from "../query/filters.ts";
import { isoDate, slotsOf, type Bucket, type Range } from "../query/range.ts";
import { daysText, dayText } from "./plan.ts";
import { kindFor, type ListKey, type Told } from "./read.ts";
import { each, howMany, joined, moveDay, SOURCES, type Days, type Source } from "./rows.ts";

/** What a page says about days that are kept as totals. One place, so the overview, a shared page and the reports for programs say the same. */
const together = new Intl.ListFormat("en-GB", { type: "conjunction" });
const daysOf = (told: Pick<Told, "counted">, own = true): Days => joined(told.counted.filter(({ source }) => !own || source === "own").flatMap(({ days }) => days));
const byHour = (per: Bucket) => per === "hour" || per === "minute";

const namesOf = (filters: Filters, noun = "account") => [...new Set(testsOf(filters).map(({ key }) => filterLabel(key, noun).toLowerCase()))], labels = (filters: Filters, noun?: string) => together.format(namesOf(filters, noun));
/** What totals would have to be split by, and cannot. */
export function whyMissing(filters: Filters, noun = "account"): string {
  const names = namesOf(filters, noun);
  return names.length ? `those cannot be split by ${together.format(names)}${names.length > 1 ? " at once" : ""}` : "a total cannot be cut into parts of a day";
}
/** The days that have only totals, when those cannot answer. The numbers are too low then, and nobody should take them for a quiet time. */
export const missingText = ({ missing }: Pick<Told, "missing">, filters: Filters, noun?: string): string | null =>
  missing.length ? `Visitors of ${daysText(missing)} are not in these numbers. ${howMany(missing) === 1 ? "That day is" : "Those days are"} kept only as totals by day, and ${whyMissing(filters, noun)}.` : null;

/** What a filter cannot find in totals. On most days of a small site that is everybody, so a zero there would be a guess. */
const unplacedText = ({ unplaced }: Pick<Told, "unplaced">, filters: Filters, noun?: string): string | null =>
  unplaced ? `The totals do not know the ${labels(filters, noun)} of ${several(unplaced, "visitor")}, so these numbers can be off by that many. ${testsOf(filters).some(({ key }) => ["country", "device", "browser", "os"].includes(key)) ? "It is not kept for days with fewer than ten visitors, and what is small has no row of its own." : "What is small has no row of its own there."}` : null;

/** Visits that went before anything was written down about them. A zero there would say that nobody came. */
const lostText = ({ lostUntil: day, counted }: Told): string | null =>
  day ? `${counted.some(({ source }) => source === "own") ? "Other visits" : "Visits"} from before ${dayText(day)} are deleted, and no totals of them were kept. These numbers are without them.` : null;
/** Why the visits of now are held against nothing. The time before has fewer in it than came, and any growth would be made up. */
export const beforeText = ({ lostUntil: day, missing }: Told, filters: Filters, noun?: string): string | null =>
  missing.length ? `The time before is not whole, so its visits are not compared: ${daysText(missing)} ${howMany(missing) === 1 ? "is" : "are"} kept only as totals by day, and ${whyMissing(filters, noun)}.`
    : day ? `The time before is not whole, so its visits are not compared: those from before ${dayText(day)} are deleted, and no totals of them were kept.` : null;

/** For whatever looks at single visits and events. Null when the period begins with the first that is kept, or later. */
export const visitsSinceText = ({ gone_until: gone, retention_months: months, timezone }: Pick<Site, "gone_until" | "retention_months" | "timezone">, from: Date): string | null => {
  if (!gone || from >= gone) return null;
  const day = dayText(isoDate(gone, timezone));
  return months ? `Visits and events are kept for ${months} ${months === 1 ? "month" : "months"}. This page shows those from ${day} on.` : `Visits and events from before ${day} are gone. This page shows those from then on.`;
};

export interface Line { text: string; /** By the hour there is nothing to see, and by the day there is. */ byDay?: true }
/** The lines below the figures. `was` is the time that they are held against. */
export function linesOf({ now, was, filters, per, noun }: { now: Told; was: Told | null; filters: Filters; per: Bucket; noun?: string }): Line[] {
  const lines: Line[] = [], add = (text: string | null | false, byDay?: true) => { if (text) lines.push(byDay ? { text, byDay } : { text }); };
  if (now.counted.length) add(`${now.counted.map(({ source, days }) => (source === "own" ? `Visits from ${daysText(days)} are kept as totals of each day.` : `${daysText(days)} ${howMany(days) === 1 ? "comes" : "come"} from ${SOURCES[source]}, as totals of each day.`)).join(" ")} Nobody knows what those visitors did later, so rates leave them out.`);
  if (now.ahead.length) add("Visitors are counted by day, because this period is long. Somebody who came on three days counts three times, also in rates.");
  add(lostText(now));
  add(missingText(now, filters, noun));
  add(unplacedText(now, filters, noun));
  if (now.counted.length && byHour(per)) add("Days that are kept as totals have no hours, so the chart leaves them out.", true);
  if (!was) return lines;
  // One line is enough where both are counted in the same way.
  if ((was.counted.length || was.ahead.length) && !now.counted.length && !now.ahead.length) add("Visitors of the time before are counted by day, so somebody who came on three days counts three times there.");
  // Where the period itself is without them, everybody knows that the time before is too.
  if (was.missing.length || !now.lost.length) add(beforeText(was, filters, noun));
  return lines;
}

/** For each of these lists that totals know nothing about, or not together with the filters: which days it leaves out. */
export function gapsOf<K extends string>({ counted, missing }: Told, keys: readonly K[], filters: Filters): Partial<Record<K, string>> {
  const own = daysOf({ counted }), all = daysOf({ counted }, false), gaps: Partial<Record<K, string>> = {};
  if (!missing.length) for (const key of keys) {
    const kind = kindFor(key === "whole_link" ? filters : besides(filters, key as FilterKey), "day", key as ListKey), out = kind === null ? all : kind === "host" ? own : [];
    if (out.length) gaps[key] = `Without ${daysText(out)}. The totals of those days do not say this.`;
  }
  return gaps;
}

/** Where the counting changes in a chart: the first day of each new stretch, and what it says there. */
export function turnsOf({ counted }: Pick<Told, "counted">, last: string): { day: string; text: string }[] {
  const all = counted.flatMap(({ source, days }) => days.map(([first, end]) => ({ source, first, day: moveDay(end, 1) })));
  return all.flatMap(({ source, day }) => {
    const next = all.find(({ first }) => first === day)?.source, name = (one?: Source) => (one && one !== "own" ? SOURCES[one] : "FrondSight");
    return day > last || next === source ? [] : [{ day, text: source === "own" && !next ? "Only totals by day before this" : `${name(next)} from here, ${name(source)} before` }];
  });
}

/** The days that a chart cannot draw. */
export const undrawn = ({ counted, missing, lost, blank = [] }: Told, per: Bucket): Days => joined([...missing, ...lost, ...blank, ...(byHour(per) ? daysOf({ counted }, false) : [])]);
/** For `boardOf`. */
export function undrawnPoints(range: Pick<Range, "from" | "to" | "bucket" | "previousFrom" | "previousTo">, { timezone }: { timezone: string }, now: Told, was: Told | null) {
  const of = (told: Told | null, from: Date, to: Date) => (told ? unknownPoints(slotsOf({ from, to, bucket: range.bucket }, timezone).map(({ at }) => ({ day: at.slice(0, 10) })), undrawn(told, range.bucket), isoDate(new Date(to.getTime() - 1), timezone)) : []);
  // Some days cannot answer, so nobody in the others is not nobody at all.
  const short = (told: Told | null) => !!told && told.missing.length + told.lost.length > 0, partly = (told: Told | null) => short(told) || !!told?.unplaced;
  return { now: of(now, range.from, range.to), was: of(was, range.previousFrom, range.previousTo), partly: { now: partly(now), was: partly(was) }, short: short(was) };
}
/** Where `turnsOf` stand in the chart. The days before the first point have none. */
export function turnPoints(range: Pick<Range, "from" | "to" | "bucket">, { timezone }: { timezone: string }, now: Told): { at: number; text: string }[] {
  const begins = slotsOf(range, timezone).map(({ at }) => at.slice(0, 10)), found = turnsOf(now, isoDate(new Date(range.to.getTime() - 1), timezone)).map(({ day, text }) => ({ at: begins.findLastIndex(begin => begin <= day), text }));
  return found.filter(({ at }, i) => at > 0 && found.findIndex(one => one.at === at) === i);
}
/** Which points of a chart nobody can know: those of which every day is missing. `points` say where they begin, as YYYY-MM-DD. */
export function unknownPoints(points: { day: string }[], days: Days, last: string): boolean[] {
  if (!days.length) return points.map(() => false);
  const out = each(days);
  return points.map(({ day }, i) => {
    const next = points[i + 1]?.day, end = next && next > day ? moveDay(next, -1) : next ? day : last;
    for (let at = day; at <= end; at = moveDay(at, 1)) if (!out.has(at)) return false;
    return true;
  });
}

/** For programs: which days were not counted from visits, which are not in the numbers at all, and how many visitors no filter can find. */
export function forPrograms(told: Told): { totals?: { source: Source; from: string; to: string }[]; daysLeftOut?: { from: string; to: string }[]; since?: string; notPlaced?: number } {
  const all = [...told.counted, ...(told.ahead.length ? [{ source: "own" as const, days: told.ahead }] : [])].flatMap(({ source, days }) => days.map(([from, to]) => ({ source, from, to }))).sort((a, b) => (a.from < b.from ? -1 : 1));
  const out = joined([...told.missing, ...told.lost]);
  return { ...(all.length ? { totals: all } : {}), ...(out.length ? { daysLeftOut: out.map(([from, to]) => ({ from, to })), since: moveDay(out.at(-1)![1], 1) } : {}), ...(told.unplaced ? { notPlaced: told.unplaced } : {}) };
}
