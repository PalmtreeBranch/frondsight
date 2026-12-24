import { after } from "next/server";
import { isUuid } from "@/lib/core/db.ts";
import { askPaymentsSoon } from "@/lib/payments/soon.ts";
import { liveBrief, liveHistory, liveNow, liveToday, LOGS, type LogOf } from "@/lib/query/live.ts";
import { filtersIn } from "@/lib/segments.ts";
import { memberView } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

/** What the page Live asks for every five seconds, and with `brief`, `history` or `today` something smaller less often. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const search = new URL(request.url).searchParams, viewer = memberView(member.role, member.all), visit = search.get("visit"), log = search.get("log") ?? "";
  if (search.has("brief")) return liveBrief(site);
  const { filters } = await filtersIn(site, "single", viewer, search);
  if (search.has("history")) return liveHistory(site, { filters });
  if (search.has("today")) return liveToday(site, viewer);
  // Whoever looks, here or at the screen on the wall, wants to hear of a payment when it comes, and not half an hour later. The page never fails with that.
  const paid = askPaymentsSoon(site.id, after).catch(error => { console.error("[frondsight] payments were not asked for:", error); return null; });
  return liveNow(site, viewer, { filters, visit: isUuid(visit) ? visit : null, log: Object.hasOwn(LOGS, log) ? log as LogOf : "all" }).then(async now => ({ ...now, paid: viewer.money ? await paid : null }));
}, { free: true, reader: request, guests: true });
