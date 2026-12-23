import type { Params } from "../core/db.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { tidyTag } from "../links.ts";
import { fromProvider } from "../payments/names.ts";

/** The visit carried no such value, for example no campaign. */
export const NONE = "(none)";

/** Dimensions of a visit that a report can be narrowed by. The keys are also the URL parameters. */
export const DIMENSIONS = {
  channel: { label: "Channel", column: "channel" },
  referrer: { label: "Referrer", column: "referrer_host" },
  utm_source: { label: "Campaign source", column: "utm_source" },
  utm_medium: { label: "Campaign medium", column: "utm_medium" },
  utm_campaign: { label: "Campaign", column: "utm_campaign" },
  utm_content: { label: "Ad or link", column: "utm_content" },
  utm_term: { label: "Search term", column: "utm_term" },
  entry: { label: "Entry page", column: "entry_path" },
  exit: { label: "Exit page", column: "exit_path" },
  country: { label: "Country", column: "country" },
  region: { label: "Region", column: "region" },
  city: { label: "City", column: "city" },
  device: { label: "Device", column: "device" },
  browser: { label: "Browser", column: "browser" },
  os: { label: "System", column: "os" },
} as const;

export type Dimension = keyof typeof DIMENSIONS;
/**
 * What a visit called `alias` says about a dimension. The same region or city stands in many countries, so both are written
 * with where they lie: "SE:Stockholm", and for a city with its region, which can be empty: "US:Illinois:Springfield".
 */
export const columnOf = (key: Dimension, alias: string): string => (key === "region" ? `(${alias}.country || ':' || ${alias}.region)`
  : key === "city" ? `(${alias}.country || ':' || coalesce(${alias}.region, '') || ':' || ${alias}.city)` : `${alias}.${DIMENSIONS[key].column}`);
/** The parts of such a name. No name of a region or a city holds a colon. */
export function placeIn(key: "region" | "city", value: string): { country: string; region: string | null; city: string | null } { const [country, region = "", city = ""] = value.split(":"); return { country, region: region || null, city: key === "city" ? city : null }; }
export type FilterKey = Dimension | "page" | "event";
export const FILTER_KEYS = [...Object.keys(DIMENSIONS), "page", "event"] as FilterKey[];
export const filterLabel = (key: FilterKey) => (key === "page" ? "Page" : key === "event" ? "Event" : DIMENSIONS[key].label);

/** How a filter compares. It stands behind the name, as in "channel.not", and a name alone means that the value is the same. */
export const TESTS = { is: "is", not: "is not", has: "contains", hasnt: "does not contain" } as const;
export type Test = keyof typeof TESTS;
export type FilterName = FilterKey | `${FilterKey}.${Exclude<Test, "is">}`;
/**
 * What a report is narrowed by. An address, a question over the API and this all write it the same way, for example
 * {"channel": "Email", "page.has": ["/blog", "/docs"]}. A visit has to pass every filter, with any one of its values.
 */
export type Filters = Partial<Record<FilterName, string | string[]>>;
export interface FilterTest { name: FilterName; key: FilterKey; test: Test; values: string[] }

export const filterName = (key: FilterKey, test: Test = "is"): FilterName => (test === "is" ? key : `${key}.${test}`);
const NAMES = FILTER_KEYS.flatMap(key => (Object.keys(TESTS) as Test[]).map(test => ({ name: filterName(key, test), key, test })));
export const FILTER_NAMES = NAMES.map(({ name }) => name);
const MOST = 50;

export function readFilters(input: URLSearchParams | Record<string, unknown>): Filters {
  const filters: Filters = {};
  for (const { name, key, test } of NAMES) {
    const given = input instanceof URLSearchParams ? input.getAll(name) : input[name], tidy = key.startsWith("utm_") && (test === "is" || test === "not");
    const values = [...new Set((Array.isArray(given) ? given : [given]).flatMap(value => (typeof value === "string" && value.trim() ? [tidy ? tidyTag(value.slice(0, 300)) : value.slice(0, 300)] : [])))].slice(0, MOST);
    if (values.length) filters[name] = values.length > 1 ? values : values[0];
  }
  return filters;
}

