import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { hosted, publicUrl } from "../core/env.ts";
import { callOut, insteadOf, OutsideProblem, type Answer, type Call } from "../core/outside.ts";
import { randomToken, safeEqual } from "../core/secret.ts";
import { tellOperator } from "../operator-notes.ts";
import { challengeOf } from "../search/google.ts";
import type { Away } from "./browser.ts";
import { checkEmail } from "./rules.ts";

/**
 * Signing in with Google. The browser goes there with a state, a nonce and a challenge, and comes back with a code that only we
 * can change into a token about the person. We read their number and their address out of it, and keep the number alone. Search
 * Console has settings of its own, so that a review of one at Google never closes the door of the other.
 *
 * It was written from Google's documentation. No real account ever signed in with it.
 */
const AWAY = "https://accounts.google.com/o/oauth2/v2/auth", TOKEN = "https://oauth2.googleapis.com/token", KEYS = "https://www.googleapis.com/oauth2/v3/certs";
const HOSTS = ["oauth2.googleapis.com", "www.googleapis.com"], FORM = { "content-type": "application/x-www-form-urlencoded" }, ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** Where Google sends the browser back to. It is written down at Google exactly like this, so it never changes. */
export const googleReturn = (): string => `${publicUrl()}/api/google/signin/callback`;
const client = () => { const id = process.env.GOOGLE_CLIENT_ID?.trim(), secret = process.env.GOOGLE_CLIENT_SECRET?.trim(); return id && secret && publicUrl() ? { id, secret } : undefined; };
/** Without both settings, and an address of our own, there is no button. */
export const googleReady = (): boolean => !!client();

/** Why nobody came in. The word stands in an address and the text cannot, because anybody can write an address. */
export const GOOGLE_SAID = {
  stopped: "You stopped at Google. Nothing has changed.",
  strange: "This did not start here, or it took too long. Try again.",
  silent: "Google does not answer right now. Come in another way, or try again in a few minutes.",
  install: "Google does not know this FrondSight. Whoever runs it has to look at GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
  nobody: "Nobody with the address of this Google account has an account here. Ask an admin to add you.",
  closed: "Nobody new can sign up here at the moment.",
  unproven: "Google does not vouch for the address of this account. Sign in another way first, and join Google in your account there.",
  many: "Too many tries. Wait a minute and try again.",
  mails: "Several mails to this address were asked for today. Look in the spam folder, or try again tomorrow.",
  other: "This Google account opens another account here already.",
} as const;
export type GoogleWhy = keyof typeof GOOGLE_SAID;
/** What a page says about the word in its address. */
export const googleSaid = (why: string | undefined): string | undefined => (why && Object.hasOwn(GOOGLE_SAID, why) ? GOOGLE_SAID[why as GoogleWhy] : undefined);
export class GoogleProblem extends Error {
  readonly why: GoogleWhy;
  constructor(why: GoogleWhy) { super(GOOGLE_SAID[why]); this.name = "GoogleProblem"; this.why = why; }
}

/** The address to go to, and what the browser keeps until it is back. */
export function toGoogle(more: Pick<Away, "next" | "site" | "join"> = {}): { address: string; away: Away } {
  const away = { state: randomToken(24), nonce: randomToken(24), verifier: randomToken(48), ...more };
  return { away, address: `${insteadOf(new URL(AWAY))}?${new URLSearchParams({ client_id: client()!.id, redirect_uri: googleReturn(), response_type: "code", scope: "openid email", state: away.state, nonce: away.nonce, code_challenge: challengeOf(away.verifier), code_challenge_method: "S256", prompt: "select_account" })}` };
}

const read = (answer: Answer): any => { try { return answer.json(); } catch { return null; } };
async function ask(address: string, call: Call = {}): Promise<Answer> {
  try { return await callOut(address, { ...call, ours: true, hosts: HOSTS, timeout: 10_000, most: 200_000 }); }
  catch (error) { throw error instanceof OutsideProblem ? new GoogleProblem("silent") : error; }
}

