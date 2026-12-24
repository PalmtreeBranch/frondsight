import { isAllowed } from "@/lib/domain/allowed.ts";

/**
 * Caddy asks this before it gets a certificate for a name: 200 is yes, and everything else is no. It comes from inside of our
 * own network. The Caddyfile lets nobody else here, and whoever gets here all the same hears about a name only what the lists
 * of certificates tell everybody.
 */
export async function GET(request: Request) {
  const name = new URL(request.url).searchParams.get("domain") ?? "";
  return new Response(null, { status: await isAllowed(name.toLowerCase()) ? 200 : 404, headers: { "cache-control": "no-store" } });
}
