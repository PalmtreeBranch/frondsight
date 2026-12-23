import { TAGS, type Tag } from "./links.ts";
import { UNKNOWN, type SourceBy } from "./query/attribution.ts";
import type { Filters } from "./query/filters.ts";

/** What tells the most about the visits behind one row. */
function nextStep(by: SourceBy, value: string, filters: Filters): SourceBy {
  const open = (key: SourceBy) => key !== by && typeof filters[key as "channel"] !== "string";
  const wish: SourceBy[] = by === "channel" ? (value === "Direct" ? ["entry"] : /^(organic|referral|ai )/i.test(value) ? ["referrer", "entry"] : ["utm_source", "utm_campaign"]) : ({ utm_medium: ["utm_source"], utm_source: ["utm_campaign"], utm_campaign: ["utm_content"], utm_content: ["utm_term"], region: ["city"] } as Partial<Record<SourceBy, SourceBy[]>>)[by] ?? [];
  return [...wish, "entry", "channel", "country", "device"].find(key => open(key as SourceBy)) as SourceBy ?? by;
}

/** A click on a row narrows the page to it, and splits what is left by the next thing worth knowing. These are the changes to the address, which also says the usual one, or the split that somebody left there would come instead (remember.ts). */
export function narrow(by: SourceBy, value: string, filters: Filters, links: ({ id: string } & Record<Tag, string | null>)[]): Record<string, string | null> | null {
  if (value === UNKNOWN) return null;
  if (by === "link") { const link = links.find(item => item.id === value); return link ? { ...Object.fromEntries(TAGS.map(tag => [tag, link[tag]])), by: "entry" } : null; }
  return { [by]: value, by: nextStep(by, value, filters) };
}
