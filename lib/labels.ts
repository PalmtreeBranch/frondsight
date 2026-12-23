import { country, flag } from "./format.ts";
import { PROVIDERS } from "./payments/names.ts";

/** Where an event came from, by the word that is stored with it. */
export const ORIGINS = { browser: "Website", server: "Server", sync: "Database", ...PROVIDERS } as const;
export type Origin = keyof typeof ORIGINS;

const MISSING: Record<string, string> = {
  referrer: "No referring site", utm_source: "No campaign source", utm_medium: "No campaign medium", utm_campaign: "No campaign", utm_content: "No ad or link name", utm_term: "No search term",
  entry: "Unknown page", exit: "Unknown page", page: "No page", channel: "Unknown channel", country: "Unknown country", region: "Unknown region", city: "Unknown city", device: "Unknown device", link: "Not a saved link", plan: "No plan", status: "No status yet",
};

/** What a value of a breakdown is called on screen. `names` holds the names of saved links, or of the kinds of leads. */
export function valueLabel(by: string, value: string, names?: Record<string, string>): string {
  if (value === "(unknown)") return "No known visit";
  if (value === "(none)") return /^(prop|sub):/.test(by) ? `No ${by.slice(by.indexOf(":") + 1)}` : MISSING[by] ?? "Unknown";
  if (by === "country") return country(value);
  // "Göteborg, Västra Götaland, Sweden". A region that is called like its city is said once.
  if (by === "region" || by === "city") { const [code, region = "", city = ""] = value.split(":"); return [...new Set([city, region, country(code)])].filter(Boolean).join(", "); }
  if (by === "link") return names?.[value] ?? "A link that was removed";
  if (by === "kind") return names?.[value] ?? value;
  return value;
}

/** The flag beside a country, a region or a city, if it has one. */
export const flagOf = (by: string, value: string): string => (by === "country" || by === "region" || by === "city" ? flag(value.split(":")[0]) : "");
