import { country, flag } from "./format.ts";
import { PROVIDERS } from "./payments/names.ts";
import { isTold } from "./query/attribution-math.ts";
import { eventTitle, type Titles } from "./query/conditions.ts";
import { filterLabel, TESTS, type FilterKey, type FilterTest } from "./query/filters.ts";
import { meaning } from "./query/meaning.ts";
import { linkText, readLink } from "./query/whole-link.ts";

/** Where an event came from, by the word that is stored with it. */
export const ORIGINS = { browser: "Website", server: "Server", sync: "Database", ...PROVIDERS } as const;
export type Origin = keyof typeof ORIGINS;

const MISSING: Record<string, string> = {
  service: "No source", referrer: "No referring site", utm_source: "No campaign source", utm_medium: "No campaign medium", utm_campaign: "No campaign", utm_content: "No ad or link name", utm_term: "No search term",
  entry: "Unknown page", exit: "Unknown page", page: "No page", host: "Unknown host", channel: "Unknown channel", country: "Unknown country", region: "Unknown region", city: "Unknown city", device: "Unknown device", browser: "Unknown browser", os: "Unknown system", link: "Not a saved link", whole_link: "Unknown page", plan: "No plan", status: "No status yet",
};

/** A property of an account or a subscription, not something that a visit says. */
const OWN = /^(prop|sub|account):/;

/** What a value of a breakdown is called on screen. `names` holds the names of saved links, or of the kinds of leads. */
export function valueLabel(by: string, value: string, names?: Record<string, string>): string {
  // Nobody was ever seen, or the credit goes to what a signup said of itself, which names a channel and no country.
  if (value === "(unknown)") return OWN.test(by) ? "No known account" : isTold(by) || by === "kind" || by === "status" ? "No known visit" : "No visit to go by";
  if (value === "(none)") return OWN.test(by) ? `No ${by.slice(by.indexOf(":") + 1)}` : MISSING[by] ?? "Unknown";
  if (by === "country") return country(value);
  // "Göteborg, Västra Götaland, Sweden". A region that is called like its city is said once.
  if (by === "region" || by === "city") { const [code, region = "", city = ""] = value.split(":"); return [...new Set([city, region, country(code)])].filter(Boolean).join(", "); }
  if (by === "link") return names?.[value] ?? "A link that was removed";
  if (by === "whole_link") { const link = readLink(value); return link ? linkText(link) : value; }
  if (by === "kind") return names?.[value] ?? value;
  return value;
}

/** A name as somebody may type it: without its accents, and with a space for every "_" and "-" in it. What is looked for and what is looked through both go this way. */
export const loose = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\s_-]+/g, " ").trim();
/** What a value is called that a filter can have. An event goes by its name in words, and `reached` also knows what is meant by "paid". */
export const choiceLabel = (key: FilterKey, value: string, titles?: Titles): string => (key === "reached" ? meaning(value)?.label ?? eventTitle(value, titles) : key === "event" ? eventTitle(value, titles) : valueLabel(key, value));

const either = new Intl.ListFormat("en-GB", { type: "disjunction" });
/** A filter in words, in two parts: "Country is" and "Sweden or Norway". `called` is another name for the field, where a page has one. */
export function filterWords({ key, test, values }: Pick<FilterTest, "key" | "test" | "values">, noun?: string, called?: string, /** With every value, however many there are. */ whole = false, titles?: Titles): { name: string; value: string } {
  const names = values.map(value => (test === "is" || test === "not" ? choiceLabel(key, value, titles) : value));
  return { name: key === "reached" ? (test === "not" ? "Never reached" : "Reached") : `${called ?? filterLabel(key, noun)} ${TESTS[test]}`, value: either.format(names.length > 3 && !whole ? [...names.slice(0, 2), `${names.length - 2} others`] : names) };
}

/** The flag beside a country, a region or a city, if it has one. */
export const flagOf = (by: string, value: string): string => (by === "country" || by === "region" || by === "city" ? flag(value.split(":")[0]) : "");
