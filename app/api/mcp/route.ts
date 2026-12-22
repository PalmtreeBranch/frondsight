import { json, noKey, parse, readBody } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { allow } from "@/lib/ingest/ratelimit.ts";
import { answerMcp } from "@/lib/reports/mcp.ts";

export async function POST(request: Request) {
  const site = await siteForKey(request.headers, "read");
  if (!site) return noKey("read");
  if (!allow(`r:${site.id}`, 120)) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  const text = await readBody(request, 200_000), body = text === null ? undefined : parse(text);
  if (!body || typeof body !== "object") return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400);
  if (Array.isArray(body)) {
    const answers = (await Promise.all(body.slice(0, 20).map(item => answerMcp(site, item)))).filter(Boolean);
    return answers.length ? json(answers) : new Response(null, { status: 202 });
  }
  const answer = await answerMcp(site, body);
  return answer ? json(answer) : new Response(null, { status: 202 });
}

/** There is no server-sent stream to open, and the protocol says to answer 405 for that. */
export const GET = () => new Response(null, { status: 405, headers: { allow: "POST" } });
