import { aimEvent, mainResult, resultsOf, type Result } from "../aim.ts";
import { kept } from "../core/kept.ts";
import { plural, type Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { limits } from "../ingest/ratelimit.ts";
import { valueLabel } from "../labels.ts";
import { boardOf, METRICS } from "../query/board.ts";
import { eventTitle } from "../query/conditions.ts";
import { listRows, outcomes } from "../query/outcomes.ts";
import { before, type Range } from "../query/range.ts";
import { webOverview } from "../query/web.ts";
import { setupState } from "../setup.ts";
import type { Viewer } from "./view.ts";

/** Said to somebody whose numbers would have to be worked out while too many others are asking for theirs. */
export class Crowded extends Error {}
/** A row that stands for fewer people than this could tell something about one of them, so it stays out. */
export const FEWEST = 3;
const LISTS = [["channel", "Where from"], ["page", "Pages"], ["country", "Countries"], ["device", "Devices"], ["event", "Events"]] as const;

export interface SharedOverview {
  /** Whether anything was ever recorded, and whether visits were. */ any: boolean; seen: boolean;
  metrics: { key: string; label: string; unit: "count" | "percent" | "seconds" | "money"; lowerIsBetter?: boolean; hint?: string }[]; results: Result[]; aim: string | null;
  board: ReturnType<typeof boardOf>; lists: { title: string; rows: { label: string; value: number }[] }[];
}

/**
 * The numbers of a page that somebody shared. Everything that its viewer must not see is left out here, before anything
 * leaves the server. For a minute everybody with the link gets the same answer, however many they are.
 */
export const sharedOverview = (site: Site, range: Range, viewer: Viewer, link: string): Promise<SharedOverview> => {
  const period = range.key === "custom" || range.key === "all" ? [range.from.toISOString(), range.to.toISOString().slice(0, 10)] : [];
  return kept(site.id, JSON.stringify(["share", viewer.money, range.key, range.bucket, range.versus, ...period]), 60, async () => {
    if (!limits.shared.allow(link)) throw new Crowded();
    const [has, called, hidden] = await Promise.all([setupState(site), titles(site.id), hiddenEvents(site.id)]), seen = has.visit || has.past, goal = aimEvent(site.aim);
    // Who pays, and how much, belongs together: without amounts the number of new customers stays out as well.
    const all = resultsOf(has, plural(site.account_noun), goal, called).filter(result => viewer.money || (result.unit === "count" && result.key !== "customers")), held = range.versus !== "none";
    const [web, came, past, ...rows] = await Promise.all([
      webOverview(site, range, {}), all.length ? outcomes(site, range, { goal }) : null, all.length && held ? outcomes(site, before(range), { goal }) : null,
      ...(seen ? LISTS : []).map(([key]) => listRows(site, range, key, { limit: 10, hidden })),
    ]);
    const board = boardOf(range, web, came, past), shown = new Set([...METRICS.map(({ key }) => key), ...all.flatMap(result => [result.key, ...(result.parts?.map(part => part.key) ?? [])])]);
    // The numbers of what is left out must not travel along unseen.
    const only = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).filter(([key]) => shown.has(key)));
    return {
      any: has.events || has.past, seen, metrics: seen ? METRICS : all.map(({ key, label, unit, hint }) => ({ key, label, unit, hint })), results: seen ? all : [], aim: mainResult(all, site.aim),
      board: { totals: only(board.totals), previousTotals: only(board.previousTotals), points: board.points.map(point => ({ ...point, values: only(point.values), previous: only(point.previous) })) },
      lists: rows.map((list, i) => ({ title: LISTS[i][1], rows: list.filter(row => row.visitors >= FEWEST).map(row => ({ label: LISTS[i][0] === "event" ? eventTitle(row.value, called) : valueLabel(LISTS[i][0], row.value), value: row.visitors })) })),
    };
  });
};
