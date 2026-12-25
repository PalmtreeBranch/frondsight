import type { Site } from "../core/sites.ts";
import { hiddenEvents } from "../event-names.ts";
import type { Viewer } from "../share/view.ts";
import { ask } from "./ask.ts";
import { credit, type Model } from "./attribution-math.ts";
import { answers, asideOf, cutsOf, early, firstVisit, load, NONE, paidPart, pathOf, pricedFrom, spendByDay, UNKNOWN, wayTo, type Ads, type Priced, type Step, type StepBy } from "./attribution.ts";
import { besides, namedIn, meanwhile, wantsVisit, type Filters } from "./filters.ts";
import { slotAt, type Range } from "./range.ts";
import { breakdown, isOptional, type BreakdownKey, type BreakdownRow } from "./web.ts";

/** What visits can bring. The names are those of the page about sources, and the numbers are the same. */
export const FIGURES = ["leads", "signups", "goals", "customers", "recurring", "payments", "revenue"] as const;
export type Figure = (typeof FIGURES)[number];
export type Outcome = Record<Figure, number>;
/** Revenue in its parts, see `money.ts`. `repeat` is all that was not new: `renewed`, `changed` and `other`. */
export type OutcomePoint = Outcome & Record<"fresh" | "renewed" | "changed" | "other" | "repeat" | "refunds", number>;
export interface Outcomes {
  totals: OutcomePoint;
  /** The same for each point of the chart, in the order of `slotsOf`. */
  points: OutcomePoint[];
  /** What each value of a list brought. */
  by: Map<BreakdownKey, Map<string, Outcome>>;
  /** Who paid, for each value of a list, when somebody asked for that. */
  payers?: Map<BreakdownKey, Map<string, Set<string>>>;
  /** How many paid in all, when somebody asked for that. */
  paying?: number;
  /** As in `MoneyTotals`. */
  aside: number;
  /** What went to ads, and what the channels earned that it went to, when somebody asked for that. Null when no cost is known. Hours have no points, because costs are known for whole days. */
  ads?: Ads & { points: Ads[] | null } | null;
  truncated: boolean;
}

const nothing = (): Outcome => ({ leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, payments: 0, revenue: 0 });
export const blank = (): OutcomePoint => ({ ...nothing(), fresh: 0, renewed: 0, changed: 0, other: 0, repeat: 0, refunds: 0 });

/**
 * What the visits brought that pass the filters, in all, over time, and for every value of the lists in `by`. All of it goes
 * to one visit of each way, which `model` picks, by default the first. That visit can be older than the period.
 *
 * A page and an event get what the visits brought in which they were seen. So a row always says what the whole report says
 * once it is narrowed to that row. The rows of these two lists add up to more than the total, because a visit has many pages.
 */
export const outcomes = async (site: Site, range: Range, options: Asked = {}): Promise<Outcomes> => { const { made, whole } = await bring(site, range, options); await whole(); return made; };
/** The same in two steps: the `figures` first, and the `lists` when every visit was looked at again for its pages and events. */
export function broughtBy(site: Site, range: Range, options: Asked = {}): { figures: Promise<Outcomes>; lists: Promise<Outcomes> } {
  const first = bring(site, range, options), figures = first.then(({ made }) => made), lists = first.then(async ({ made, whole }) => { await whole(); return made; });
  // Whoever asks for the lists says what became of them, and that may be later.
  lists.catch(() => {});
  return { figures, lists };
}

/** The part of what came that a rate may hold against visitors. `since` is the first visit of all, and null when there was none. */
export interface Rated { since: Date | null; totals: OutcomePoint; points: OutcomePoint[]; ads?: Outcomes["ads"] }
/**
 * A rate counts only the days of which both sides are known. Sales of three years against the visitors since this morning would
 * say nothing, so what came before the first visit stays out of it. Null when that is nothing, because the period began later.
 * Whoever needs only the sums leaves `came` out.
 */
export async function ratedOf(site: Site, range: Range, options: Pick<Asked, "filters" | "goal" | "model" | "renewals" | "ads">, came: Pick<Outcomes, "points" | "ads"> = { points: [] }): Promise<Rated | null> {
  const since = await firstVisit(site);
  if (since && since <= range.from) return null;
  const none = came.points.map(blank);
  // Without a single visit there are no rates. What ads brought needs none, when a server says where accounts come from.
  if (!since || since >= range.to) return { since, totals: blank(), points: none, ads: since ? null : came.ads };
  // The points end with the period, and those before the first visit have nothing.
  const { totals, points, ads } = await outcomes(site, { ...range, from: since }, options);
  return { since, totals, points: [...none.slice(points.length), ...points], ads: ads && { ...ads, points: ads.points && [...none.slice(points.length).map(() => ({ spent: 0, earned: 0 })), ...ads.points] } };
}

