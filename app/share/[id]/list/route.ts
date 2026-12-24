import { timeOf } from "@/lib/page.ts";
import { periodOf } from "@/lib/query/period.ts";
import { farther } from "@/lib/query/range.ts";
import { MOST, sharedCards, sharedFilters, sharedList } from "@/lib/share/overview.ts";
import { forGuest } from "../open.ts";

/** Another list of a page that somebody shared, or a whole one. It knows the lists of that page and no other. */
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) => forGuest(params, async it => {
  const search = new URL(request.url).searchParams, query = Object.fromEntries([...new Set(search.keys())].map(name => [name, search.getAll(name)])), cards = await sharedCards(it);
  const key = cards.flatMap(({ tabs }) => tabs).find(tab => tab.key === search.get("by"))?.key, filters = await sharedFilters(it, cards, query); if (!key || !filters) return undefined;
  // Two lengths only, or each of a hundred would be worked out for itself.
  return sharedList(it, await periodOf(it.site, farther(timeOf(Object.fromEntries(search)))), key, filters, Number(search.get("limit")) > 11 ? MOST : 11);
});
