import { parse, readBody } from "@/lib/api/http.ts";
import { siteById } from "@/lib/core/sites.ts";
import { clientIp } from "@/lib/ingest/client.ts";
import { addressGroup, limits, warnFull } from "@/lib/ingest/ratelimit.ts";
import { recordBrowserHit } from "@/lib/ingest/record.ts";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", "cache-control": "no-store" };
/** The reason is a header, for people who are testing. The page that sent the event never needs it. */
const done = (status: number, reason: string) => new Response(null, { status, headers: { ...CORS, "x-frondsight": reason } });

export const OPTIONS = () => done(204, "ok");

export async function POST(request: Request) {
  if (!limits.hits.allow(addressGroup(clientIp(request.headers)))) return done(429, "rate-limited");
  const text = await readBody(request, 16_384);
  if (text === null) return done(413, "too-large");
  const hit = parse(text);
  if (!hit || typeof hit !== "object" || typeof hit.s !== "string" || hit.s.length > 80) return done(400, "invalid");
  const site = await siteById(hit.s);
  if (!site) return done(404, "unknown-site");
  if (!limits.siteHits.allow(site.id)) { warnFull(site.id); return done(429, "site-full"); }
  const result = await recordBrowserHit(site, hit, request.headers);
  return done(result === "invalid" ? 400 : 202, result);
}
