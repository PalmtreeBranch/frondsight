import { after } from "next/server";
import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { hosted } from "@/lib/core/env.ts";
import { inLine } from "@/lib/ingest/lines.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { recordIdentify } from "@/lib/ingest/record.ts";
import { firstSkipped } from "@/lib/ingest/skipped.ts";
import { written } from "@/lib/usage/meter.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "write");
  if (!site) return noKey("write", request);
  if (!limits.identify.allow(limitKey(site))) return json({ error: "Too many requests. Up to 1,200 a minute are handled." }, 429, { "retry-after": "5" });
  const text = await readBody(request, 100_000);
  if (text === null) return json({ error: "The body is larger than 100 kB." }, 413);
  if (hosted()) after(() => written());
  return inLine("short", site, async () => {
    const body = parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "The body is not valid JSON." }, 400);
    const { error, refused, ...told } = await recordIdentify(site, body);
    const rest = firstSkipped();
    if (rest) after(rest);
    return error ? json({ error }, refused ? 402 : 400) : json({ ok: true, ...told });
  });
}
