import { spent, takeTurn } from "@/lib/api/allowance.ts";
import { json, noKey, noRight, open, parse, preflight, readBody } from "@/lib/api/http.ts";
import { openKey } from "@/lib/auth/keys.ts";
import { challenge, readerFor } from "@/lib/auth/oauth.ts";
import { whileWaited } from "@/lib/core/waits.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { timed } from "@/lib/query/ask.ts";
import { answerMcp } from "@/lib/reports/mcp.ts";

/** How many messages can come at once. */
const MOST = 20;
/** Where Claude and other MCP clients ask. Every message brings a key or a token of its own and no cookie is read, so any origin may call. */
export async function POST(request: Request) {
  const reader = await readerFor(request.headers);
  if (!reader) {
    // A program that is told to sign in would do so with a key that is good, only for something else.
    const opened = await openKey(request.headers);
    if (opened && !opened.rights.includes("read")) return open(json({ error: noRight(opened, "read"), code: "no_right" }, 403));
    return open(noKey(request, challenge(await requestOrigin(), request.headers.has("authorization"))));
  }
  const text = await readBody(request, 200_000), body = text === null ? undefined : parse(text), items = Array.isArray(body) ? body.slice(0, MOST) : [body];
  // Each question in a batch counts, or twenty reports would cost as much as one.
  const { headers, refused } = takeTurn(reader.turn, Math.max(1, items.length));
  if (refused) return open(json({ error: refused.error, code: refused.code }, 429, headers));
  if (!body || typeof body !== "object") return open(json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400, headers));
  // Those beyond would go without an answer, and nobody would see why.
  if (Array.isArray(body) && body.length > MOST) return open(json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Send up to ${MOST} messages at once.` } }, 400, headers));
  const answers = [];
  for (const item of items) answers.push(await timed(() => whileWaited(request.signal, () => answerMcp(reader, item, request.headers)), took => spent(reader.turn, took)));
  const said = answers.flatMap(answer => (answer.body ? [answer.body] : []));
  return open(!said.length ? new Response(null, { status: 202, headers }) : Array.isArray(body) ? json(said, 200, headers) : json(said[0], answers[0].status, headers));
}

/** There is no stream to open, and the protocol says to answer 405 for that. */
export const GET = () => open(new Response(null, { status: 405, headers: { allow: "POST, OPTIONS" } }));
export const OPTIONS = preflight;
