import { country } from "./format.ts";

/** Where an event came from, by the word that is stored with it. */
export const ORIGINS = { browser: "Website", server: "Server", sync: "Database", stripe: "Stripe" } as const;
export type Origin = keyof typeof ORIGINS;

const MISSING: Record<string, string> = {
  referrer: "No referring site", utm_source: "No campaign source", utm_medium: "No campaign medium", utm_campaign: "No campaign", utm_content: "No ad or link name", utm_term: "No search term",
  entry: "Unknown page", exit: "Unknown page", page: "No page", channel: "Unknown channel", country: "Unknown country", device: "Unknown device", link: "Not a saved link", plan: "No plan", status: "No status yet",
};

/** What a value of a breakdown is called on screen. `names` holds the names of saved links, or of the kinds of leads. */
export function valueLabel(by: string, value: string, names?: Record<string, string>): string {
  if (value === "(unknown)") return "No known visit";
  if (value === "(none)") return /^(prop|sub):/.test(by) ? `No ${by.slice(by.indexOf(":") + 1)}` : MISSING[by] ?? "Unknown";
  if (by === "country") return country(value);
  if (by === "link") return names?.[value] ?? "A link that was removed";
  if (by === "kind") return names?.[value] ?? value;
  return value;
}
