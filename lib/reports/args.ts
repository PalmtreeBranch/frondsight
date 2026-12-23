import { FILTER_KEYS, FILTER_NAMES, readFilters, type Filters } from "../query/filters.ts";
import type { Schema } from "./types.ts";

/** What several reports ask for in the same words, and how it is read. */
export const object = (properties: Record<string, object>, required?: string[]): Schema => ({ type: "object", properties, ...(required ? { required } : {}), additionalProperties: false });
export const FILTERS = { filters: {
  type: "object", additionalProperties: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 50 }] },
  description: `Narrow to visits that match, for example {"channel":"Organic search"}. Keys: ${FILTER_KEYS.join(", ")}. A list means any of its values, as in {"country":["SE","NO"]}. A region stands with its country, as SE:Stockholm, and a city with both, as US:Illinois:Springfield. Behind a key, .not leaves the values out, .has looks for a part of them and .hasnt for none of them, as in {"channel.not":"Direct","page.has":"pricing"}. "(none)" is a visit without that value, and "/blog/*" is every page under it. A visit has to pass all filters.`,
} };
/** A filter that does not exist is refused. Leaving it out would answer a question nobody asked. */
export function filtersOf({ filters = {} }: Record<string, any>): Filters {
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) throw new Error('filters must be an object, for example {"channel":"Email"}.');
  const wrong = Object.keys(filters).find(name => !(FILTER_NAMES as string[]).includes(name));
  if (wrong !== undefined) throw new Error(`There is no filter called ${JSON.stringify(wrong.slice(0, 80))}. The keys are ${FILTER_KEYS.join(", ")}, and each can end in .not, .has or .hasnt.`);
  return readFilters(filters);
}
