import { after } from "next/server";
import { parse, readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { visitorBehind } from "@/lib/ingest/client.ts";
import { addressGroup, limits } from "@/lib/ingest/ratelimit.ts";
import { AGAIN } from "@/lib/ingest/names.ts";
import { takeHit, type HitAnswer } from "@/lib/ingest/record.ts";
import { firstSkipped } from "@/lib/ingest/skipped.ts";
import { whyHeader } from "@/lib/ingest/why.ts";
import { ADDRESS_HEADER, isTrial, notePassed, siteOfKey, trialOf, TRIED } from "@/lib/through/path.ts";
import { firstOfAll, written } from "@/lib/usage/meter.ts";

/**
 * The server of a customer passes this on to the browser, so it holds nothing that could mean something on their domain. A page on
 * app.example.com may read what became of a visit that it sent to www.example.com. Without that, its browser would report each one as an error.
 */
const done = (status: number, reason: string, told: string[] = []) =>
  new Response(null, { status, headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "x-frondsight, x-frondsight-why", "cache-control": "no-store", "x-frondsight": reason, ...whyHeader(told) } });
const STATUS: Record<HitAnswer, number> = { ok: 202, bot: 202, host: 202, again: AGAIN, invalid: 400, "unknown-site": 404, "site-full": 429, busy: 503 };

/** Visits that a site passes on by itself. Its key says for which site they are, so nobody can write into another one with it. */
export async function POST(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const site = siteOfKey((await params).key);
  if (!site) return done(isTrial(request.headers) ? TRIED.key : 404, "wrong-key");
  const visitor = visitorBehind(request.headers, request.headers.get(ADDRESS_HEADER));
  // Without an address the whole site would share the limit of one visitor. The limit of the site still counts.
  if (visitor.address && !limits.hits.allow(addressGroup(visitor.address))) return done(429, "rate-limited");
  const text = await readBody(request, 16_384);
  if (text === null) return done(413, "too-large");
  const trial = trialOf(request.headers, text, visitor.address); if (trial) return done(trial, "trial");
  if ((parse(text) as { s?: unknown } | null | undefined)?.s !== site) return done(404, "wrong-key");
  const told: string[] = [], answer = await takeHit(text, visitor.headers, told), rest = firstSkipped();
  if (answer === "ok") notePassed(site, !visitor.address);
  if (hosted() && firstOfAll()) after(() => written());
  if (rest) after(rest);
  return done(STATUS[answer], answer, told);
}
