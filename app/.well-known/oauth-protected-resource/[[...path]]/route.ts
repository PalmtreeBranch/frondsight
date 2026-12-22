import { json, open, preflight } from "@/lib/api/http.ts";
import { resourceMetadata } from "@/lib/auth/oauth.ts";
import { requestOrigin } from "@/lib/origin.ts";

/** Says where to sign in for /api/mcp. Apps look here first, with the path of the MCP address behind it or without. */
export async function GET(_: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const path = (await params).path?.join("/") ?? "";
  return open(path === "" || path === "api/mcp" ? json(resourceMetadata(await requestOrigin())) : json({ error: "Nothing here." }, 404));
}
export const OPTIONS = preflight;
