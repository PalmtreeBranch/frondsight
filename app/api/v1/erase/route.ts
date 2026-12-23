import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { eraseAccount, eraseUser } from "@/lib/ingest/erase.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { idsOf } from "@/lib/ingest/privacy.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";

/** Call this from your own "delete my data" flow. It is answered for as long as the site is there, whatever became of a plan. */
export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.erase.allow(limitKey(site))) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 10_000);
  return inLine("long", site, async () => {
    const body = text === null ? undefined : parse(text), { account, user } = idsOf(body ?? {}, false);
    const done = account.id ? await eraseAccount(site.id, account.id) : user.id ? await eraseUser(site.id, user.id) : undefined;
    if (done) return json({ ok: true, found: done.found, eventsDeleted: done.events });
    return json({ error: "Send accountId or userId." }, 400);
  });
}
