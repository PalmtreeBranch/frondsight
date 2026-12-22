import { headers } from "next/headers";
import { publicUrl } from "./core/env.ts";
/** The address people use for this install, for the snippets they copy. */
export async function requestOrigin(): Promise<string> {
  if (publicUrl()) return publicUrl();
  const head = await headers(), host = head.get("x-forwarded-host") ?? head.get("host") ?? "localhost:3000";
  return `${head.get("x-forwarded-proto")?.split(",")[0] ?? (/^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https")}://${host}`.toLowerCase();
}