/** The day from which on rates count, for a box that has one. Nothing where they count the whole period, or where nobody came. */
export const sinceText = (part: Rated | null | undefined, visitors: number, timeZone: string) => (part?.since && visitors > 0 ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(part.since) : undefined);

interface Asked { by?: readonly BreakdownKey[]; filters?: Filters; goal?: string | null; model?: Model; payers?: boolean; /** Whether renewals count, see `moneyOf`. */ renewals?: boolean; /** Also what ads cost and earned. */ ads?: boolean }
/** `whole` fills in the lists of pages and events, which are empty until then. */
async function bring(site: Site, range: Range, options: Asked): Promise<{ made: Outcomes; whole: () => Promise<void> }> {
  const { by = [], filters = {}, goal = null, model = "first", renewals = true } = options, narrowed = wantsVisit(filters);
  const plain = by.filter((key): key is Exclude<BreakdownKey, "page" | "event"> => key !== "page" && key !== "event") satisfies StepBy[], deep = by.filter(key => key === "page" || key === "event");
  // Which channel earned something is only known of those who are followed, so the costs come first.
  const costs = options.ads ? await spendByDay(site, range, filters) : [], weighed: Priced = { paid: costs.length ? new Map(costs.map(({ channel, amount }) => [channel, amount])) : null, from: costs.length ? await pricedFrom(site, filters) : new Map(), first: 0 };
  const { people, payments, customers, signups, goals, leads, truncated, slots } = await load(site, range, { by: plain, filters, goal, signups: true, leads: true, visits: deep.length > 0, ways: costs.length > 0, renewals, cuts: cutsOf(weighed) });

  const totals = blank(), points = slots.map(blank), lists = new Map(by.map(key => [key, new Map<string, Outcome>()])), visits = new Map<string, Outcome>();
  const payers = options.payers ? new Map(by.map(key => [key, new Map<string, Set<string>>()])) : undefined, paidIn = new Map<string, Set<string>>(), paying = new Set<string>(), some = () => new Set<string>();
  const of = <T>(map: Map<string, T>, key: string, make: () => T) => { const found = map.get(key); if (found) return found; const made = make(); map.set(key, made); return made; };
  const when = (at: number) => slotAt(slots, at);
  /** Counts something for the visits on its way that get the credit. `amounts` can hold several figures at once. */
  const give = (amounts: Partial<OutcomePoint>, path: Step[], slot: number, payer?: string) => {
    if (!path.length && narrowed) return;
    // Of something without a known visit, no list can say more.
    const shares = path.length ? credit(path, model).flatMap((weight, i) => (weight && path[i].inside ? [{ weight, step: path[i] }] : [])) : [{ weight: 1, step: null }];
    for (const { weight, step } of shares) {
      const said = step && answers(plain, step.values), rows = [totals, points[slot], ...plain.map((key, n) => of(lists.get(key)!, said?.[n] ?? UNKNOWN, nothing)), ...(!deep.length ? [] : step?.visit ? [of(visits, step.visit, nothing)] : deep.map(key => of(lists.get(key)!, UNKNOWN, nothing)))];
      for (const [name, amount] of Object.entries(amounts)) for (const row of rows) if (name in row) row[name as Figure] += amount * weight;
      if (!payers || payer === undefined) continue;
      paying.add(payer);
      plain.forEach((key, n) => of(payers.get(key)!, said?.[n] ?? UNKNOWN, some).add(payer));
      if (step?.visit) of(paidIn, step.visit, some).add(payer); else for (const key of deep) of(payers.get(key)!, UNKNOWN, some).add(payer);
    }
  };
  const way = (who: string | null, end: number) => { const person = who === null ? undefined : people.get(who); return person ? pathOf(person, end) : []; };
  for (const lead of leads) give({ leads: 1 }, wayTo(lead, people), when(lead.at));
  for (const [who, at] of signups) give({ signups: 1 }, way(who, at), when(at));
  for (const [who, at] of goals) give({ goals: 1 }, way(who, at), when(at));
  for (const { who, at, monthly } of customers) give({ customers: 1, recurring: monthly }, way(who, at), when(at));
  // A payment counts for the way that made its payer a customer, whenever it comes in.
  for (const { who, won, slot, revenue, gross, fresh, renewed, changed, other, refunds, count } of payments) if (gross || refunds) give({ revenue, fresh, renewed, changed, other, repeat: gross - fresh, refunds, payments: count }, won === null ? [] : way(who, won), slot, who ?? "");

  const spent = costs.reduce((sum, { amount }) => sum + amount, 0), ads: Outcomes["ads"] = spent > 0 ? { spent, earned: 0, points: range.bucket === "hour" || range.bucket === "minute" ? null : slots.map(() => ({ spent: 0, earned: 0 })) } : null;
  if (ads) {
    for (const { noon, amount } of costs) { const point = ads.points?.[when(noon)]; if (point) point.spent += amount; }
    let before = 0;
    for (const { who, won, slot, revenue, from } of payments) { const path = won === null ? [] : way(who, won), earned = revenue * paidPart(path, model, weighed, from), point = ads.points?.[slot]; ads.earned += earned; before += revenue * paidPart(path, model, weighed, from, true); if (point) point.earned += earned; }
    Object.assign(ads, early(before));
  }

  const whole = async () => { if (visits.size) await Promise.all(deep.map(async key => {
    const rows = lists.get(key)!, seen = await ask<{ id: string; value: string }>(site.id,
      `select distinct e.session_id::text as id, ${key === "page" ? "e.path" : "e.name"} as value from frondsight.events e where e.site_id = $1 and e.session_id = any($2::uuid[]) and e.name ${key === "page" ? "=" : "<>"} '$pageview'${key === "page" ? "" : `
       union select v.id::text, e.name from frondsight.sessions v join frondsight.events e on ${meanwhile("e", "v")} where v.site_id = $1 and v.id = any($2::uuid[]) and e.site_id = $1 and e.name <> '$pageview'`}`, [site.id, [...visits.keys()]]);
    for (const { id, value } of seen) if (value !== null) { const row = of(rows, value, nothing), brought = visits.get(id)!; for (const figure of FIGURES) row[figure] += brought[figure]; if (payers) for (const who of paidIn.get(id) ?? []) of(payers.get(key)!, value, some).add(who); }
  })); };
  return { made: { totals, points, by: lists, ...(payers ? { payers, paying: paying.size } : {}), aside: asideOf(payments, narrowed), ...(options.ads ? { ads } : {}), truncated }, whole };
}

