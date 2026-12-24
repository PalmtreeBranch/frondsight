import { aimEvent, mainResult, resultsOf, type Result } from "../aim.ts";
import { cardsOf, type Card } from "../cards.ts";
import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import { plural, type Site } from "../core/sites.ts";
import { limits } from "../ingest/ratelimit.ts";
import { placesShown } from "../places/credit.ts";
import { askOne } from "../query/ask.ts";
import { boardOf, METRICS } from "../query/board.ts";
import { askedOf, besides, namedIn, readFilters, sessionWhere, testsOf, type FilterName, type Filters } from "../query/filters.ts";
import { liveNow, liveToday, type LivePlace, type LiveToday } from "../query/live.ts";
import { listRows, outcomes, type ListRow, type Outcome, type Outcomes } from "../query/outcomes.ts";
import { before, type Range } from "../query/range.ts";
import { webOverview, type BreakdownKey } from "../query/web.ts";
import { setupState } from "../setup.ts";
import type { Opened } from "./links.ts";

/** Said to somebody whose numbers would have to be worked out while too many others are asking for theirs. */
export class Crowded extends Error {}
/** A row that stands for fewer people than this could tell something about one of them, so it stays out. */
export const FEWEST = 3;
/** With filters of their own strangers could single somebody out and follow them. So on one day of the period at least this many people have to fit, or nothing is shown. */
export const CROWD = 10;
/** How many rows a whole list has. */
export const MOST = 100;

/** The part of a link that its numbers depend on. */
export type Asked = Pick<Opened, "id" | "site" | "viewer" | "shows">;
/** The same question from two links with the same ticks has one answer. */
export const asked = (what: string, { viewer, shows }: Asked, range: Range, filters: Filters, ...more: unknown[]) =>
  JSON.stringify([what, viewer.money, shows.includes("sources"), range.key, range.bucket, range.versus, ...(range.key === "custom" || range.key === "all" ? [range.from.toISOString(), range.to.toISOString().slice(0, 10)] : []), testsOf(filters).map(askedOf).sort(), ...more]);
/** Whoever only gets what is there already does not count, however many they are. */
export const anew = ({ id }: Asked) => { if (!limits.shared.allow(id)) throw new Crowded(); };

/** What only a tick of its own tells. */
export const FROM: readonly string[] = ["service", "utm_campaign"];
/** The cards that a link shows. */
export const sharedCards = async ({ shows }: Pick<Asked, "shows">): Promise<Card[]> => (!shows.includes("web") ? [] : cardsOf(!!(await placesShown())).map(card => ({ ...card, tabs: card.tabs.filter(({ key }) => shows.includes("sources") || !FROM.includes(key)) })));

/**
 * What somebody narrows the page to. Null for anything that this link does not allow, because the numbers without their
 * filters would be other numbers. Of each list only one row can be chosen: with two of them, and then one of the two, anybody
 * could subtract and read the numbers of a row that is too small to stand there.
 */
export function sharedFilters({ shows }: Pick<Asked, "shows">, cards: Card[], query: Record<string, unknown>): Filters | null {
  const filters = readFilters(query, { accounts: true }), may = new Set<string>(shows.includes("filter") ? cards.flatMap(({ tabs }) => tabs.map(({ key }) => key)) : []);
  return !query.segment && (Object.keys(filters) as FilterName[]).every(name => may.has(name) && namedIn(filters, name).length === 1) ? filters : null;
}
async function isFew(site: Site, range: Range, filters: Filters): Promise<boolean> {
  if (!Object.keys(filters).length) return false;
  const params = new Params(), zone = params.add(site.timezone), where = sessionWhere(params, site.id, range.from, range.to, filters);
  const day = await askOne<{ n: number }>(site.id, `select coalesce(max(n), 0)::int as n from (select count(distinct s.visitor_id) as n from frondsight.sessions s where ${where} group by (s.started_at at time zone ${zone})::date) d`, params.values);
  return day!.n < CROWD;
}

/** Who pays, and how much, belongs together: without amounts the number of new customers stays out as well. */
const PAID: string[] = ["customers", "recurring", "payments", "revenue"] satisfies (keyof Outcome)[];
async function resultsFor({ site, viewer }: Asked): Promise<{ any: boolean; seen: boolean; goal: string | null; results: Result[] }> {
  const has = await setupState(site), goal = aimEvent(site.aim);
  return { any: has.events || has.past, seen: has.visit || has.past, goal, results: resultsOf(has, plural(site.account_noun), goal).filter(({ key }) => viewer.money || !PAID.includes(key)) };
}

