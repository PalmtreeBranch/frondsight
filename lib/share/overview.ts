import { aheadTo, pastSql, toldBy, visitsSince } from "../history/read.ts";
import { gapsOf, linesOf, turnPoints, undrawnPoints } from "../history/words.ts";
import { aimEvent, mainResult, resultsOf, type Result } from "../aim.ts";
import { cardsOf, type Card } from "../cards.ts";
import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import { plural, type Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { limits } from "../ingest/ratelimit.ts";
import { missingIn } from "../money/counted.ts";
import { placesShown } from "../places/credit.ts";
import { askOne } from "../query/ask.ts";
import { UNKNOWN } from "../query/attribution.ts";
import { boardOf, METRICS } from "../query/board.ts";
import { eventTitle } from "../query/conditions.ts";
import { askedOf, besides, namedIn, readFilters, sessionWhere, testsOf, type FilterName, type Filters } from "../query/filters.ts";
import { liveNow, liveToday, type LivePlace, type LiveToday } from "../query/live.ts";
import { listRows, outcomes, ratedOf, sinceText, type ListRow, type Outcome, type Outcomes } from "../query/outcomes.ts";
import { PAYING } from "../query/meaning.ts";
import { before, isoDate, type Range } from "../query/range.ts";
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

const hour = (at: Date) => at.toISOString().slice(0, 13);
const spanOf = ({ from, to }: Range, timezone: string) => { const last = new Date(to.getTime() - 1); return [hour(from), hour(last), isoDate(last, timezone)]; };
/** The part of a link that its numbers depend on. */
export type Asked = Pick<Opened, "id" | "site" | "viewer" | "shows">;
/**
 * The same question from two links with the same ticks has one answer. The first hour of a period and its last day stand in it,
 * because "today" is another question after midnight, and until yesterday another one than until now.
 */
export const asked = (what: string, { viewer, shows, site }: Asked, range: Range, filters: Filters, ...more: unknown[]) =>
  JSON.stringify([what, viewer.money, shows.includes("sources"), range.key, range.bucket, range.versus, ...spanOf(range, site.timezone), testsOf(filters).map(askedOf).sort(), ...more]);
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
export async function sharedFilters({ site, shows }: Pick<Asked, "site" | "shows">, cards: Card[], query: Record<string, unknown>): Promise<Filters | null> {
  const filters = readFilters(query, { accounts: true }), may = new Set<string>(shows.includes("filter") ? cards.flatMap(({ tabs }) => tabs.map(({ key }) => key)) : []);
  if (query.segment || !(Object.keys(filters) as FilterName[]).every(name => may.has(name) && namedIn(filters, name).length === 1)) return null;
  const events = namedIn(filters, "event"); if (!events.length) return filters;
  const unsaid = await unsaidEvents(site);
  return events.some(name => unsaid.has(name)) ? null : filters;
}
/** Events that are in no list here, and that nobody can ask for: those that the team hid, and those that say that somebody paid. The amounts say that, if anything does. */
const unsaidEvents = async (site: Pick<Site, "id">): Promise<Set<string>> => new Set([...PAYING, ...(await hiddenEvents(site.id))]);
async function isFew(site: Site, range: Range, filters: Filters): Promise<boolean> {
  if (!Object.keys(filters).length) return false;
  // The same days are read from totals as in the numbers themselves.
  const ahead = await aheadTo(site, range, { filters }), params = new Params(), zone = params.add(site.timezone), where = sessionWhere(params, site.id, visitsSince(site, range.from, ahead), range.to, filters), past = pastSql(params, site, range, { filters, ahead });
  const day = await askOne<{ n: number }>(site.id, `select coalesce(max(n), 0)::int as n from (select count(distinct s.visitor_id) as n from frondsight.sessions s where ${where} group by (s.started_at at time zone ${zone})::date union all select sum(d.visitors) from ${past.from} group by d.day) d`, params.values);
  return day!.n < CROWD;
}

/** Who pays, and how much, belongs together: without amounts the number of new customers stays out as well. */
const PAID: string[] = ["customers", "recurring", "payments", "revenue"] satisfies (keyof Outcome)[];
/** Whoever narrows a page singles out a group, and what a group paid can be the bill of one of them. So such a page says nothing about money. */
async function resultsFor({ site, viewer }: Asked, filters: Filters): Promise<{ any: boolean; seen: boolean; goal: string | null; results: Result[]; unpaid: boolean }> {
  const [has, called] = await Promise.all([setupState(site), titles(site.id)]), narrowed = Object.keys(filters).length > 0, money = viewer.money && !narrowed, aim = aimEvent(site.aim), goal = aim && !money && PAYING.has(aim) ? null : aim;
  const all = resultsOf(has, plural(site.account_noun), goal, called), results = all.filter(({ key }) => money || !PAID.includes(key));
  return { any: has.events || has.past, seen: has.visit || has.past, goal, results, unpaid: viewer.money && results.length < all.length };
}

/**
 * Beside which rows an amount may stand, by how many customers paid it: not where they are one or two, and not beside so many of
 * the others that the total less all of them is what one or two paid. Then the smallest of them stays silent as well.
 */
export function speak(numbers: [name: string, n: number][], whole: number): Set<string> {
  const able = numbers.filter(([, n]) => n >= FEWEST).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  let rest = whole - able.reduce((sum, [, n]) => sum + n, 0);
  while (able.length && rest > 0 && rest < FEWEST) rest += able.pop()![1];
  return new Set(able.map(([name]) => name));
}

/** A row as a stranger may read it, or nothing. What was paid is left at zero as long as it could be the bill of one or two customers. */
function told({ value, visitors, share, extra, imported, brought, called }: ListRow, results: Result[], amounts: { revenue: Set<string>; recurring: Set<string> }): ListRow | null {
  const enough = (brought?.customers ?? 0) >= FEWEST, may = (key: string) => (key === "revenue" || key === "recurring" ? amounts[key].has(value) : !PAID.includes(key) || enough);
  // Only what the page may show goes along, or its name alone would say that there is something.
  const made = Object.fromEntries(results.map(({ key }) => [key, brought && may(key) ? brought[key] : 0])) as Outcome;
  if (Math.max(visitors, made.leads ?? 0, made.signups ?? 0, made.goals ?? 0, made.customers ?? 0) < FEWEST && !(made.revenue && may("revenue"))) return null;
  return { value, visitors, share, ...(extra === undefined ? {} : { extra }), ...(imported === undefined ? {} : { imported }), ...(brought ? { brought: made } : {}), ...(called === undefined ? {} : { called }) };
}
/** What each row brought, as far as the page shows it. A list has the best rows of each figure in it, so one that is only there for what it earned would say so. */
const shownOf = (brought: Map<string, Outcome> | undefined, results: Result[]) => brought && new Map([...brought].map(([value, row]) => [value, Object.fromEntries(Object.entries(row).map(([key, n]) => [key, results.some(result => result.key === key) ? n : 0])) as unknown as Outcome]));
/** As in `choiceRows`: what is chosen in a list does not narrow the list itself, or nothing else could be chosen there. */
async function rowsOf({ site, viewer }: Asked, range: Range, key: BreakdownKey, filters: Filters, limit: number, results: Result[], goal: string | null, made?: Outcomes | null): Promise<ListRow[]> {
  const beside = key === "whole_link" ? filters : besides(filters, key), came = !results.length ? null : made && beside === filters ? made : await outcomes(site, range, { by: [key], filters: beside, goal, payers: true });
  const [hidden, names] = key === "event" ? await Promise.all([unsaidEvents(site), titles(site.id)]) : [];
  const rows = await listRows(site, range, key, { filters: beside, limit, brought: shownOf(came?.by.get(key), results), viewer, also: key === "whole_link" ? [] : namedIn(filters, key), hidden });
  // The same for a short list and a whole one, or the two together would say more than either.
  const amounts = {
    revenue: speak([...came?.payers?.get(key) ?? []].map(([value, who]) => [value, who.size]), came?.paying ?? 0),
    recurring: speak([...came?.by.get(key) ?? []].map(([value, { customers }]) => [value, customers]), came?.totals.customers ?? 0),
  };
  return rows.flatMap(row => told({ ...row, ...(names && row.value !== UNKNOWN && { called: eventTitle(row.value, names) }) }, results, amounts) ?? []);
}

export type SharedOverview = { any: false } | { any: true; few: true } | {
  any: true; few?: undefined; /** The amounts are left out, because the page is narrowed. */ unpaid: boolean; /** Something was paid in another currency and is in no sum. How much is not said, because it can be a single payment. */ apart: boolean; /** Whether visits were ever recorded, and not only what a server told. */ seen: boolean;
  metrics: { key: string; label: string; unit: "count" | "number" | "percent" | "seconds" | "money"; lowerIsBetter?: boolean; hint?: string }[]; results: Result[]; /** The day of the first visit, when the period began sooner. Rates count from there. */ since?: string; aim: string | null;
  /** What has to be said about days that are kept as totals. */ lines: string[]; turns: { at: number; text: string }[]; gaps: ReturnType<typeof gapsOf<BreakdownKey>>;
  board: ReturnType<typeof boardOf>; /** The first list of each card. */ lists: ListRow[][];
};
/**
 * The numbers of a page that somebody shared. Everything that its viewer must not see is left out here, before anything
 * leaves the server. For a minute everybody with the link gets the same answer, however many they are.
 */
export const sharedOverview = (it: Asked, range: Range, cards: Card[], filters: Filters = {}): Promise<SharedOverview> => kept(it.site.id, asked("share", it, range, filters), 60, async () => {
  anew(it);
  const { site } = it, { any, seen, goal, results, unpaid } = await resultsFor(it, filters), held = range.versus !== "none", keys = seen ? cards.map(({ tabs }) => tabs[0].key) : [];
  // Events of a server alone are none of these numbers.
  if (!any || (!seen && !results.length)) return { any: false };
  if (await isFew(site, range, filters)) return { any, few: true };
  const [web, came, past] = await Promise.all([webOverview(site, range, filters), results.length ? outcomes(site, range, { by: keys, filters, goal, payers: true }) : null, results.length && held ? outcomes(site, before(range), { filters, goal }) : null]), [part, pastPart] = await Promise.all([came && ratedOf(site, range, { filters, goal }, came), past && ratedOf(site, before(range), { filters, goal }, past)]);
  const [told, was, apart, ...lists] = await Promise.all([toldBy(site, range, { filters }), held ? toldBy(site, before(range), { filters }) : null, results.some(({ unit }) => unit === "money") ? missingIn(site, range) : null, ...keys.map(key => rowsOf(it, range, key, filters, 11, results, goal, came))]);
  const board = boardOf(range, web, came, past, { came: part, past: pastPart, unknown: undrawnPoints(range, site, told, was) }), shown = new Set<string>([...METRICS.map(({ key }) => key), "imported", ...results.flatMap(result => [result.key, `of:${result.key}`, ...(result.parts?.map(part => part.key) ?? [])])]);
  // The numbers of what is left out must not travel along unseen.
  const only = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).filter(([key]) => shown.has(key)));
  return {
    any, unpaid, apart: !!apart, seen, metrics: seen ? METRICS : results.map(({ key, label, unit, hint }) => ({ key, label, unit, hint })), results: seen ? results : [], since: sinceText(part, web.totals.visitors, site.timezone), aim: mainResult(results, site.aim),
    lines: seen ? linesOf({ now: told, was, filters, per: range.bucket, noun: site.account_noun }).map(({ text }) => text) : [], turns: seen ? turnPoints(range, site, told) : [], gaps: gapsOf(told, cards.flatMap(({ tabs }) => tabs.map(({ key }) => key)), filters),
    board: { totals: only(board.totals), previousTotals: only(board.previousTotals), points: board.points.map(point => ({ ...point, values: only(point.values), previous: only(point.previous) })) }, lists,
  };
});
/** One list of that page, short or whole. */
export const sharedList = (it: Asked, range: Range, key: BreakdownKey, filters: Filters, limit: number): Promise<ListRow[]> => kept(it.site.id, asked("share list", it, range, filters, key, limit), 60, async () => {
  anew(it);
  const { goal, results } = await resultsFor(it, filters);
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
