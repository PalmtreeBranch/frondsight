import { openKey, Refused, siteOf, type Opened } from "../auth/keys.ts";
import { RIGHTS, type Right } from "../auth/roles.ts";
import type { Site } from "../core/sites.ts";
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
export function noKey(request: Request, signIn?: string): Response {
  if (request.headers.has("authorization") && !limits.badKey.allow(callerOf(request))) return json({ error: "Too many tries with a wrong key. Wait a minute.", code: "too_many" }, 429, { "retry-after": "60" });
  return json({ error: `${signIn ? "Sign in, or send" : "Send"} a key: "Authorization: Bearer fs_...". You make one under Settings, ${KEYS_TAB}. One that was revoked, that ended, or whose maker is gone opens nothing.`, code: "no_key" }, 401, { "www-authenticate": signIn ?? "Bearer" });
}
/** What the tab with the keys is called, for every sentence that leads there. */
const KEYS_TAB = "API and assistants";
/** A key that is good, for something else. */
export const noRight = ({ named }: Pick<Opened, "named">, right: Right): string => (named.includes(right) ? `Whoever made this key may no longer do this: ${RIGHTS[right].label.toLowerCase()}. Somebody who may can take the key over under Settings, ${KEYS_TAB}.`
  : `This key was not made for this. Tick "${RIGHTS[right].label}" for it under Settings, ${KEYS_TAB}.`);

/**
 * The first line of every route for programs: the site that is asked about and what the key may do there, or the answer that
 * says why it gets nothing. `may` lets a key in that has the right by another name. With `loose` a key for one site does not
 * look at ?site=, because the route has a use of its own for it.
 */
export async function forKey(request: Request, right: Right, { may, loose, known }: { may?: (opened: Opened) => boolean; loose?: boolean; /** The key, when somebody has looked already. */ known?: Opened } = {}): Promise<{ site: Site; opened: Opened } | Response> {
  const opened = known ?? await openKey(request.headers);
  // The token of a connected app is good for the address of the assistants, and nowhere else.
  if (opened?.kind !== "key") return noKey(request);
  if (!opened.rights.includes(right) && !may?.(opened)) return json({ error: noRight(opened, right), code: "no_right" }, 403);
  try { return { site: await siteOf(opened, loose && opened.reach?.length === 1 ? null : new URL(request.url).searchParams.get("site")), opened }; }
  catch (error) { if (!(error instanceof Refused)) throw error; return opened.reach?.length === 1 && error.code === "unknown_site" && !new URL(request.url).searchParams.get("site") ? noKey(request) : json({ error: error.message, code: error.code, ...(error.known ? { known: error.known } : {}) }, error.status); }
}

const OPEN = { "access-control-allow-origin": "*", "access-control-expose-headers": "www-authenticate, retry-after, ratelimit-limit, ratelimit-remaining, ratelimit-reset, x-after, x-places-from, x-conversions, x-notes" };
/** Lets a page on any site call this address. That is safe only where no cookie is read, so a caller has nothing but what it sends itself. */
export function open(response: Response): Response { for (const [name, value] of Object.entries(OPEN)) response.headers.set(name, value); return response; }
/** What a browser asks before such a call. */
export const preflight = () => new Response(null, { status: 204, headers: { ...OPEN, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id", "access-control-max-age": "86400" } });
