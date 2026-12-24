import { TAGS, type Tag } from "./links.ts";
import { UNKNOWN, type SourceBy } from "./query/attribution.ts";
import type { Filters } from "./query/filters.ts";
import { linkFilters, readLink, type WholeLink } from "./query/whole-link.ts";

/** What tells the most about the visits behind one row. */
function nextStep(by: SourceBy, value: string, filters: Filters): SourceBy {
  const open = (key: SourceBy) => key !== by && typeof filters[key as "channel"] !== "string";
  const wish: SourceBy[] = by === "channel" ? (value === "Direct" ? ["entry"] : /^(organic|referral|ai )/i.test(value) ? ["referrer", "entry"] : ["utm_source", "utm_campaign"]) : ({ utm_medium: ["utm_source"], utm_source: ["utm_campaign"], utm_campaign: ["utm_content"], utm_content: ["utm_term"], service: ["referrer"], region: ["city"], whole_link: ["country"], link: ["entry"] } as Partial<Record<SourceBy, SourceBy[]>>)[by] ?? [];
  return [...wish, "entry", "channel", "country", "device"].find(key => open(key as SourceBy)) as SourceBy ?? by;
}

/** The links that a report about sources knows: those that are saved, and with a split by whole links all that stand in it. */
export interface Links { saved: ({ id: string } & Record<Tag, string | null>)[]; whole?: WholeLink[] }
/** The filters that leave what stands in one row, as changes to an address. Null for what no filter can say. */
export function rowFilters(by: SourceBy, value: string, { saved, whole = [] }: Links): Record<string, string | null> | null {
  if (value === UNKNOWN) return null;
  if (by === "link") { const link = saved.find(item => item.id === value); return link ? Object.fromEntries(TAGS.map(tag => [tag, link[tag]])) : null; }
  if (by === "whole_link") { const link = readLink(value); return link && linkFilters(link, whole); }
  return { [by]: value };
}
/** Whether those filters leave that row and nothing else. A visit counts for the saved link that fits it best, so of two that both fit, the filters of the shorter one leave the visits of the other as well. */
export const rowAlone = (by: SourceBy, value: string, { saved }: Links): boolean => by !== "link" || !saved.some(other => other.id !== value && TAGS.every(tag => { const own = saved.find(({ id }) => id === value)?.[tag]; return own == null || other[tag] === own; }));

/** A click on a row narrows the page to it, and splits what is left by the next thing worth knowing. These are the changes to the address, which also says the usual one, or the split that somebody left there would come instead (remember.ts). */
export function narrow(by: SourceBy, value: string, filters: Filters, links: Links): Record<string, string | null> | null {
  const step = rowFilters(by, value, links);
  return step && { ...step, by: nextStep(by, value, { ...filters, ...(step as Filters) }) };
}
