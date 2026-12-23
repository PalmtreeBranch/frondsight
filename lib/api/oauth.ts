import { isKnownApp, Refusal } from "../auth/oauth.ts";
import { limits } from "../ingest/ratelimit.ts";
import { whereToTurn } from "../operator.ts";
import { callerOf, json, open, readBody } from "./http.ts";

/** Runs one of the addresses that apps talk to, and puts every outcome in the form that OAuth has for it. */
export async function oauthAnswer(request: Request, work: (text: string) => Promise<Response>): Promise<Response> {
  if (!limits.token.allow(callerOf(request))) return tooMany();
  try {
    const text = await readBody(request, 20_000);
    if (text === null) throw new Refusal("invalid_request", "The body is too large.");
    return open(await work(text));
  } catch (error) {
    if (error instanceof Refusal) return open(json({ error: error.kind, error_description: error.message }, error.kind === "invalid_client" ? 401 : 400));
    console.error("[frondsight] app sign-in failed:", error);
    return open(json({ error: "server_error", error_description: `Something went wrong here. ${whereToTurn()}` }, 500));
  }
}
export const tooMany = () => open(json({ error: "too_many_requests", error_description: "Too many requests. Wait a minute." }, 429, { "retry-after": "60" }));

/** The fields of a form. One that comes twice is refused, because two readers could each believe another one. */
export async function readForm(text: string): Promise<{ app: string; word: (key: string) => string | undefined }> {
  const form = new URLSearchParams(text);
  const word = (key: string) => { const all = form.getAll(key); if (all.length > 1) throw new Refusal("invalid_request", `Send ${key} once.`); return all[0] || undefined; };
  const app = word("client_id");
  if (!(await isKnownApp(app))) throw new Refusal("invalid_client", "FrondSight does not know this client_id. Register again.");
  return { app: app!, word };
}
