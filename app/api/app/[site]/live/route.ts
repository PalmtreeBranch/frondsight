import { isUuid } from "@/lib/core/db.ts";
import { liveBrief, liveHistory, liveNow, liveToday } from "@/lib/query/live.ts";
import { filtersIn } from "@/lib/segments.ts";
import { memberView } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

/** What the page Live asks for every five seconds, and with `brief`, `history` or `today` something smaller less often. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const search = new URL(request.url).searchParams, viewer = memberView(member.role, member.all), visit = search.get("visit");
  if (search.has("brief")) return liveBrief(site);
  const { filters } = await filtersIn(site, "single", viewer, search);
  if (search.has("history")) return liveHistory(site, { filters });
  if (search.has("today")) return liveToday(site, viewer);
  return liveNow(site, viewer, { filters, visit: isUuid(visit) ? visit : null });
}, { free: true, reader: request, guests: true });
