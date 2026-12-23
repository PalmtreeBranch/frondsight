import { DIMENSIONS, readFilters } from "@/lib/query/filters.ts";
import { periodOf } from "@/lib/query/period.ts";
import { breakdown, type BreakdownKey } from "@/lib/query/web.ts";
import { forMember } from "../../access.ts";
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => {
  const query = new URL(request.url).searchParams, by = query.get("by") ?? "page";
  const key = (by === "event" || by === "page" || Object.hasOwn(DIMENSIONS, by) ? by : "page") as BreakdownKey;
  return breakdown(site, await periodOf(site, { range: query.get("range"), from: query.get("from"), to: query.get("to") }), key, readFilters(query), Math.min(500, Math.max(1, Math.trunc(Number(query.get("limit"))) || 6)));
});
