import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { recordIdentify } from "@/lib/ingest/record.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write");
  const text = await readBody(request, 100_000), body = text === null ? undefined : parse(text);
  if (!body || typeof body !== "object") return json({ error: "The body is not valid JSON." }, 400);
  const { error, droppedProps } = await recordIdentify(site, body);
  return error ? json({ error }, 400) : json({ ok: true, droppedProps });
}