/** The filters one by one, in the order in which they are offered. */
export const testsOf = (filters: Filters): FilterTest[] => NAMES.flatMap(({ name, key, test }) => { const value = filters[name]; return value === undefined ? [] : [{ name, key, test, values: Array.isArray(value) ? value : [value] }]; });

/** Something somebody did. A renewal that a payment provider collects by itself says nothing about whether the product is used. */
export const isActivity = (alias: string) => `not ${fromProvider(alias)} and ${alias}.name not in ('${LIFECYCLE.join("', '")}')`;
/** Accounts marked "exclude from reports" (your own, demos, tests) are left out of every number. */
export const notExcluded = (alias: string) => `not exists (select 1 from frondsight.accounts x where x.site_id = ${alias}.site_id and x.id = ${alias}.account_id and x.excluded)`;

/**
 * For the events in visits that began at `from` or later. Nothing in a visit is older than the visit, so everything before can
 * stay unread. Only a lead can bring an older time of its own.
 */
export const eventsSince = (alias: string, from: string, leads: boolean) => (leads ? `(${alias}.ts >= ${from} or ${alias}.name = 'lead')` : `${alias}.ts >= ${from}`);

/** What stands in the text itself and does not mean "anything" there. */
const literal = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const PATHS: FilterKey[] = ["page", "entry", "exit"];

/**
 * Whether a column passes a filter. Without a value it passes only the filters that say what must not be there. The same holds
 * for a `column` that is null, because the table has none that could be compared. `*` at the end of a page is every page below it.
 */
export function passes(params: Params, column: string | null, { key, test, values }: Pick<FilterTest, "key" | "test" | "values">): string {
  if (test === "not" || test === "hasnt") return column === null ? "true" : `(${passes(params, column, { key, test: test === "not" ? "is" : "has", values })}) is not true`;
  if (column === null) return "false";
  if (test === "has") return `${column} ilike any(${params.add(values.map(value => `%${literal(value)}%`))}::text[])`;
  const exact: string[] = [], below: string[] = [], parts: string[] = [];
  for (const value of values) {
    if (value === NONE) parts.push(`${column} is null`);
    else if (PATHS.includes(key) && value.endsWith("*")) { const start = value.slice(0, -1); below.push(`${literal(start)}%`); if (/.\/$/.test(start)) exact.push(start.slice(0, -1)); }
    else exact.push(value);
  }
  if (exact.length) parts.push(exact.length > 1 ? `${column} = any(${params.add(exact)}::text[])` : `${column} = ${params.add(exact[0])}`);
  if (below.length) parts.push(`${column} like any(${params.add(below)}::text[])`);
  return parts.length > 1 ? `(${parts.join(" or ")})` : parts[0];
}

/**
 * One test per filter, for a row of sessions called `alias`. A page and an event are looked for among everything in the visit.
 * `from` is the parameter that says since when the visits began, if that is asked for too.
 */
export const filterSql = (params: Params, filters: Filters, alias = "s", from?: string): string[] => testsOf(filters).map(({ key, test, values }) => {
  if (key !== "page" && key !== "event") return passes(params, columnOf(key, alias), { key, test, values });
  const without = test === "not" || test === "hasnt", part = test === "has" || test === "hasnt", found = passes(params, key === "page" ? "f.path" : "f.name", { key, test: test === "not" ? "is" : test === "hasnt" ? "has" : test, values });
  const leads = key === "event" && values.some(value => (part ? "lead".includes(value.toLowerCase()) : value === "lead"));
  return `${without ? "not " : ""}exists (select 1 from frondsight.events f where f.site_id = ${alias}.site_id and f.session_id = ${alias}.id${key === "page" ? " and f.name = '$pageview'" : ""} and ${found}${from ? ` and ${eventsSince("f", from, leads)}` : ""})`;
});

export function sessionWhere(params: Params, siteId: string, from: Date, to: Date, filters: Filters, alias = "s"): string {
  const site = params.add(siteId), start = params.add(from), end = params.add(to);
  return [`${alias}.site_id = ${site}`, `${alias}.started_at >= ${start}`, `${alias}.started_at < ${end}`, notExcluded(alias), ...filterSql(params, filters, alias, start)].join(" and ");
}
