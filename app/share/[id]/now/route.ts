import { sharedNow, sharedToday } from "@/lib/share/overview.ts";
import { forGuest } from "../open.ts";

/** How many are there now and where, and with `today` what the day has brought so far, for a link that shows this. */
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) => forGuest(params, async it =>
  !it.shows.includes("live") ? undefined : !new URL(request.url).searchParams.has("today") ? sharedNow(it) : it.shows.includes("web") ? sharedToday(it) : undefined);
