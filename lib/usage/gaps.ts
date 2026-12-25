import { several } from "../format.ts";
import type { Versus } from "../query/range.ts";

/** What was turned away on a day in UTC, as `refusedDays` gives it. Nothing in this file asks the database, so the browser can use it too. */
export interface Gap { day: string; refused: number; slowed: number; /** The workspace has other sites as well. It is counted for all of them together, so how much it was says nothing about one, and somebody who is in for one alone would hear of the others. */ others?: boolean }

const DAY = 86_400_000;
const dayOf = (at: Date | number) => new Date(at).toISOString().slice(0, 10);
/** The days that lie in one of these stretches of time, if only by an hour. What comes in is counted by days in UTC, and a report has those of its site. */
export function gapsIn(days: Gap[], ...stretches: [from: Date, to: Date][]): Gap[] {
  const within = stretches.map(([from, to]) => [dayOf(from), dayOf(to.getTime() - 1)]);
  return days.filter(({ day }) => within.some(([first, last]) => day >= first && day <= last));
}

/** Such as "1,204 events from 3 December and 12 to 14 December (UTC) were not taken in", or "Some events" in a workspace with several sites. The days come in order. */
export function whatIsMissing(days: Gap[], now = new Date()): string {
  const events = days.reduce((sum, { refused, slowed }) => sum + refused + slowed, 0), stretches: { first: string; last: string }[] = [];
  for (const { day } of days) { const open = stretches.at(-1); if (open && Date.parse(day) - Date.parse(open.last) === DAY) open.last = day; else stretches.push({ first: day, last: day }); }
  const write = (day: string) => new Date(day).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long", ...(day.slice(0, 4) === dayOf(now).slice(0, 4) ? {} : { year: "numeric" }) });
  const named = stretches.map(({ first, last }) => (first === last ? write(first) : `${first.slice(0, 7) === last.slice(0, 7) ? Number(first.slice(8)) : write(first)} to ${write(last)}`));
  const others = days.some(day => day.others);
  return `${others ? "Some events" : several(events, "event")} from ${named.length > 4 ? `${days.length} days between ${write(days[0].day)} and ${write(days.at(-1)!.day)}` : new Intl.ListFormat("en-GB").format(named)} (UTC) ${events === 1 && !others ? "was" : "were"} not taken in`;
}

/** What a report says when something is missing from its period, or from the one before that it compares with. Nothing when both are complete. */
export function gapText(days: Gap[], { from, to, previousFrom, previousTo, versus }: { from: Date; to: Date; previousFrom?: Date; previousTo?: Date; versus?: Versus }): string | undefined {
  const here = gapsIn(days, [from, to]), missing = previousFrom && previousTo ? gapsIn(days, [from, to], [previousFrom, previousTo]) : here;
  // Nobody finds a day in a report that begins after it, so then it says what the day is missing from.
  const low = !here.length ? `the ${versus === "year" ? "year" : "period"} before shows` : missing.length === 1 ? "that day shows" : "these days show";
  return missing.length ? `${whatIsMissing(missing)}, so ${low} too little.` : undefined;
}
