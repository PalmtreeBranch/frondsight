import type { Site } from "../core/sites.ts";
import { credit, type Model } from "../query/attribution-math.ts";
import { load, NONE, pathOf, wayTo, type Step } from "../query/attribution.ts";
import { testsOf, type Filters } from "../query/filters.ts";
import { isoDate, type Range } from "../query/range.ts";
import { answerTo, LINES } from "./answers.ts";
import { openSearch } from "./connection.ts";
import { askable, holds, isPage, narrowed } from "./filters.ts";
import { googleDay, isSearchProblem, type Line } from "./google.ts";
import { LONGEST, pagesPattern, type Property } from "./property.ts";
import type { SearchReport, SearchRow } from "./terms.ts";

/**
 * What the visitors brought who came from Google's search. By page that is what our own numbers say. Google tells nobody which
 * person typed what, so by term it can only be estimated: what a page brought is shared out over the terms that brought clicks
 * to that page, by their clicks. Whoever shows it has to call it an estimate.
 */
export interface Worth { leads: number; signups: number; customers: number; revenue: number }
const FIGURES = ["leads", "signups", "customers", "revenue"] as const;
const nothing = (): Worth => ({ leads: 0, signups: 0, customers: 0, revenue: 0 });
const add = (to: Worth, what: Partial<Worth>, times = 1) => { for (const figure of FIGURES) to[figure] += (what[figure] ?? 0) * times; };
export const isWorth = (worth: Worth) => FIGURES.some(figure => worth[figure] !== 0);

