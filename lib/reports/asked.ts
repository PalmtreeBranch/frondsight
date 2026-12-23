import type { Report } from "./registry.ts";

/**
 * The settings of a report as they stand in an address, where everything is text and every filter is a setting of its own:
 * `filter.channel=Email`. Written twice, a filter takes either value. Yes and no become what a report expects them to be.
 */
export function askedIn(search: URLSearchParams, report: Report): Record<string, unknown> {
  const settings = new Map<string, unknown>(), filters = new Map<string, string[]>(), known = report.input.properties as Record<string, { type?: string }>;
  for (const [name, value] of search) {
    if (name.startsWith("filter.")) { filters.set(name.slice(7), search.getAll(name)); continue; }
    const yes = Object.hasOwn(known, name) && known[name].type === "boolean"; if (yes && !["true", "1", "false", "0", ""].includes(value)) throw new Error(`${name} must be true or false.`);
    settings.set(name, yes ? value === "true" || value === "1" : value);
  }
  if (filters.size) settings.set("filters", Object.fromEntries(filters));
  return Object.fromEntries(settings);
}