/** The keys that Google signs with, as long as Google says that they count, and never for more than a day. */
interface Keys { until: number; keys: Map<string, KeyObject> }
const holder = globalThis as unknown as { __frondsightGoogleKeys?: Keys };
async function keyOf(id: string, now: number): Promise<KeyObject | undefined> {
  const known = holder.__frondsightGoogleKeys;
  if (known && known.until > now && known.keys.has(id)) return known.keys.get(id);
  // One that is not known yet can be from today. The token comes from Google itself, so no stranger can have us ask again and again.
  const answer = await ask(KEYS), said = read(answer), keys: Keys["keys"] = new Map();
  if (!answer.ok || !Array.isArray(said?.keys)) throw new GoogleProblem("silent");
  for (const key of said.keys as (JsonWebKey & { kid?: unknown; use?: unknown })[]) if (key.kty === "RSA" && typeof key.kid === "string" && (key.use ?? "sig") === "sig") try { keys.set(key.kid, createPublicKey({ key, format: "jwk" })); } catch { /* One that nobody can read is as good as none. */ }
  const seconds = Number(/max-age=(\d+)/.exec(answer.headers.get("cache-control") ?? "")?.[1] ?? 0);
  holder.__frondsightGoogleKeys = { until: now + Math.min(Math.max(seconds, 300), 86_400) * 1_000, keys };
  return keys.get(id);
}

const part = (text: string | undefined): Record<string, unknown> => { try { return Object(JSON.parse(Buffer.from(text ?? "", "base64url").toString())); } catch { return {}; } };
/** What Google says about the person, once it is certain that Google said it, to us, now, and in answer to this question. */
async function claimsOf(token: string, nonce: string, now: number): Promise<Record<string, unknown>> {
  const [head, body, signature, more] = token.split("."), { alg, kid } = part(head), key = alg === "RS256" && typeof kid === "string" && more === undefined ? await keyOf(kid, now) : undefined;
  if (!key || !signature || !verify("RSA-SHA256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) throw new GoogleProblem("strange");
  const claims = part(body), at = now / 1_000;
  // A minute for clocks that do not agree.
  const good = ISSUERS.includes(String(claims.iss)) && claims.aud === client()!.id && Number(claims.exp) > at - 60 && !(Number(claims.iat) > at + 300) && typeof claims.nonce === "string" && safeEqual(claims.nonce, nonce);
  if (!good) throw new GoogleProblem("strange");
  return claims;
}

/** The names Google has for "this is not one of my clients". */
const UNKNOWN = /^(invalid_client|deleted_client|disabled_client|unauthorized_client|redirect_uri_mismatch)$/;
/**
 * Whether Google knows the two settings, for whoever sets them up. A code that nobody ever got is turned down for what it is only
 * when they are right. Gives back what Google calls the problem, or nothing. Whether the return address stands there too, only
 * somebody who signs in finds out.
 */
export async function googleProblem(): Promise<string | undefined> {
  const { id, secret } = client()!, answer = await ask(TOKEN, { method: "POST", headers: FORM, body: new URLSearchParams({ grant_type: "authorization_code", code: "4/0never", client_id: id, client_secret: secret, redirect_uri: googleReturn() }).toString() }), error = read(answer)?.error;
  if (error === "invalid_grant") return undefined;
  return typeof error === "string" && error ? error : `an answer with ${answer.status}`;
}

export interface GooglePerson {
  /** The number that Google has for them. It stays when their address becomes another one. */ subject: string; email: string;
  /** Google itself runs the mailbox. Any other address was theirs when they made the account at Google, and can be somebody else's by now. */ proven: boolean;
}
/** Changes the code that came back into who it is about. */
export async function whoIs(code: string, { nonce, verifier }: Pick<Away, "nonce" | "verifier">, now = Date.now()): Promise<GooglePerson> {
  const { id, secret } = client()!, answer = await ask(TOKEN, { method: "POST", headers: FORM, body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: id, client_secret: secret, redirect_uri: googleReturn(), code_verifier: verifier }).toString() }), said = read(answer);
  if (!answer.ok) {
    const error = String(said?.error ?? "");
    if (UNKNOWN.test(error)) {
      await tellOperator("google", `Nobody can sign in with Google, because Google answers "${error}". Look at GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, and at the return address there: ${googleReturn()}`);
      throw new GoogleProblem(hosted() ? "silent" : "install");
    }
    // A code is good once, and for a few minutes.
    throw new GoogleProblem(error === "invalid_grant" ? "strange" : "silent");
  }
  const claims = await claimsOf(String(said?.id_token ?? ""), nonce, now), subject = String(claims.sub ?? "");
  if (!/^[\x21-\x7e]{1,255}$/.test(subject)) throw new GoogleProblem("strange");
  let email: string; try { email = checkEmail(claims.email); } catch { throw new GoogleProblem("strange"); }
  return { subject, email, proven: claims.email_verified === true && (email.endsWith("@gmail.com") || (typeof claims.hd === "string" && claims.hd !== "")) };
}
