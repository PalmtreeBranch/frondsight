import { hosted } from "@/lib/core/env.ts";
import { llms } from "@/lib/docs/llms.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
/** For assistants, which look for it at this address. On an install of one's own there is none, because everything it leads to is for whoever is signed in. */
export async function GET() {
  if (!hosted()) return new Response("Not found", { status: 404 });
  return new Response(llms(await requestOrigin()), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
