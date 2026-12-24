import { forKey, json, parse, readBody } from "@/lib/api/http.ts";
import { eraseAccount, eraseUser, eraseVisitor, visitorNamed } from "@/lib/ingest/erase.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { idsOf } from "@/lib/ingest/privacy.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";

/** Call this from your own "delete my data" flow. It is answered for as long as the site is there, whatever became of a plan. */
export async function POST(request: Request) {
  const door = await forKey(request, "erase"); if (door instanceof Response) return door;
  const { site } = door;
  if (!limits.erase.allow(limitKey(site))) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 10_000);
  return inLine("long", site, async () => {
    const body = (text === null ? undefined : parse(text)) as Record<string, unknown> | null | undefined, { account, user } = idsOf(body ?? {}, false), visitor = body?.visitorId ?? body?.visitor_id ?? "";
    if (visitor !== "") {
      const named = visitorNamed(visitor);
      if (account.id || user.id || "error" in named) return json({ error: "error" in named ? named.error : "Send one id at a time." }, 400);
      const { found, events, visits } = await eraseVisitor(site.id, named.id);
      return json({ ok: true, found, eventsDeleted: events, visitsDeleted: visits });
    }
    const done = account.id ? await eraseAccount(site.id, account.id) : user.id ? await eraseUser(site.id, user.id) : undefined;
    if (done) return json({ ok: true, found: done.found, eventsDeleted: done.events });
    return json({ error: "Send accountId, userId or visitorId." }, 400);
  });
}