export interface ListRow extends BreakdownRow { brought?: Outcome; /** What the row is called, for somebody who is not told what the other events of the site are called. */ called?: string }
/**
 * The rows that a list needs, whichever of its columns it is sorted by: those with the most visitors, those that brought the
 * most of anything, and last what came without a known visit. `viewer` is who asks, see `breakdown`.
 */
async function allRows(site: Site, range: Range, key: BreakdownKey, options: { filters?: Filters; limit?: number; brought?: Map<string, Outcome>; viewer?: Pick<Viewer, "kind" | "accounts">; /** Values that must not be missing. */ also?: string[]; /** Events that somebody took out of lists. */ hidden?: Set<string> } = {}): Promise<ListRow[]> {
  const { filters = {}, limit = 100, brought, viewer, also = [] } = options;
  if (!brought) return breakdown(site, range, key, filters, limit, also, viewer);
  const known = [...brought].filter(([value]) => value !== UNKNOWN && !(value === NONE && isOptional(key)));
  const most = new Set(FIGURES.flatMap(figure => known.filter(([, row]) => row[figure]).sort((a, b) => b[1][figure] - a[1][figure] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([value]) => value)));
  const rows: ListRow[] = (await breakdown(site, range, key, filters, limit, [...most, ...also], viewer)).map(row => { most.delete(row.value); return { ...row, brought: brought.get(row.value) ?? nothing() }; });
  // Whoever paid now may have come long before this period, over something that brought nobody in it.
  for (const value of most) rows.push({ value, visitors: 0, share: 0, ...(key === "page" || key === "event" ? { extra: 0 } : {}), brought: brought.get(value)! });
  const rest = brought.get(UNKNOWN);
  if (rest && FIGURES.some(figure => rest[figure])) rows.push({ value: UNKNOWN, visitors: 0, share: 0, brought: rest });
  return rows;
}
/** A hidden event is counted all the same, so it only leaves the list, and one that was asked for by name stays. */
export async function listRows(...[site, range, key, options = {}]: Parameters<typeof allRows>): Promise<ListRow[]> {
  const { hidden, limit = 100, also = [] } = options;
  if (key !== "event" || !hidden?.size) return allRows(site, range, key, options);
  return (await allRows(site, range, key, { ...options, limit: limit + hidden.size })).filter(row => !hidden.has(row.value) || also.includes(row.value)).slice(0, options.brought ? undefined : limit);
}

/**
 * The rows of a list to choose from, such as a card of the overview. What is chosen already is among them, and so is what else
 * there is to choose. `brought` is there when the page has worked it out for all its lists with these filters.
 */
export async function choiceRows(site: Site, range: Range, key: BreakdownKey, options: { filters: Filters; limit: number; results: boolean; goal?: string | null; renewals?: boolean; brought?: Promise<Outcomes> | null; viewer: Pick<Viewer, "kind" | "accounts"> }): Promise<ListRow[]> {
  const { filters: given, limit, results, goal, renewals, viewer } = options, filters = key === "whole_link" ? given : besides(given, key), made = !results ? null : options.brought && filters === given ? options.brought : outcomes(site, range, { by: [key], filters, goal, renewals });
  return listRows(site, range, key, { filters, limit, brought: (await made)?.by.get(key), viewer, also: key === "whole_link" ? [] : namedIn(given, key), hidden: key === "event" ? await hiddenEvents(site.id) : undefined });
}
