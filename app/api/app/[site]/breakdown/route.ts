import { goalIn } from "@/lib/aim.ts";
import { readFilters } from "@/lib/query/filters.ts";
import { listRows, outcomes } from "@/lib/query/outcomes.ts";
import { periodOf } from "@/lib/query/period.ts";
import { isBreakdownKey } from "@/lib/query/web.ts";
import { forMember } from "../../access.ts";

/** One list of the overview. With `results` its rows say what they brought, which takes longer to work out. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => {
  const query = new URL(request.url).searchParams, by = query.get("by"), key = isBreakdownKey(by) ? by : "page", filters = readFilters(query), limit = Math.min(500, Math.max(1, Math.trunc(Number(query.get("limit"))) || 6));
  const range = await periodOf(site, { range: query.get("range"), from: query.get("from"), to: query.get("to") });
  const brought = query.has("results") ? (await outcomes(site, range, { by: [key], filters, goal: goalIn(query.get("goal") ?? undefined, site.aim) })).by.get(key) : undefined;
  return listRows(site, range, key, { filters, limit, brought });
});
