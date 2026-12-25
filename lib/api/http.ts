import { guardedIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";

/** Reads a body with a hard limit, so a large upload is refused before it is held in memory. */
export async function readBody(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") || 0) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
export const callerOf = (request: Request) => addressGroup(guardedIp(request.headers));
export const parse = (text: string): any => { try { return JSON.parse(text); } catch { return undefined; } };
/** Wrong keys are slowed down per address. The keys are far too long to guess, but every try costs a look in the database. */
export function noKey(kind: string, request: Request, signIn?: string): Response {
  if (request.headers.has("authorization") && !limits.badKey.allow(callerOf(request))) return json({ error: "Too many tries with a wrong key." }, 429, { "retry-after": "60" });
  return json({ error: `${signIn ? "Sign in, or send" : "Send"} a ${kind} key: "Authorization: Bearer fs_${kind}_...". Keys are made under Settings.` }, 401, { "www-authenticate": signIn ?? "Bearer" });
}

const OPEN = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "WWW-Authenticate, Retry-After, MCP-Protocol-Version, Mcp-Session-Id",
};
/** Lets a page on any site call this address. That is safe only where no cookie is read, so a caller has nothing but what it sends itself. */
export function open(response: Response): Response { for (const [name, value] of Object.entries(OPEN)) response.headers.set(name, value); return response; }
/** What a browser asks before such a call. */
export const preflight = () => new Response(null, {
  status: 204,
  headers: {
    ...OPEN,
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-Id",
    "access-control-max-age": "86400",
  },
});
