import { testsOf, whyNot, type Filters } from "./filters.ts";
import { namesAll } from "./live.ts";

/**
 * Why a page with these filters may not show accounts, leads or visits one by one, or null when it may. A village together with
 * the rest of a row can tell who somebody is, so a place where few people live is refused. So is a filter that leaves a place
 * out: whoever is missing then is known to come from there. Totals, charts and shares hold everybody either way.
 */
export function notSingly(filters: Filters): string | null {
  if (testsOf(filters).some(test => whyNot("single", test))) return "Nobody is listed one by one while a region or a city is left out or searched. Choose the one you mean instead.";
  return namesAll(filters) ? null : "Too few people live there to list anybody one by one. Choose the country, or a larger place.";
}
