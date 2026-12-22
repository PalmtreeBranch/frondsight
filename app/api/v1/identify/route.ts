import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { recordIdentify } from "@/lib/ingest/record.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.identify.allow(site.id)) return json({ error: "Too many requests. Up to 1,200 a minute are handled." }, 429, { "retry-after": "5" });
  const text = await readBody(request, 100_000);
  if (text === null) return json({ error: "The body is larger than 100 kB." }, 413);
  const body = parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "The body is not valid JSON." }, 400);
  const { error, droppedProps } = await recordIdentify(site, body);
  return error ? json({ error }, 400) : json({ ok: true, droppedProps });
}
