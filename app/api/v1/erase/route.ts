import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { eraseAccount, eraseUser } from "@/lib/ingest/erase.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";

/** Call this from your own "delete my data" flow. */
export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.erase.allow(site.id)) return json({ error: "Too many requests. Up to 60 a minute are handled." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 10_000), body = text === null ? undefined : parse(text);
  if (typeof body?.accountId === "string" && body.accountId) return json({ ok: true, eventsDeleted: await eraseAccount(site.id, body.accountId) });
  if (typeof body?.userId === "string" && body.userId) return json({ ok: true, eventsDeleted: await eraseUser(site.id, body.userId) });
  return json({ error: "Send accountId or userId." }, 400);
}
