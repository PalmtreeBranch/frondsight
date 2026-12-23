import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { Gate, isBusy } from "../core/gate.ts";
import { callOut, OutsideProblem, type Answer } from "../core/outside.ts";
import { VERSION } from "../version.ts";
import type { GoogleGroup, SearchDimension } from "./filters.ts";
import { usable } from "./property.ts";

/**
 * The calls to Google Search Console and what its answers mean. Nothing in here knows a site or the database.
 *
 * It was written from Google's documentation and from answers that others published. No real account ever answered it.
 */
export const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN = "https://oauth2.googleapis.com/token", REVOKE = "https://oauth2.googleapis.com/revoke", API = "https://www.googleapis.com/webmasters/v3", HOSTS = ["oauth2.googleapis.com", "www.googleapis.com"];
const SECONDS = 10;

/**
 * What went wrong, in words for whoever looks at the page. `why` can stand in an address, the text cannot, because anybody
 * can write an address.
 */
export const SEARCH_SAID = {
  none: "Search Console is not connected.",
  choose: "Choose which property of Search Console belongs to this site.",
  stale: "This sign-in was used already, or it took longer than a quarter of an hour. Connect once more.",
  refused: "You did not agree at Google, so nothing is connected.",
  partly: "Google did not give the right to read Search Console. Connect once more, and agree to the one thing that Google asks.",
  ended: "Google has ended this connection. Connect once more.",
  key: "Google does not accept this key any more. Make a new one in Google Cloud, and paste it here.",
  denied: "This Google account may not read the property. An owner of it can give access in Search Console, under Settings, Users and permissions.",
  off: "The Search Console API is switched off in the Google Cloud project that this connection uses. Whoever has that project can switch it on. It takes a few minutes to count.",
  busy: "Google wants no more questions for now, so the next one has to wait.",
  later: "Google does not answer right now. It will be asked again soon.",
  full: "Too many questions to Google are waiting right now. Try again in a moment.",
  install: "Google does not know this FrondSight. Whoever runs it has to look at GOOGLE_SEARCH_CLIENT_ID and GOOGLE_SEARCH_CLIENT_SECRET.",
  clock: "The clock of this server is wrong, so Google does not accept what it signs. Whoever runs FrondSight has to set it.",
  wrong: "Google did not understand the question. That is a mistake in FrondSight, so please report it.",
} as const;
export type SearchWhy = keyof typeof SEARCH_SAID;
export class SearchProblem extends Error {
  readonly why: SearchWhy;
  /** Where the way out begins at Google, when it named an address. */ readonly link: string | null;
  constructor(why: SearchWhy, text: string = SEARCH_SAID[why], link: string | null = null) { super(text); this.name = "SearchProblem"; this.why = why; this.link = link; }
}
/** Pages and routes each have a copy of this file, so `instanceof` knows only half of them. */
export const isSearchProblem = (error: unknown): error is SearchProblem => (error as { name?: unknown } | null | undefined)?.name === "SearchProblem";

/** Google is asked by four at once in all, and one for a site. Nobody holds a connection to the database meanwhile. */
const holder = globalThis as unknown as { __frondsightGoogle?: Gate };
export async function inTurn<T>(siteId: string, work: () => Promise<T>): Promise<T> {
  try { return await (holder.__frondsightGoogle ??= new Gate({ each: 1, all: 4, line: 100, patience: 60_000 })).run(siteId, work); }
  catch (error) { throw isBusy(error) ? new SearchProblem("full") : error; }
}

const read = (answer: Answer): any => { try { return answer.json(); } catch { return null; } };
async function call(address: string, options: { method?: "POST"; headers?: Record<string, string>; body?: string; most?: number; tries?: number; signal?: AbortSignal }): Promise<Answer> {
  // Google packs its answers only for a program that has this word in its name.
  try { return await callOut(address, { ...options, ours: true, hosts: HOSTS, timeout: SECONDS * 1_000, headers: { "user-agent": `FrondSight/${VERSION} (gzip)`, ...options.headers } }); }
  catch (error) { throw error instanceof OutsideProblem ? new SearchProblem("later") : error; }
}

// Signing in

const FORM = { "content-type": "application/x-www-form-urlencoded" };
/** The right to ask for about an hour. It is never written down anywhere. */
export interface Access { token: string; /** Milliseconds. A minute before its end, so that it is still good when it arrives. */ until: number; /** When the person's yes ends, if they gave it only for a time. */ ends: string | null }
interface Granted extends Access { refresh: string | null }

