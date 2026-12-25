import { headers } from "next/headers";
import { publicUrl } from "./core/env.ts";
const FALLBACK = "http://localhost:3000";
const SAFE_HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

/** Parses the origin from request headers, rejecting malformed or injected Host / X-Forwarded-* values. */
export function originFromHeaders(head: Pick<Headers, "get">): string {
  const rawHost = (head.get("x-forwarded-host") ?? head.get("host") ?? "").split(",")[0].trim();
  if (!rawHost || rawHost.length > 255 || !SAFE_HOST.test(rawHost)) return FALLBACK;
  const rawProto = head.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  const proto = rawProto === "http" || rawProto === "https" ? rawProto : /^(localhost|127\.|\[::1\])(?::|$)/i.test(rawHost) ? "http" : "https";
  const parsed = URL.parse(`${proto}://${rawHost}`);
  if (!parsed || parsed.origin === "null" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return FALLBACK;
  return parsed.origin.toLowerCase();
}

/** The address people use for this install, for the snippets they copy. */
export async function requestOrigin(): Promise<string> {
  if (publicUrl()) return publicUrl();
  return originFromHeaders(await headers());
}
