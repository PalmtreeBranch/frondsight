import { json, preflight } from "@/lib/api/http.ts";
import { oauthAnswer, readForm } from "@/lib/api/oauth.ts";
import { endByToken } from "@/lib/auth/oauth.ts";

/** Ends a connection from the side of the app. The answer is the same whether the token was still good or not. */
export const POST = (request: Request) => oauthAnswer(request, async text => { const { app, word } = await readForm(text); await endByToken(word("token") ?? "", app); return json({}); });
export const OPTIONS = preflight;
