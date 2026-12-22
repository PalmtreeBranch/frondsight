import { json, preflight } from "@/lib/api/http.ts";
import { oauthAnswer, readForm } from "@/lib/api/oauth.ts";
import { isHere, Refusal, renewTokens, tokensForCode } from "@/lib/auth/oauth.ts";
import { requestOrigin } from "@/lib/origin.ts";

/** Trades the code from the consent page for tokens, and later the old tokens for new ones. */
export const POST = (request: Request) => oauthAnswer(request, async text => {
  const { app, word } = await readForm(text), kind = word("grant_type");
  if (!isHere(word("resource"), await requestOrigin())) throw new Refusal("invalid_target", "FrondSight gives no tokens for that address.");
  if (kind === "authorization_code") return json(await tokensForCode({ app, code: word("code") ?? "", redirect: word("redirect_uri"), verifier: word("code_verifier") ?? "" }));
  if (kind === "refresh_token") return json(await renewTokens({ app, token: word("refresh_token") ?? "" }));
  throw new Refusal("unsupported_grant_type", "Send grant_type as authorization_code or refresh_token.");
});
export const OPTIONS = preflight;
