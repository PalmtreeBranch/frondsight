import { callerOf, json, parse, preflight } from "@/lib/api/http.ts";
import { oauthAnswer, tooMany } from "@/lib/api/oauth.ts";
import { registerApp } from "@/lib/auth/oauth.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";

/** An app introduces itself. That opens nothing yet: somebody who is signed in has to let it in. */
export async function POST(request: Request) {
  if (!limits.register.allow(callerOf(request)) || !limits.registerAll.allow("all")) return tooMany();
  return oauthAnswer(request, async text => json(await registerApp(parse(text)), 201));
}
export const OPTIONS = preflight;
