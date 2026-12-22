import { country } from "./format.ts";

const MISSING: Record<string, string> = {
  referrer: "No referring site", utm_source: "No campaign source", utm_medium: "No campaign medium", utm_campaign: "No campaign", utm_content: "No ad or link name", utm_term: "No search term",
  entry: "Unknown page", exit: "Unknown page", country: "Unknown country", device: "Unknown device", link: "Not a saved link",
};

/** What a value of a breakdown is called on screen. `names` holds the names of saved links. */
export function valueLabel(by: string, value: string, names?: Record<string, string>): string {
  if (value === "(unknown)") return "No known visit";
  if (value === "(none)") return by.startsWith("prop:") ? `No ${by.slice(5)}` : MISSING[by] ?? "Unknown";
  if (by === "country") return country(value);
  if (by === "link") return names?.[value] ?? "A link that was removed";
  return value;
}
