import { json, noKey, open, parse, preflight, readBody } from "@/lib/api/http.ts";
import { challenge, readerFor } from "@/lib/auth/oauth.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { answerMcp } from "@/lib/reports/mcp.ts";

/** Where Claude and other MCP clients ask. Every message brings a key or a token of its own and no cookie is read, so any origin may call. */
export async function POST(request: Request) {
  const origin = await requestOrigin();
  const reader = await readerFor(request.headers);
  if (!reader) return open(noKey("read", request, challenge(origin, request.headers.has("authorization"))));
  const text = await readBody(request, 200_000), body = text === null ? undefined : parse(text), items = Array.isArray(body) ? body.slice(0, 20) : [body];
  // Each question in a batch counts, or twenty reports would cost as much as one.
  if (!limits.reports.allow(reader.key, Math.max(1, items.length))) return open(json({ error: "Too many requests." }, 429, { "retry-after": "10" }));
  if (!body || typeof body !== "object") return open(json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400));
  const answers = [];
  for (const item of items) answers.push(await answerMcp(reader, item, request.headers, origin));
  const said = answers.flatMap(answer => (answer.body ? [answer.body] : []));
  return open(!said.length ? new Response(null, { status: 202 }) : Array.isArray(body) ? json(said) : json(said[0], answers[0].status));
}

/** There is no stream to open, and the protocol says to answer 405 for that. */
export const GET = () => open(new Response(null, { status: 405, headers: { allow: "POST, DELETE, OPTIONS" } }));
/** Stateless HTTP transport has no server session to tear down; acknowledge cleanly with 204. */
export const DELETE = () => open(new Response(null, { status: 204 }));
export const OPTIONS = preflight;
