import { after } from "next/server";
import { readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { clientIp } from "@/lib/ingest/client.ts";
import { addressGroup, limits } from "@/lib/ingest/ratelimit.ts";
import { takeHit, type HitAnswer } from "@/lib/ingest/record.ts";
import { firstSkipped } from "@/lib/ingest/skipped.ts";
import { whyHeader } from "@/lib/ingest/why.ts";
import { firstOfAll, written } from "@/lib/usage/meter.ts";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", "access-control-expose-headers": "x-frondsight, x-frondsight-why", "cache-control": "no-store" };
/** The reason is a header, for people who are testing. The page that sent the event never needs it. */
const done = (status: number, reason: string, told: string[] = []) => new Response(null, { status, headers: { ...CORS, "x-frondsight": reason, ...whyHeader(told) } });
const STATUS: Record<HitAnswer, number> = { ok: 202, bot: 202, host: 202, invalid: 400, "unknown-site": 404, "site-full": 429, busy: 503 };

export const OPTIONS = () => done(204, "ok");

export async function POST(request: Request) {
  if (!limits.hits.allow(addressGroup(clientIp(request.headers)))) return done(429, "rate-limited");
  const text = await readBody(request, 16_384);
  if (text === null) return done(413, "too-large");
  const told: string[] = [], answer = await takeHit(text, request.headers, told), rest = firstSkipped();
  if (hosted() && firstOfAll()) after(() => written());
  if (rest) after(rest);
  return done(STATUS[answer], answer, told);
}
