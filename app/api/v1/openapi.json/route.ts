import { json, open } from "@/lib/api/http.ts";
import { openapi } from "@/lib/docs/openapi.ts";
import { requestOrigin } from "@/lib/origin.ts";

/**
 * What can be asked and sent, for programs that make their own calls from it. It holds nothing of any site, so it needs no key.
 * Only the caller may keep it: where no address is set it says the one of the request, and a cache for many would give that to all.
 */
export const GET = async () => open(json(openapi(await requestOrigin()), 200, { "cache-control": "private, max-age=3600" }));