/** The hosts of Google's search. The same as in lib/ingest/channel.ts, where they decide about the channel. */
const GOOGLE = /^(?:(?:images|lens|cse|encrypted|search|m)\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$|^com\.google\.android\.googlequicksearchbox$/;
export interface Origin { referrer_host: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null }
/** Whether a visit came from the list of answers at Google. A click on an ad comes from the same host, but its mark or its tags say what it was. */
export const fromGoogle = ({ referrer_host, utm_source, utm_medium, utm_campaign }: Origin): boolean =>
  referrer_host !== null && GOOGLE.test(referrer_host) && (utm_medium === "organic" || (utm_source === null && utm_medium === null && utm_campaign === null));

export interface SearchWorth {
  /** What our own numbers say. */ total: Worth; pages: Map<string, Worth>;
  /** The estimate. */ terms: Map<string, Worth>; /** What no term can be named for. */ unknown: Worth;
  /** Why there is no estimate, in words for the page. */ problem: string | null; /** There was more than could be looked through. */ truncated: boolean;
}

/** `filters` are those of the report beside it. What Google cannot follow is left out here as well, so that both speak of the same people. */
export async function searchWorth(site: Site, range: Range, { filters = {}, model = "first", renewals = true, now = new Date(), signal }: { filters?: Filters; model?: Model; renewals?: boolean; now?: Date; signal?: AbortSignal } = {}): Promise<SearchWorth> {
  const tests = testsOf(filters), places = tests.filter(({ key }) => isPage(key)), known = Object.fromEntries(Object.entries(filters).filter(([key]) => /^~?(country|device)(\.|$)/.test(key))) as Filters;
  const { people, payments, customers, signups, leads, truncated } = await load(site, range, { by: ["entry", "referrer", "utm_source", "utm_medium", "utm_campaign"], filters: known, signups: true, leads: true, renewals });
  const total = nothing(), pages = new Map<string, Worth>(), way = (who: string | null, end: number) => { const person = who === null ? undefined : people.get(who); return person ? pathOf(person, end) : []; };
  const give = (what: Partial<Worth>, path: Step[]) => credit(path, model).forEach((weight, i) => {
    const said = path[i].values.map(value => (value === NONE ? null : value)), [page, referrer_host, utm_source, utm_medium, utm_campaign] = said;
    if (!weight || !path[i].inside || !fromGoogle({ referrer_host, utm_source, utm_medium, utm_campaign }) || !places.every(test => holds(page, test))) return;
    add(total, what, weight);
    if (page === null) return;
    if (!pages.has(page)) pages.set(page, nothing());
    add(pages.get(page)!, what, weight);
  });
  for (const lead of leads) give({ leads: 1 }, wayTo(lead, people));
  for (const [who, at] of signups) give({ signups: 1 }, way(who, at));
  for (const { who, at } of customers) give({ customers: 1 }, way(who, at));
  for (const { who, won, revenue } of payments) if (won !== null) give({ revenue }, way(who, won));

  const found: SearchWorth = { total, pages, terms: new Map(), unknown: { ...total }, problem: null, truncated };
  if (![...pages.values()].some(isWorth)) return found;
  try {
    const { connection, property } = await openSearch(site), { groups, nothing: none } = askable(filters, property), today = googleDay(now), from = isoDate(range.from, site.timezone), last = isoDate(new Date(range.to.getTime() - 1), site.timezone);
    if (none || from > today) return found;
    const question = { startDate: from, endDate: last < today ? last : today, dimensionFilterGroups: narrowed(groups, { dimension: "page", operator: "includingRegex", expression: patternOf(property, pages) }), aggregationType: "byPage" as const, rowLimit: LINES };
    const clicks = await answerTo(connection, { ...question, dimensions: ["page"] }, signal), terms = await answerTo(connection, { ...question, dimensions: ["page", "query"] }, signal);
    found.terms = shareOut(pages, clicks.lines, terms.lines);
    for (const worth of found.terms.values()) add(found.unknown, worth, -1);
  } catch (error) { if (!isSearchProblem(error)) throw error; found.problem = error.message; }
  return found;
}

/** The pages that brought the most, as many as fit into one expression. */
function patternOf(property: Property, pages: Map<string, Worth>): string {
  const most = [...pages].filter(([, worth]) => isWorth(worth)).sort(([a, x], [b, y]) => y.revenue - x.revenue || y.customers - x.customers || y.signups - x.signups || y.leads - x.leads || (a < b ? -1 : 1)).map(([page]) => page);
  let few = Math.min(most.length, 100), pattern = pagesPattern(property.hosts, most.slice(0, few));
  while (pattern.length > LONGEST && few > 1) pattern = pagesPattern(property.hosts, most.slice(0, few = Math.floor(few * .8)));
  return pattern;
}

/** What each page brought, by the clicks of its terms. What belongs to terms that Google keeps to itself stays out. */
export function shareOut(pages: ReadonlyMap<string, Worth>, clicks: readonly Line[], terms: readonly Line[]): Map<string, Worth> {
  const all = new Map(clicks.map(([[page], count]) => [page, count])), named = new Map<string, number>(), found = new Map<string, Worth>();
  for (const [[page], count] of terms) named.set(page, (named.get(page) ?? 0) + count);
  for (const [[page, term], count] of terms) {
    const worth = pages.get(page), of = Math.max(all.get(page) ?? 0, named.get(page)!);
    if (!worth || !count || !isWorth(worth)) continue;
    if (!found.has(term)) found.set(term, nothing());
    add(found.get(term)!, worth, count / of);
  }
  return found;
}

export interface WorthRow extends SearchRow { worth: Worth | null }
/** The rows of a report with what they brought, and the same for the row that holds the rest. For pages these are our own numbers, for terms an estimate, and for other lists there is nothing. */
export function withWorth(report: SearchReport, { pages, terms, total }: SearchWorth): { rows: WorthRow[]; rest: Worth | null; estimate: boolean } {
  const by = report.by === "page" ? pages : report.by === "query" ? terms : null, rest = { ...total };
  const rows = report.rows.map(row => { const worth = by && (by.get(row.value ?? "") ?? nothing()); if (worth) add(rest, worth, -1); return { ...row, worth }; });
  return { rows, rest: by && rest, estimate: report.by === "query" };
}