/** Why Google gives no token. For a key, its description says more than its error. */
function tokenProblem(answer: Answer, key: boolean): SearchProblem {
  const said = read(answer), error = String(said?.error ?? ""), more = String(said?.error_description ?? "");
  if (answer.status === 429 || answer.status >= 500 || !error) return new SearchProblem(answer.status === 429 ? "busy" : "later");
  if (key) return new SearchProblem(/short-lived|iat and exp/i.test(more) ? "clock" : "key");
  if (/^(invalid_client|deleted_client|disabled_client|unauthorized_client|redirect_uri_mismatch)$/.test(error)) return new SearchProblem("install");
  return new SearchProblem(error === "invalid_grant" ? "ended" : "wrong");
}
async function token(form: Record<string, string>, options: { key?: boolean; tries?: number; signal?: AbortSignal; now?: number }): Promise<Granted> {
  const now = options.now ?? Date.now(), answer = await call(TOKEN, { method: "POST", headers: FORM, body: new URLSearchParams(form).toString(), most: 100_000, tries: options.tries, signal: options.signal });
  if (!answer.ok) throw tokenProblem(answer, options.key ?? false);
  const said = read(answer), text = (value: unknown) => (typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value) ? value : null), seconds = (value: unknown) => (typeof value === "number" && value > 0 && value < 1e9 ? value : null), given = text(said?.access_token);
  if (!given) throw new SearchProblem("later");
  // With one single right there is no box that a person could leave empty. It is looked at all the same.
  if (form.grant_type === "authorization_code" && typeof said.scope === "string" && !said.scope.split(" ").includes(SCOPE)) throw new SearchProblem("partly");
  const ends = seconds(said.refresh_token_expires_in);
  return { token: given, until: now + Math.max(0, (seconds(said.expires_in) ?? 3_600) - 60) * 1_000, refresh: text(said.refresh_token), ends: ends === null ? null : new Date(now + ends * 1_000).toISOString() };
}

export interface Client { id: string; secret: string; /** Where Google sends the browser back to, exactly as it is written there. */ back: string }
export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
/** Where a person agrees. One right and nothing else is asked for, so Google tells neither a name nor an address. */
export const agreeAddress = (client: Client, state: string, verifier: string) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: client.id, redirect_uri: client.back, response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent select_account", state, code_challenge: challengeOf(verifier), code_challenge_method: "S256" })}`;
/** The code that came back is good once, so it is tried once. */
export async function tokenByCode(client: Client, code: string, verifier: string): Promise<Granted & { refresh: string }> {
  const granted = await token({ grant_type: "authorization_code", code, client_id: client.id, client_secret: client.secret, redirect_uri: client.back, code_verifier: verifier }, {}).catch(error => { throw isSearchProblem(error) && error.why === "ended" ? new SearchProblem("stale") : error; });
  if (!granted.refresh) throw new SearchProblem("partly");
  return { ...granted, refresh: granted.refresh };
}
export const tokenByRefresh = (client: Client, refresh: string, signal?: AbortSignal): Promise<Access> => token({ grant_type: "refresh_token", refresh_token: refresh, client_id: client.id, client_secret: client.secret }, { tries: 2, signal });

/** What is kept of the key file of a service account. The file names an address for signing in as well. That one is never used, because a stranger could have written it. */
export interface ServiceKey { client_email: string; private_key: string; private_key_id: string | null }
const LARGEST = 64 * 1024;
/** Reads a pasted key file, or throws a sentence that says what is wrong with it. */
export function readServiceKey(text: string): ServiceKey {
  if (text.length > LARGEST) throw new Error("This is too long for a key. Paste the file that Google Cloud gave you, and nothing else.");
  let file: Record<string, unknown> | null = null, key: KeyObject | undefined;
  try { file = JSON.parse(text); } catch { /* said below */ }
  if (!file || typeof file !== "object") throw new Error("This is not a key of a service account. Open the JSON file that Google Cloud gave you, and paste everything in it, from the first bracket to the last.");
  if (file.type !== "service_account") throw new Error(file.web || file.installed ? "This is a client for signing in, and not the key of a service account. In Google Cloud, open Service accounts, choose yours, then Keys, Add key." : "This is not the key of a service account. In Google Cloud, open Service accounts, choose yours, then Keys, Add key, and take JSON.");
  const email = String(file.client_email ?? ""), id = String(file.private_key_id ?? "");
  if (!/^[a-z0-9._-]{1,100}@[a-z0-9.-]{1,150}\.gserviceaccount\.com$/i.test(email)) throw new Error("There is no address of a service account in this file. Download the key once more.");
  try { key = createPrivateKey(String(file.private_key ?? "")); } catch { /* said below */ }
  const bits = key?.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key?.asymmetricKeyType !== "rsa" || bits < 2_048 || bits > 4_096) throw new Error("The private key in this file cannot be used. Download the key once more, and paste the file as it is.");
  return { client_email: email, private_key: key.export({ type: "pkcs8", format: "pem" }).toString(), private_key_id: /^[\w-]{1,200}$/.test(id) ? id : null };
}
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** What a service account signs to say who it is. `at` is in seconds. */
export function assertionOf(key: ServiceKey, at: number): string {
  const input = `${part({ alg: "RS256", typ: "JWT", ...(key.private_key_id ? { kid: key.private_key_id } : {}) })}.${part({ iss: key.client_email, scope: SCOPE, aud: TOKEN, iat: at, exp: at + 3_600 })}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), createPrivateKey(key.private_key)).toString("base64url")}`;
}
/** Half a minute back, because a clock that is a little fast would sign for a time that has not come yet. */
export const tokenByKey = (key: ServiceKey, signal?: AbortSignal, now = Date.now()): Promise<Access> =>
  token({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertionOf(key, Math.floor(now / 1_000) - 30) }, { key: true, tries: 2, signal, now });

