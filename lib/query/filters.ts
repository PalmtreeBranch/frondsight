import type { Params } from "../core/db.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { tidyTag } from "../links.ts";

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
    if (typeof value === "string" && value) filters[key] = key.startsWith("utm_") ? tidyTag(value.slice(0, 300)) : value.slice(0, 300);
  }
  return filters;
}

/** Something somebody did. A renewal that Stripe collects by itself says nothing about whether the product is used. */
export const isActivity = (alias: string) => `${alias}.source <> 'stripe' and ${alias}.name not in ('${LIFECYCLE.join("', '")}')`;
/** Accounts marked "exclude from reports" (your own, demos, tests) are left out of every number. */
export const notExcluded = (alias: string) => `not exists (select 1 from frondsight.accounts x where x.site_id = ${alias}.site_id and x.id = ${alias}.account_id and x.excluded)`;

/**
 * For the events in visits that began at `from` or later. Nothing in a visit is older than the visit, so everything before can
 * stay unread. Only a lead can bring an older time of its own.
 */
export const eventsSince = (alias: string, from: string, leads: boolean) => (leads ? `(${alias}.ts >= ${from} or ${alias}.name = 'lead')` : `${alias}.ts >= ${from}`);

/** One test per filter, for a row of sessions called `alias`. `from` is the parameter that says since when they began, if that is asked for too. */
export const filterSql = (params: Params, filters: Filters, alias = "s", from?: string): string[] => (Object.entries(filters) as [FilterKey, string][]).map(([key, value]) => {
  if (key !== "page" && key !== "event") return value === "(none)" ? `${alias}.${DIMENSIONS[key].column} is null` : `${alias}.${DIMENSIONS[key].column} = ${params.add(value)}`;
  return `exists (select 1 from frondsight.events f where f.site_id = ${alias}.site_id and f.session_id = ${alias}.id and ${key === "page" ? "f.name = '$pageview' and f.path" : "f.name"} = ${params.add(value)}${from ? ` and ${eventsSince("f", from, value === "lead")}` : ""})`;
});

export function sessionWhere(params: Params, siteId: string, from: Date, to: Date, filters: Filters, alias = "s"): string {
  const site = params.add(siteId), start = params.add(from), end = params.add(to);
  return [`${alias}.site_id = ${site}`, `${alias}.started_at >= ${start}`, `${alias}.started_at < ${end}`, notExcluded(alias), ...filterSql(params, filters, alias, start)].join(" and ");
}
