import type { Params } from "../core/db.ts";

/** Dimensions of a visit that a report can be narrowed by. The keys are also the URL parameters. */
export const DIMENSIONS = {
  channel: { label: "Channel", column: "channel" },
  referrer: { label: "Referrer", column: "referrer_host" },
  utm_source: { label: "Campaign source", column: "utm_source" },
  utm_medium: { label: "Campaign medium", column: "utm_medium" },
  utm_campaign: { label: "Campaign", column: "utm_campaign" },
  entry: { label: "Entry page", column: "entry_path" },
  exit: { label: "Exit page", column: "exit_path" },
  country: { label: "Country", column: "country" },
  device: { label: "Device", column: "device" },
  browser: { label: "Browser", column: "browser" },
  os: { label: "System", column: "os" },
} as const;

export type Dimension = keyof typeof DIMENSIONS;
export type FilterKey = Dimension | "page" | "event";
export type Filters = Partial<Record<FilterKey, string>>;
export const FILTER_KEYS = [...Object.keys(DIMENSIONS), "page", "event"] as FilterKey[];
export const filterLabel = (key: FilterKey) => (key === "page" ? "Page" : key === "event" ? "Event" : DIMENSIONS[key].label);

export function readFilters(input: Record<string, string | string[] | undefined>): Filters {
  const filters: Filters = {};
  for (const key of FILTER_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value) filters[key] = value.slice(0, 300);
  }
  return filters;
}

/** Accounts marked "exclude from reports" (your own, demos, tests) are left out of every number. */
export const notExcluded = (alias: string) =>
  `(${alias}.account_id is null or not exists (select 1 from frondsight.accounts x where x.site_id = ${alias}.site_id and x.id = ${alias}.account_id and x.excluded))`;

export function sessionWhere(params: Params, siteId: string, from: Date, to: Date, filters: Filters, alias = "s"): string {
  const where = [`${alias}.site_id = ${params.add(siteId)}`, `${alias}.started_at >= ${params.add(from)}`, `${alias}.started_at < ${params.add(to)}`, notExcluded(alias)];
  for (const [key, value] of Object.entries(filters) as [FilterKey, string][]) {
    if (key === "page") where.push(`exists (select 1 from frondsight.events f where f.session_id = ${alias}.id and f.name = '$pageview' and f.path = ${params.add(value)})`);
    else if (key === "event") where.push(`exists (select 1 from frondsight.events f where f.session_id = ${alias}.id and f.name = ${params.add(value)})`);
    else where.push(value === "(none)" ? `${alias}.${DIMENSIONS[key].column} is null` : `${alias}.${DIMENSIONS[key].column} = ${params.add(value)}`);
  }
  return where.join(" and ");
}
