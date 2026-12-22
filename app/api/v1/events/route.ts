import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { recordServerEvents } from "@/lib/ingest/record.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.events.allow(site.id)) return json({ error: "Too many requests. Send events in batches of up to 100." }, 429, { "retry-after": "5" });
  const text = await readBody(request, 1_000_000);
  if (text === null) return json({ error: "The body is larger than 1 MB." }, 413);
  const body = parse(text);
  if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
  const events = Array.isArray(body) ? body : Array.isArray(body.events) ? body.events : [body];
  if (events.length > 100) return json({ error: "Send up to 100 events at a time." }, 400);
  if (!events.length) return json({ error: "There are no events in the body." }, 400);
  const result = await recordServerEvents(site, events);
  return json(result, result.accepted + result.duplicates + result.erased === 0 && result.errors.length ? 400 : 200);
}