/** Takes the yes of a person back. It ends every connection of that Google account with this install. One that Google does not know any more is gone as well. */
export async function takeBack(refresh: string, signal?: AbortSignal): Promise<void> {
  const answer = await call(REVOKE, { method: "POST", headers: FORM, body: new URLSearchParams({ token: refresh }).toString(), most: 100_000, tries: 2, signal });
  if (answer.status === 429 || answer.status >= 500) throw new SearchProblem("later");
}

// Asking

/** Google's reasons, with the status alone when it names none. */
function apiProblem(answer: Answer): SearchProblem {
  const error = read(answer)?.error, message = String(error?.message ?? "").slice(0, 2_000), reason = String(error?.errors?.[0]?.reason ?? error?.details?.[0]?.reason ?? "");
  if (answer.status === 429 || /quota|limit/i.test(reason)) return new SearchProblem("busy");
  if (answer.status >= 500) return new SearchProblem("later");
  if (answer.status === 401 || /^account(Deleted|Disabled)$/.test(reason)) return new SearchProblem("ended");
  if (/^(accessNotConfigured|SERVICE_DISABLED)$/.test(reason) || /has not been used in project/.test(message)) {
    const link = URL.parse(/https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"'<>]+/.exec(message)?.[0] ?? "");
    return new SearchProblem("off", undefined, link?.href ?? null);
  }
  if (answer.status === 403 || answer.status === 404) return new SearchProblem("denied");
  return new SearchProblem("wrong");
}
const bearer = (access: Pick<Access, "token">) => ({ authorization: `Bearer ${access.token}` });

/** The properties that an account can read. One account can see those of many people, so who may look at this list is decided elsewhere. */
export async function listProperties(access: Pick<Access, "token">, signal?: AbortSignal): Promise<string[]> {
  const answer = await call(`${API}/sites`, { headers: bearer(access), most: 5_000_000, tries: 2, signal });
  if (!answer.ok) throw apiProblem(answer);
  const said = read(answer);
  if (!said || typeof said !== "object") throw new SearchProblem("later");
  return usable(said);
}

export interface Question { startDate: string; endDate: string; dimensions: SearchDimension[]; dimensionFilterGroups?: GoogleGroup[]; aggregationType?: "byPage"; rowLimit: number }
/** One line of an answer: what was asked for, in the order in which it was asked, then clicks, how often it was shown, and the average position. */
export type Line = [keys: string[], clicks: number, shown: number, position: number | null];
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** One question about one property, with whole and final days only. A line that lacks what was asked for is left out. */
export async function askGoogle(access: Pick<Access, "token">, siteUrl: string, question: Question, signal?: AbortSignal): Promise<Line[]> {
  const answer = await call(`${API}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query?prettyPrint=false&fields=rows(keys,clicks,impressions,position),metadata`, {
    method: "POST", headers: { ...bearer(access), "content-type": "application/json" }, body: JSON.stringify({ ...question, type: "web", startRow: 0, dataState: "final" }), most: 12_000_000, tries: 2, signal });
  if (!answer.ok) throw apiProblem(answer);
  const said = read(answer);
  if (!said || typeof said !== "object") throw new SearchProblem("later");
  const lines: Line[] = [];
  for (const row of Array.isArray(said.rows) ? said.rows : []) {
    if (lines.length >= question.rowLimit) break;
    const keys = row?.keys;
    if (!Array.isArray(keys) || keys.length < question.dimensions.length || !keys.every(key => typeof key === "string")) continue;
    lines.push([keys.slice(0, question.dimensions.length), count(row.clicks), count(row.impressions), typeof row.position === "number" && row.position >= 1 ? row.position : null]);
  }
  return lines;
}

/** A day at Google begins at midnight in California. */
const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
export const googleDay = (at: Date): string => pacific.format(at);
