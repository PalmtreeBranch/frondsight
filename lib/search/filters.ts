import { NONE, testsOf, type FilterKey, type Filters, type FilterTest } from "../query/filters.ts";
import { COUNTRIES, NOWHERE } from "./countries.ts";
import { LONGEST, pagesPattern, textPattern, wholeSite, type Property } from "./property.ts";

/** What Google can group by and narrow down to. Of campaigns, browsers and customers it knows nothing. */
export type SearchDimension = "date" | "query" | "page" | "country" | "device";
export interface GoogleFilter { dimension: SearchDimension; operator: "equals" | "notEquals" | "includingRegex" | "excludingRegex"; expression: string }
export interface GoogleGroup { groupType: "and"; filters?: GoogleFilter[]; filterLists?: { dimension: "country" | "device"; expressions: string[] }[] }
export interface Asked {
  /** For `dimensionFilterGroups`. */ groups: GoogleGroup[];
  /** The filters that Google cannot follow. Whoever shows the numbers has to say so. */ left: FilterKey[];
  /** The filters shut everything out, so there is nothing to ask. */ nothing: boolean;
}

export const DEVICES: ReadonlyMap<string, string> = new Map([["DESKTOP", "Desktop"], ["MOBILE", "Mobile"], ["TABLET", "Tablet"]]);

/** Whether a value that is known passes a filter. The same rules as in the questions to our own tables, where a page can end in a star. */
export function holds(value: string | null, { key, test, values }: Pick<FilterTest, "key" | "test" | "values">): boolean {
  if (test === "not" || test === "hasnt") return !holds(value, { key, test: test === "not" ? "is" : "has", values });
  if (value === null) return test === "is" && values.includes(NONE);
  if (test === "has") return values.some(wanted => value.toLowerCase().includes(wanted.toLowerCase()));
  return values.some(wanted => value === wanted || (isPage(key) && wanted.endsWith("*") && (value.startsWith(wanted.slice(0, -1)) || (/.\/\*$/.test(wanted) && value === wanted.slice(0, -2)))));
}
export const isPage = (key: FilterKey) => key === "page" || key === "entry";
/** What is true of every click that Search Console counts. A filter that lets it through changes nothing, and any other asks for what Google does not know. */
const ALWAYS: Partial<Record<FilterKey, string | null>> = { channel: "Organic search", referrer: "google.com", utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null };

/** Countries and devices come from a list that is known, so every test becomes the names that pass it. */
function listed(dimension: "country" | "device", names: ReadonlyMap<string, string>, tests: FilterTest[]): { nothing: boolean; filters: GoogleFilter[]; list?: { dimension: "country" | "device"; expressions: string[] } } {
  const all: [string, string | null][] = [...names, ...(dimension === "country" ? [[NOWHERE, null] as [string, null]] : [])], passing = all.filter(([, ours]) => tests.every(test => holds(ours, test))).map(([theirs]) => theirs), out = all.map(([theirs]) => theirs).filter(name => !passing.includes(name));
  if (!passing.length) return { nothing: true, filters: [] };
  // Whatever is only left out is named as such. So a country that Google adds tomorrow still counts.
  if (tests.every(({ test }) => test === "not" || test === "hasnt") && out.length <= 50) return { nothing: false, filters: out.map(expression => ({ dimension, operator: "notEquals", expression })) };
  return passing.length === 1 ? { nothing: false, filters: [{ dimension, operator: "equals", expression: passing[0] }] } : { nothing: false, filters: [], list: { dimension, expressions: passing } };
}

/** The filters of a report in Google's words. A page here is the one that Google led to, whether the report asks for the first page of a visit or for any. */
export function askable(filters: Filters, property: Property): Asked {
  const left = new Set<FilterKey>(), mine: GoogleFilter[] = [], lists: NonNullable<GoogleGroup["filterLists"]> = [], known = { country: [] as FilterTest[], device: [] as FilterTest[] };
  let nothing = false;
  for (const item of testsOf(filters)) {
    const { key, test, values } = item;
    if (key === "country" || key === "device") { known[key].push(item); continue; }
    if (isPage(key)) {
      const without = test === "not" || test === "hasnt", real = values.filter(value => value !== NONE);
      if (!real.length) { if (!without) nothing = true; continue; }
      const expression = test === "is" || test === "not" ? pagesPattern(property.hosts, real) : textPattern(property.hosts, real);
      if (expression.length > LONGEST) left.add(key); else mine.push({ dimension: "page", operator: without ? "excludingRegex" : "includingRegex", expression });
    } else if (!(key in ALWAYS) || !holds(ALWAYS[key]!, item)) left.add(key);
  }
  for (const [dimension, names] of [["country", COUNTRIES], ["device", DEVICES]] as const) if (known[dimension].length) {
    const found = listed(dimension, names, known[dimension]);
    nothing ||= found.nothing;
    mine.push(...found.filters);
    if (found.list) lists.push(found.list);
  }
  // A pattern that lets pages in names the hosts already.
  if (property.narrowed && !mine.some(({ dimension, operator }) => dimension === "page" && operator === "includingRegex")) mine.unshift({ dimension: "page", operator: "includingRegex", expression: wholeSite(property.hosts) });
  return { groups: mine.length || lists.length ? [{ groupType: "and", ...(mine.length ? { filters: mine } : {}), ...(lists.length ? { filterLists: lists } : {}) }] : [], left: [...left], nothing };
}
/** One more condition for the same question. */
export const narrowed = (groups: GoogleGroup[], filter: GoogleFilter): GoogleGroup[] => [{ ...(groups[0] ?? { groupType: "and" }), filters: [...(groups[0]?.filters ?? []), filter] }];
