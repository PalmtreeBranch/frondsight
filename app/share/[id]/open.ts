import { cookies } from "next/headers";
import { cache } from "react";
import { isBusy } from "@/lib/core/gate.ts";
import { openShare, SHARE_COOKIE, type Opened } from "@/lib/share/links.ts";
import { Crowded } from "@/lib/share/overview.ts";

/** What stands behind the address, for a browser that has given the password when there is one. */
export const opened = cache(async (id: string) => openShare(id, (await cookies()).get(SHARE_COOKIE)?.value));

/** Said in place of numbers that would have to be worked out while too many others are asking for theirs. */
export const isCrowded = (error: unknown) => error instanceof Crowded || isBusy(error);

/** For what the page asks for later. It has the same answer for everything that is not there, and nobody else may keep what it says. */
export async function forGuest(params: Promise<{ id: string }>, work: (it: Opened) => Promise<unknown>): Promise<Response> {
  const it = await opened((await params).id), headers = { "cache-control": "private, no-store" };
  try {
    const answer = it?.open ? await work(it) : undefined;
    return answer === undefined ? Response.json({ error: "This page is not there." }, { status: 404, headers }) : Response.json(answer, { headers });
  } catch (error) {
    if (!isCrowded(error)) throw error;
    return Response.json({ error: "Many people are looking at this right now. Try again in a minute." }, { status: 503, headers: { ...headers, "retry-after": "60" } });
  }
}
