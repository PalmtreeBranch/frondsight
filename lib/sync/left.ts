/** Whether there is room, and the rows for which there was none, because their month was full. Only a hosted install has such months. */
import type { Site } from "../core/sites.ts";
import { refusal } from "../usage/meter.ts";
import type { Kind } from "./mapping.ts";

/** Why nothing more is taken in of such a line for now. Subscriptions and accounts go on beyond a full month as far as payments do, because a wrong sum of what comes in every month is worse than none. */
export const noRoom = (site: Pick<Site, "id" | "workspace_id">, kind: Kind) => refusal(site, kind === "events" || kind === "leads" ? "database" : "payments");

/** So many of them, by the day they happened in UTC. */
export type Days = Record<string, number>;
/** What a line has left out so far. `seen` is there while its whole table is looked at, which finds all of them anew, and takes the place of `days` at the end. */
export interface Left { days?: Days; seen?: Days }

/**
 * Puts down what one page left out. `news` is by how many more or fewer than was said before, so a table that is read every
 * hour does not count its rows every hour. A day with 0 in `page` had some that may be counted already, so it has one at least.
 */
export function leaveOut(left: Left, page: Days, last: boolean): { left: Left; news: Days } {
  const days = { ...left.days }, news: Days = {};
  const say = (day: string, now: number) => { const more = now - (days[day] ?? 0); if (more) news[day] = (news[day] ?? 0) + more; if (now) days[day] = now; else delete days[day]; };
  if (!left.seen) { for (const day in page) say(day, Math.max(1, (days[day] ?? 0) + page[day])); return { left: { days }, news }; }
  const seen = { ...left.seen };
  for (const day in page) { seen[day] = (seen[day] ?? 0) + page[day]; say(day, Math.max(days[day] ?? 0, seen[day])); }
  if (last) for (const day of Object.keys(days)) say(day, seen[day] ?? 0);
  return { left: last ? { days } : { days, seen }, news };
}