/** A row as a stranger may read it, or nothing. What was paid is left at zero as long as it could be the bill of one or two customers. */
function told({ value, visitors, share, extra, imported, brought }: ListRow, results: Result[], payers: number): ListRow | null {
  // Only what the page may show goes along, or its name alone would say that there is something.
  const made = Object.fromEntries(results.map(({ key }) => [key, brought && (!PAID.includes(key) || (key === "revenue" ? payers : brought.customers) >= FEWEST) ? brought[key] : 0])) as Outcome;
  if (Math.max(visitors, made.leads ?? 0, made.signups ?? 0, made.goals ?? 0, results.some(({ key }) => PAID.includes(key)) ? payers : 0) < FEWEST) return null;
  return { value, visitors, share, ...(extra === undefined ? {} : { extra }), ...(imported === undefined ? {} : { imported }), ...(brought ? { brought: made } : {}) };
}
/** As in `choiceRows`: what is chosen in a list does not narrow the list itself, or nothing else could be chosen there. */
async function rowsOf({ site, viewer }: Asked, range: Range, key: BreakdownKey, filters: Filters, limit: number, results: Result[], goal: string | null, made?: Outcomes | null): Promise<ListRow[]> {
  const beside = key === "whole_link" ? filters : besides(filters, key), came = !results.length ? null : made && beside === filters ? made : await outcomes(site, range, { by: [key], filters: beside, goal, payers: true });
  const rows = await listRows(site, range, key, { filters: beside, limit, brought: came?.by.get(key), viewer, also: key === "whole_link" ? [] : namedIn(filters, key) });
  return rows.flatMap(row => told(row, results, came?.payers?.get(key)?.get(row.value)?.size ?? 0) ?? []);
}

export type SharedOverview = { any: false } | { any: true; few: true } | {
  any: true; few?: undefined; /** The amounts are left out, because fewer than `FEWEST` of those who fit the filters have paid. */ unpaid: boolean; /** Whether visits were ever recorded, and not only what a server told. */ seen: boolean;
  metrics: { key: string; label: string; unit: "count" | "percent" | "seconds" | "money"; lowerIsBetter?: boolean; hint?: string }[]; results: Result[]; aim: string | null;
  board: ReturnType<typeof boardOf>; /** The first list of each card. */ lists: ListRow[][];
};
/**
 * The numbers of a page that somebody shared. Everything that its viewer must not see is left out here, before anything
 * leaves the server. For a minute everybody with the link gets the same answer, however many they are.
 */
export const sharedOverview = (it: Asked, range: Range, cards: Card[], filters: Filters = {}): Promise<SharedOverview> => kept(it.site.id, asked("share", it, range, filters), 60, async () => {
  anew(it);
  const { site } = it, { any, seen, goal, results: all } = await resultsFor(it), held = range.versus !== "none", keys = seen ? cards.map(({ tabs }) => tabs[0].key) : [];
  if (!any) return { any };
  if (await isFew(site, range, filters)) return { any, few: true };
  const [web, came, past] = await Promise.all([webOverview(site, range, filters), all.length ? outcomes(site, range, { by: keys, filters, goal, payers: true }) : null, all.length && held ? outcomes(site, before(range), { filters, goal, payers: true }) : null]);
  // All who fit a filter are one row of a list, so the same holds for them, and for those of the period before.
  const narrowed = Object.keys(filters).length > 0, unpaid = narrowed && it.viewer.money && (came?.paying ?? 0) < FEWEST, results = unpaid ? all.filter(({ key }) => !PAID.includes(key)) : all, pastUnpaid = narrowed && (past?.paying ?? 0) < FEWEST;
  const lists = await Promise.all(keys.map(key => rowsOf(it, range, key, filters, 6, results, goal, came)));
  const board = boardOf(range, web, came, past), named = (of: Result[]) => of.flatMap(result => [result.key, ...(result.parts?.map(part => part.key) ?? [])]), shown = new Set<string>([...METRICS.map(({ key }) => key), ...named(results)]), shownBefore = new Set<string>([...METRICS.map(({ key }) => key), ...named(pastUnpaid ? results.filter(({ key }) => !PAID.includes(key)) : results)]);
  // The numbers of what is left out must not travel along unseen.
  const only = (values: Record<string, number>, keep = shown) => Object.fromEntries(Object.entries(values).filter(([key]) => keep.has(key)));
  return {
    any, unpaid, seen, metrics: seen ? METRICS : results.map(({ key, label, unit, hint }) => ({ key, label, unit, hint })), results: seen ? results : [], aim: mainResult(results, site.aim),
    board: { totals: only(board.totals), previousTotals: only(board.previousTotals, shownBefore), points: board.points.map(point => ({ ...point, values: only(point.values), previous: only(point.previous, shownBefore) })) }, lists,
  };
});
/** One list of that page, short or whole. */
export const sharedList = (it: Asked, range: Range, key: BreakdownKey, filters: Filters, limit: number): Promise<ListRow[]> => kept(it.site.id, asked("share list", it, range, filters, key, limit), 60, async () => {
  anew(it);
  const { goal, results } = await resultsFor(it);
  return (await isFew(it.site, range, filters)) ? [] : rowsOf(it, range, key, filters, limit, results, goal);
});

/** How many are there now and where. Nothing says what one of them does, where they came from, or when they did something last. */
export interface SharedNow { at: string; visitors: number; minutes: number[]; places: Omit<LivePlace, "last">[]; people: null; events: null }
export const sharedNow = (it: Asked): Promise<SharedNow> => kept(it.site.id, "share now", 30, async () => {
  anew(it);
  const { at, visitors, minutes, places } = await liveNow(it.site, it.viewer);
  return { at, visitors, minutes, places: places.map(({ last: _, ...place }) => place), people: null, events: null };
});
/** What today has brought so far, as sums. */
export const sharedToday = (it: Asked): Promise<LiveToday> => liveToday(it.site, it.viewer);
