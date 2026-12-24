import { goalIn } from "@/lib/aim.ts";
import { withRenewals } from "@/lib/query/money.ts";
import { choiceRows, listRows, outcomes } from "@/lib/query/outcomes.ts";
import { periodOf } from "@/lib/query/period.ts";
import { isBreakdownKey } from "@/lib/query/web.ts";
import { whom } from "@/lib/query/whom.ts";
import { filtersIn } from "@/lib/segments.ts";
import { memberView } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

/** One list of the overview. With `results` its rows say what they brought, which takes longer to work out. With `choose` it also has what is not chosen yet, see `choiceRows`. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const query = new URL(request.url).searchParams, by = query.get("by"), key = isBreakdownKey(by) ? by : "page", viewer = memberView(member.role, member.all), limit = Math.min(1_000, Math.max(1, Math.trunc(Number(query.get("limit"))) || 11));
  const [range, filters] = await Promise.all([periodOf(site, { range: query.get("range"), from: query.get("from"), to: query.get("to") }), filtersIn(site, "money", viewer, query).then(({ filters }) => whom(site, viewer, filters))]), goal = goalIn(query.get("goal") ?? undefined, site.aim), results = query.has("results"), renewals = withRenewals({ renewals: query.get("renewals") });
  if (query.has("choose")) return choiceRows(site, range, key, { filters, limit, results, goal, renewals, viewer });
  return listRows(site, range, key, { filters, limit, viewer, brought: results ? (await outcomes(site, range, { by: [key], filters, goal, renewals })).by.get(key) : undefined });
}, { reader: request, guests: true });
