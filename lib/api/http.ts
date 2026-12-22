import { clientIp } from "../ingest/client.ts";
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
export const parse = (text: string): any => { try { return JSON.parse(text); } catch { return undefined; } };
/** Wrong keys are slowed down per address. The keys are far too long to guess, but every try costs a look in the database. */
export const noKey = (kind: string, request?: Request) => request && !limits.badKey.allow(addressGroup(clientIp(request.headers))) ? json({ error: "Too many tries with a wrong key." }, 429, { "retry-after": "60" }) : json({ error: `Send a ${kind} key: "Authorization: Bearer fs_${kind}_...". Keys are made under Settings.` }, 401, { "www-authenticate": "Bearer" });
