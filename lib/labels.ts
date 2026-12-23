import { country, flag } from "./format.ts";
import { humanEvent } from "./query/conditions.ts";
import { filterLabel, TESTS, type FilterKey, type FilterTest } from "./query/filters.ts";
import { meaning } from "./query/meaning.ts";

/** Where an event came from, by the word that is stored with it. */
export const ORIGINS = { browser: "Website", server: "Server", sync: "Database", stripe: "Stripe" } as const;
export type Origin = keyof typeof ORIGINS;

const MISSING: Record<string, string> = {
  service: "No source", referrer: "No referring site", utm_source: "No campaign source", utm_medium: "No campaign medium", utm_campaign: "No campaign", utm_content: "No ad or link name", utm_term: "No search term",
  entry: "Unknown page", exit: "Unknown page", page: "No page", host: "Unknown host", channel: "Unknown channel", country: "Unknown country", region: "Unknown region", city: "Unknown city", device: "Unknown device", browser: "Unknown browser", os: "Unknown system", link: "Not a saved link", plan: "No plan", status: "No status yet",
};

/** What a value of a breakdown is called on screen. `names` holds the names of saved links, or of the kinds of leads. */
export function valueLabel(by: string, value: string, names?: Record<string, string>): string {
  if (value === "(unknown)") return "No known visit";
  if (value === "(none)") return /^(prop|sub|account):/.test(by) ? `No ${by.slice(by.indexOf(":") + 1)}` : MISSING[by] ?? "Unknown";
  if (by === "country") return country(value);
  // "Göteborg, Västra Götaland, Sweden". A region that is called like its city is said once.
  if (by === "region" || by === "city") { const [code, region = "", city = ""] = value.split(":"); return [...new Set([city, region, country(code)])].filter(Boolean).join(", "); }
  if (by === "link") return names?.[value] ?? "A link that was removed";
  if (by === "kind") return names?.[value] ?? value;
  return value;
}

/** What a value is called that a filter can have. An event goes by its name in words, and `reached` also knows what is meant by "paid". */
export const choiceLabel = (key: FilterKey, value: string): string => (key === "reached" ? meaning(value)?.label ?? humanEvent(value) : key === "event" ? humanEvent(value) : valueLabel(key, value));

const either = new Intl.ListFormat("en-GB", { type: "disjunction" });
/** A filter in words, in two parts: "Country is" and "Sweden or Norway". `called` is another name for the field, where a page has one. */
export function filterWords({ key, test, values }: Pick<FilterTest, "key" | "test" | "values">, noun?: string, called?: string, /** With every value, however many there are. */ whole = false): { name: string; value: string } {
  const names = values.map(value => (test === "is" || test === "not" ? choiceLabel(key, value) : value));
  return { name: key === "reached" ? (test === "not" ? "Never reached" : "Reached") : `${called ?? filterLabel(key, noun)} ${TESTS[test]}`, value: either.format(names.length > 3 && !whole ? [...names.slice(0, 2), `${names.length - 2} others`] : names) };
}

/** The flag beside a country, a region or a city, if it has one. */
export const flagOf = (by: string, value: string): string => (by === "country" || by === "region" || by === "city" ? flag(value.split(":")[0]) : "");
