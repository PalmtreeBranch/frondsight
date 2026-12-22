import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { answerMcp } from "@/lib/reports/mcp.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "read");
  if (!site) return noKey("read", request);
  const text = await readBody(request, 200_000), body = text === null ? undefined : parse(text);
  const items = Array.isArray(body) ? body.slice(0, 20) : [body];
  // Each question in a batch counts, or twenty reports would cost as much as one.
  if (!limits.reports.allow(site.id, Math.max(1, items.length))) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  if (!body || typeof body !== "object") return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400);
  const answers: object[] = [];
  for (const item of items) { const answer = await answerMcp(site, item); if (answer) answers.push(answer); }
  return !answers.length ? new Response(null, { status: 202 }) : json(Array.isArray(body) ? answers : answers[0]);
}

/** There is no server-sent stream to open, and the protocol says to answer 405 for that. */
export const GET = () => new Response(null, { status: 405, headers: { allow: "POST" } });
