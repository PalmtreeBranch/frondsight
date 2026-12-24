import { after } from "next/server";
import { readBody } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { noteName } from "@/lib/domain/names.ts";
import { isList, LIST_BYTES, SINGLE_BYTES, takeList, type ListAnswer } from "@/lib/ingest/batch.ts";
import { AGAIN as ASK_AGAIN } from "@/lib/ingest/names.ts";
import { clientIp } from "@/lib/ingest/client.ts";
import { addressGroup, limits } from "@/lib/ingest/ratelimit.ts";
import { takeHit, type HitAnswer } from "@/lib/ingest/record.ts";
import { firstSkipped } from "@/lib/ingest/skipped.ts";
import { whyHeader } from "@/lib/ingest/why.ts";
import { firstOfAll, written } from "@/lib/usage/meter.ts";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", "access-control-expose-headers": "x-frondsight, x-frondsight-why", "cache-control": "no-store" };
/** The reason is a header, for people who are testing. The page that sent the event never needs it. */
const done = (status: number, reason: string, told: string[] = [], answers?: ListAnswer["answers"]) =>
  new Response(answers ? JSON.stringify({ answers }) : null, { status, headers: { ...CORS, "x-frondsight": reason, ...whyHeader(told), ...(AGAIN[status] && { "retry-after": AGAIN[status] }), ...(answers && { "content-type": "application/json" }) } });
/** An app keeps what is answered like this, and sends it again after so many seconds. */
const AGAIN: Record<number, string> = { 429: "30", 503: "5" };
const STATUS: Record<HitAnswer | "rate-limited", number> = { ok: 202, bot: 202, host: 202, again: ASK_AGAIN, invalid: 400, "unknown-site": 404, "site-full": 429, "rate-limited": 429, busy: 503 };

export const OPTIONS = () => done(204, "ok");

export async function POST(request: Request) {
  if (!limits.hits.allow(addressGroup(clientIp(request.headers)))) return done(429, "rate-limited");
  const text = await readBody(request, LIST_BYTES), list = text !== null && isList(text);
  if (text === null || (!list && Buffer.byteLength(text) > SINGLE_BYTES)) return done(413, "too-large");
  const told: string[] = [], { answer, answers, why }: ListAnswer = list ? await takeList(text, request.headers) : { answer: await takeHit(text, request.headers, told) }, rest = firstSkipped();
  if (why) told.push(why);
  if (answer === "ok") noteName(request.headers.get("host"), text);
  if (hosted() && firstOfAll()) after(() => written());
  if (rest) after(rest);
  return done(STATUS[answer], answer, told, answers);
}
