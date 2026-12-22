import { json, open, preflight } from "@/lib/api/http.ts";
import { serverMetadata } from "@/lib/auth/oauth.ts";
import { requestOrigin } from "@/lib/origin.ts";

/** Says how the sign-in works: where to register, where to ask somebody, and where to fetch tokens. */
export const GET = async () => open(json(serverMetadata(await requestOrigin())));
export const OPTIONS = preflight;
