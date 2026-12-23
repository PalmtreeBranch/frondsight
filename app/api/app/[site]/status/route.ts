import { setupState } from "@/lib/setup.ts";
import { forMember } from "../../access.ts";
/** Tells the setup list what has arrived, so it ticks itself off while someone watches, and a report when the history is sorted. Also while the workspace is locked, because the settings show it. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => ({ ...(await setupState(site)), sorting: !!site.unsorted_at }), { locked: "fine" });
