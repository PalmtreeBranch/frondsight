import { createHash } from "node:crypto";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hmac, randomToken, safeEqual, sha256 } from "../core/secret.ts";
import { hosted } from "../core/env.ts";
import { callOut } from "../core/outside.ts";
import { limits } from "../ingest/ratelimit.ts";
import type { Site } from "../core/sites.ts";
import type { By } from "../reports/types.ts";
import { lockedText, standing } from "../workspace/standing.ts";
import { OLD_APPS, openKey, opensSites, siteOf, Refused, type Opened } from "./keys.ts";
import { REACHES, sitesFor, workspaceFor } from "./rights.ts";
import { APP_RIGHTS, can, isRight, type Right, type Role } from "./roles.ts";

/**
 * Sign-in for apps such as claude.ai: OAuth with PKCE, the way the MCP specification asks for it.
 *
 * Any app may register, and what it says about itself proves nothing. What counts is somebody who is signed in here, reads
 * where the answer will go, ticks what it may do and on which sites, and says yes. The app then gets a token for an hour and one
 * to renew it with. Only their hashes are stored.
 */

/** A no, in the words that the protocol has for it. */
export class Refusal extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) { super(message); this.kind = kind; }
}

const HOUR = 3600;
/** What an app can ask for today. Costs of ads come from scripts with a key, and an assistant has no way to send them yet. */
export const OFFERED: readonly Right[] = APP_RIGHTS.filter(right => right !== "spend");
const SCOPE = OFFERED.join(" ");
/** What was asked for, out of the words that came along. "reports" is what it was called before there was a choice, and whoever says nothing is offered all of it. Reading sums is the least that an app gets. */
export function askedFor(scope: string | undefined): Right[] {
  const words = (scope ?? "").split(/\s+/), asked = OFFERED.filter(right => words.includes(right) || (words.includes("reports") && OLD_APPS.includes(right)));
  return asked.length ? [...new Set<Right>(["read", ...asked])] : [...OFFERED];
}
/** The address that an app connects to. A token is only good here. */
export const mcpAddress = (origin: string) => `${origin}/api/mcp`;
export const resourceMetadata = (origin: string) => ({ resource: mcpAddress(origin), authorization_servers: [origin], scopes_supported: OFFERED, bearer_methods_supported: ["header"], resource_name: "FrondSight" });
export const serverMetadata = (origin: string) => ({
  issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/api/oauth/token`, registration_endpoint: `${origin}/api/oauth/register`, revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"], scopes_supported: OFFERED, authorization_response_iss_parameter_supported: true,
  // An app that finds this does not register any more. An install of one's own may stand where it reaches nobody outside, and connected apps there before, so it goes on asking them to register.
  ...(hosted() ? { client_id_metadata_document_supported: true } : {}),
});
/** Goes with a 401, and tells the app where to sign in. */
export const challenge = (origin: string, wrong: boolean) => `Bearer ${wrong ? 'error="invalid_token", error_description="Sign in again, or use another key.", ' : ""}resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", scope="${SCOPE}"`;

/* Registering */

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
/** Editors that open an address of their own. Other apps can turn their domain around, as in com.example.app. */
const EDITORS = ["cursor:", "vscode:", "vscode-insiders:", "windsurf:", "zed:"];

/** An address that an app may be answered at. Never one that runs code, and plain http only on the same computer. */
export function checkRedirect(value: unknown): string {
  const wrong = new Refusal("invalid_redirect_uri", "Use an https address, http on localhost, or an address that only your app opens, such as com.example.app:/callback.");
  if (typeof value !== "string" || value.length > 500 || /[^\x21-\x7e]|[\\#]/.test(value)) throw wrong;
  let url: URL;
  try { url = new URL(value); } catch { throw wrong; }
  if (url.username || url.password) throw wrong;
  if (url.protocol === "https:" || url.protocol === "http:") { if (!/^https?:\/\/[^/]/i.test(value) || (url.protocol === "http:" && !LOOPBACK.includes(url.hostname))) throw wrong; }
  else if (!EDITORS.includes(url.protocol) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+:$/.test(url.protocol)) throw wrong;
  return value;
}

const onThisComputer = (value: string) => { const url = new URL(value); return url.protocol === "http:" && LOOPBACK.includes(url.hostname) ? url.hostname + url.pathname + url.search : undefined; };
/** The address must be one that the app registered, to the letter. Only on the same computer may the port differ, because an app takes one that is free. */
export function isRegistered(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  try { const own = onThisComputer(checkRedirect(asked)); return own !== undefined && registered.some(item => onThisComputer(item) === own); } catch { return false; }
}

/** Who gets the answer, read from the address it goes to and not from the name that an app gives itself. */
export function receiver(redirect: string): { host: string; /** Whether it is a program on the computer of the person who says yes. */ local: boolean } {
  const url = new URL(redirect);
  return url.protocol === "https:" ? { host: url.host, local: false } : { host: url.protocol === "http:" ? url.hostname : url.protocol.slice(0, -1), local: true };
}
/** What an app is called on our pages: by the address that gets the answers, because what it calls itself proves nothing. Only a program on somebody's own computer has no more than that. */
export const calledApp = (name: string, redirect: string): string => { const { host, local } = receiver(redirect); return local ? name || "An app on a computer" : host; };

/** No line breaks, and nothing invisible that could turn the text on the page around. */
const clean = (value: unknown) => (typeof value === "string" ? [...value.slice(0, 1_000).normalize("NFKC").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim()].slice(0, 80).join("") : "");

export async function registerApp(body: any) {
  const asked = body?.redirect_uris;
  if (!Array.isArray(asked) || !asked.length || asked.length > 10) throw new Refusal("invalid_redirect_uri", "Give from one to ten redirect_uris.");
  const addresses = [...new Set(asked.map(checkRedirect))], id = `fs_client_${randomToken(16)}`, name = clean(body.client_name);
  const row = await one<{ created_at: Date }>("insert into frondsight.oauth_clients (id, name, redirect_uris) values ($1, $2, $3) returning created_at", [id, name, addresses]);
  return { client_id: id, client_id_issued_at: Math.floor(row!.created_at.getTime() / 1000), ...(name ? { client_name: name } : {}), redirect_uris: addresses, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE };
}

/** An app can also be known by an https address, where a document says what it is called and where it may be answered. Nobody has to register it then. */
function documentAt(id: string): URL | undefined {
  const url = hosted() && id.startsWith("https://") && id.length <= 500 ? URL.parse(id) : null;
  // Spelled in one way only, so that nobody gets a second entry out of dots, capitals or a port that goes without saying.
  return url && url.href === id && url.pathname !== "/" && !url.username && !url.password && !url.search && !id.includes("#") ? url : undefined;
}
/**
 * Reads such a document. A stranger names the address, so it goes through the guard on every install, follows nothing, and what
 * went wrong is told to nobody: that would say what stands behind an address. Only somebody who is signed in gets here, and each
 * has a number of tries of their own, so nobody uses up those of others.
 */
async function readDocument(id: string, { host }: URL, person: string): Promise<{ name: string; addresses: string[] } | undefined> {
  if (!limits.register.allow(`document ${person}`) || !limits.registerAll.allow("documents")) return undefined;
  try {
    const answer = await callOut(id, { headers: { accept: "application/json" }, guard: true, most: 10_000, timeout: 5_000 }), said = answer.status === 200 ? answer.json() : undefined, asked = said?.redirect_uris;
    // A secret in a document that everybody can read is none.
    if (said?.client_id !== id || !Array.isArray(asked) || asked.length > 50 || "client_secret" in said || /^client_secret/.test(String(said.token_endpoint_auth_method))) return undefined;
    const name = clean(said.client_name), addresses = [...new Set(asked.filter(one => { try { return !!checkRedirect(one); } catch { return false; } }))];
    // Whoever has the address wrote the name, so it stands beside it.
    return name && addresses.length ? { name: `${[...name].slice(0, 60).join("")} (${host})`, addresses } : undefined;
  } catch { return undefined; }
}
interface Client { id: string; name: string; redirect_uris: string[] }
/** The app that an id belongs to. What a document said counts for an hour, and one that is gone or broken by then opens nothing new. */
async function appBy(id: string, person: string): Promise<Client | undefined> {
  const url = documentAt(id); if (!url && id.length >= 100) return undefined;
  const known = await one<Client>(`select id, name, redirect_uris from frondsight.oauth_clients where id = $1${url ? " and checked_at > now() - interval '1 hour'" : ""}`, [id]); if (known || !url) return known;
  const read = await readDocument(id, url, person);
  return read && one<Client>("insert into frondsight.oauth_clients (id, name, redirect_uris, checked_at) values ($1, $2, $3, now()) on conflict (id) do update set name = excluded.name, redirect_uris = excluded.redirect_uris, checked_at = excluded.checked_at returning id, name, redirect_uris", [id, read.name, read.addresses]);
}

/* Asking somebody */

export interface Ask { app: string; name: string; redirect: string; state?: string; challenge: string; /** What it asks for, as far as an app can have it. */ rights: Right[] }
export type Asked = { ask: Ask; /** Where a no leads. */ back: string } | { ask?: undefined; problem: string; /** Only set when the app may be told about it. */ back?: string };

/** The answer goes along in the address. "iss" says who answers, so an app that talks to several servers cannot mix them up. */
const answerAt = (redirect: string, origin: string, state: string | undefined, values: Record<string, string>) => `${redirect}${redirect.includes("?") ? "&" : "?"}${new URLSearchParams({ ...values, ...(state === undefined ? {} : { state }), iss: origin })}`;

/** An app may say which address it wants a token for. Any other address than this one is a mix-up, or a trick. */
export function isHere(resource: string | undefined, origin: string): boolean {
  if (resource === undefined) return true;
  try { const url = new URL(resource); return url.origin === new URL(origin).origin && /^(\/api\/mcp)?\/?$/.test(url.pathname) && !url.search && !url.hash; } catch { return false; }
}

/** Reads what an app asks for. `person` is whoever is asked. Nobody is sent anywhere on their own: a problem is shown here, with a button that leads back. */
export async function readAsk(query: Record<string, unknown>, origin: string, person = ""): Promise<Asked> {
  const word = (key: string) => { const value = query[key]; return typeof value === "string" && value ? value : undefined; };
  const id = word("client_id"), app = id ? await appBy(id, person) : undefined;
  if (!app && id && documentAt(id)) return { problem: "This app is known by an address of its own, and FrondSight could not read there who it is. Try again from the app in a few minutes." };
  if (!app) return { problem: "FrondSight does not know this app, or has forgotten it. Remove the connection in the app, then add it again." };
  const redirect = word("redirect_uri") ?? (app.redirect_uris.length === 1 ? app.redirect_uris[0] : undefined);
  if (!redirect || !isRegistered(app.redirect_uris, redirect)) return { problem: "The app wants the answer at an address that it never registered, so it gets none. Remove the connection in the app, then add it again." };
  const state = word("state"), no = (kind: string, problem: string) => ({ problem, back: answerAt(redirect, origin, state, { error: kind, error_description: problem }) });
  if ((state?.length ?? 0) > 2_000) return { problem: "The app sent more than FrondSight takes. Try again from the app." };
  if (word("response_type") !== "code") return no("unsupported_response_type", "The app asks for a kind of sign-in that FrondSight does not have.");
  if (word("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(word("code_challenge") ?? "")) return no("invalid_request", "The app does not protect its sign-in with PKCE and S256, so FrondSight does not go on.");
  if (!isHere(word("resource"), origin)) return no("invalid_target", `The app asks for another address than ${mcpAddress(origin)}. Connect it to that one.`);
  return { ask: { app: app.id, name: app.name, redirect, state, challenge: word("code_challenge")!, rights: askedFor(word("scope")) }, back: answerAt(redirect, origin, state, { error: "access_denied", error_description: "The person said no." }) };
}

/** What an app is let in to, as somebody ticked it. `sites` is null for every site of the workspace, also those that come later. */
export interface Choice { workspace: string; sites: string[] | null; rights: Right[] }

/** What of a choice holds: `within` is all that it can be, and whoever chooses never gives more than they have themselves. It comes out of a browser, so it can be anything. */
async function held(memberId: string, choice: Choice, within: readonly Right[]): Promise<{ workspace: string; site: string | null; sites: string[] | null; rights: Right[] }> {
  const { workspace: id, sites, rights } = Object(choice) as Partial<Choice>, place = await workspaceFor(memberId, String(id ?? ""));
  if (!place) throw new Error("This workspace no longer exists. Choose another one.");
  const now = await standing(place.workspace.id);
  if (!now.reports) throw new Error(lockedText(now));
  const ticked = Array.isArray(rights) ? rights.filter(isRight) : [], given = within.filter(right => (right === "read" || ticked.includes(right)) && can(place.role, right));
  if (sites === null) {
    if (!place.all) throw new Error("You are in for some sites here, so tick each one that it may open.");
    return { workspace: place.workspace.id, site: null, sites: null, rights: given };
  }
  const theirs = (await sitesFor(memberId)).filter(site => site.workspace_id === place.workspace.id).map(site => site.id), chosen = theirs.filter(one => Array.isArray(sites) && sites.includes(one));
  if (!Array.isArray(sites) || !sites.length) throw new Error("Tick at least one site.");
  if (new Set(sites).size !== chosen.length) throw new Error("One of these sites no longer exists. Load the page again.");
  return { workspace: place.workspace.id, site: chosen.length === 1 ? chosen[0] : null, sites: chosen, rights: given };
}

const ROOM = { paid: 20, trial: 5 };
/** Somebody said yes. The address that comes back takes a code to the app, good for five minutes and for one use. Throws text for the reader when what they chose is not theirs to open. */
export async function letIn(ask: Ask, origin: string, memberId: string, choice: Choice): Promise<string> {
  const { workspace, site, sites, rights } = await held(memberId, choice, ask.rights), code = `fs_code_${randomToken(32)}`;
  if (hosted()) {
    const most = (await standing(workspace)).state === "trial" ? ROOM.trial : ROOM.paid, open = await one<{ n: number }>("select count(*)::int as n from frondsight.oauth_grants where member_id = $1 and turn > 0 and refresh_expires_at > now() and client_id <> $2", [memberId, ask.app]);
    if (open!.n >= most) throw new Error(`There is room for ${most} connected apps. Disconnect one that you no longer need, under Settings, API and assistants.`);
  }
  await sql("insert into frondsight.oauth_grants (client_id, member_id, workspace_id, site_id, sites, rights, code_hash, code_expires_at, code_challenge, redirect_uri) values ($1, $2, $3, $4, $5, $6, $7, now() + interval '5 minutes', $8, $9)", [ask.app, memberId, workspace, site, sites, rights, sha256(code), ask.challenge, ask.redirect]);
  return answerAt(ask.redirect, origin, ask.state, { code });
}
/** Gives a connection of one's own other sites or rights. The app keeps its token, and its next question goes by them. */
export async function changeApp(id: string | null, memberId: string, choice: Pick<Choice, "sites" | "rights">): Promise<void> {
  const grant = await one<{ workspace_id: string }>("select workspace_id from frondsight.oauth_grants where id = $1 and member_id = $2 and turn > 0", [id, memberId]);
  if (!grant) throw new Error("This app is no longer connected.");
  const { site, sites, rights } = await held(memberId, { ...choice, workspace: grant.workspace_id }, OFFERED);
  await sql("update frondsight.oauth_grants set site_id = $3, sites = $4, rights = $5 where id = $1 and member_id = $2", [id, memberId, site, sites, rights]);
}

/* Tokens */

export interface Tokens { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string }

/** The pair follows from the connection and the turn, so an answer that got lost on the way can be given again. */
const pairOf = (id: string, turn: number) => ({ access: `fs_app_${hmac(`${id}:${turn}`, "app access")}`, renewal: `fs_renew_${hmac(`${id}:${turn}`, "app renewal")}` });

async function handOut(db: Queryable, grant: { id: string; client_id: string; rights: Right[] | null }, turn: number): Promise<Tokens> {
  const { access, renewal } = pairOf(grant.id, turn);
  await db.query(`update frondsight.oauth_grants set access_hash = $2, access_expires_at = now() + interval '1 hour', refresh_hash = $3, refresh_expires_at = now() + interval '90 days', turn = $4,
    old_refresh_hash = case when turn < $4 then refresh_hash else old_refresh_hash end, turned_at = case when turn < $4 then now() else turned_at end, used = used and turn = $4 where id = $1`, [grant.id, sha256(access), sha256(renewal), turn]);
  await db.query("update frondsight.oauth_clients set used_at = now() where id = $1", [grant.client_id]);
  return { access_token: access, token_type: "Bearer", expires_in: HOUR, refresh_token: renewal, scope: (grant.rights ?? OLD_APPS).join(" ") };
}
const close = (db: Queryable, id: string) => db.query("delete from frondsight.oauth_grants where id = $1", [id]);

export async function tokensForCode(given: { code: string; app: string; redirect?: string; verifier: string }): Promise<Tokens> {
  const tokens = await tx(async db => {
    const { rows: [grant] } = await db.query("select *, code_expires_at < now() as late from frondsight.oauth_grants where code_hash = $1 for update", [sha256(given.code)]);
    if (!grant || grant.client_id !== given.app || (given.redirect && given.redirect !== grant.redirect_uri)) return;
    // Only the app that started this knows the verifier. Whoever caught the code on its way does not.
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(given.verifier) || !safeEqual(createHash("sha256").update(given.verifier).digest("base64url"), grant.code_challenge)) return;
    // A code works once. When it comes a second time something is wrong, so what it opened is closed.
    if (grant.turn > 0) { await close(db, grant.id); return; }
    if (grant.late) return;
    // Connecting the same app again takes the place of the earlier connection. Two for different sites can stand side by side, but none that also opens a site that was chosen now.
    await db.query("delete from frondsight.oauth_grants where client_id = $1 and member_id = $2 and workspace_id = $3 and id <> $4 and ($5::text[] is null or (site_id is null and sites is null) or coalesce(sites, array[site_id]) && $5)", [grant.client_id, grant.member_id, grant.workspace_id, grant.id, grant.site_id ? [grant.site_id] : grant.sites]);
    return handOut(db, grant, 1);
  });
  if (!tokens) throw new Refusal("invalid_grant", "The code is wrong, has been used, or is older than five minutes. Connect again.");
  return tokens;
}

export async function renewTokens(given: { token: string; app: string }): Promise<Tokens> {
  const hash = sha256(given.token);
  const tokens = await tx(async db => {
    const { rows: [grant] } = await db.query("select *, refresh_expires_at < now() as late, turned_at > now() - interval '1 minute' as fresh from frondsight.oauth_grants where refresh_hash = $1 or old_refresh_hash = $1 for update", [hash]);
    if (!grant || grant.client_id !== given.app || grant.late) return;
    if (grant.refresh_hash === hash) return handOut(db, grant, grant.turn + 1);
    // The token of the turn before. An app that never got the answer may ask again, until the new pair has been seen.
    if (grant.fresh || !grant.used) return handOut(db, grant, grant.turn);
    // After that, two parties hold a copy and nobody can tell which one stole it. The app has to sign in again.
    await close(db, grant.id);
  });
  if (!tokens) throw new Refusal("invalid_grant", "This connection has ended. Connect again.");
  return tokens;
}

export const isKnownApp = async (id: string | undefined) => !!id && id.length <= 500 && !!(await one("select 1 from frondsight.oauth_clients where id = $1", [id]));
/** The app says goodbye. Whether there was anything to end is nobody's business. */
export const endByToken = (token: string, app: string) => sql("delete from frondsight.oauth_grants where client_id = $2 and (access_hash = $1 or refresh_hash = $1 or old_refresh_hash = $1)", [sha256(token), app]);

/* Reading */

export interface Reader {
  /** What the limits count by. */ turn: { id: string; workspaceId: string }; sites: Site[]; /** Let in to several sites, so each question has to say which one it is about. */ every: boolean;
  /** Those are not all that there are. */ part?: boolean; /** They were chosen one by one. */ chosen?: boolean; /** Why the reports cannot be read right now, as the answer to every question. */ locked?: string;
  /** What it may do. */ rights: readonly Right[]; /** Who it is, for what it changes. */ by: By; /** The key or the grant itself, for what is about the workspace. */ opened?: Opened;
}

/**
 * Who may read the reports as an assistant: a key, or an app that somebody let in, as far as `openKey` lets them at this
 * moment.
 */
export async function readerFor(headers: Headers): Promise<Reader | undefined> {
  const opened = await openKey(headers);
  if (!opened?.rights.includes("read")) return undefined;
  const { kind, id, name, workspaceId, reach, chosen, rights } = opened, every = !(chosen && reach?.length === 1);
  let sites: Site[];
  try { sites = every ? await opensSites(opened) : [await siteOf(opened)]; } catch (error) { if (error instanceof Refused) return undefined; throw error; }
  const now = await standing(workspaceId);
  if (now.state === "closed") return undefined;
  return { turn: { id, workspaceId }, sites, every, ...(every && reach ? { part: true, ...(chosen ? { chosen } : {}) } : {}), ...(now.reports ? {} : { locked: lockedText(now) }), rights, by: { kind, id, name, person: opened.person, all: reach === null }, opened };
}

/* Looking after */

export interface App { id: string; name: string; redirect_uri: string; workspace_id: string; /** Null for every site. */ sites: string[] | null; rights: Right[]; member_id: string; email: string; role: Role; created_at: Date; last_used_at: Date | null }
/** The connected apps of a workspace, or of one person in all of theirs. With `site` only those that can read that one now. */
export const listApps = async (of: { workspace: string } | { site: string } | { member: string }): Promise<App[]> => (await sql<App & { rights: string[] | null }>(`select g.id, c.name, g.redirect_uri, g.workspace_id, coalesce(g.sites, array[g.site_id]::text[] ) as sites, g.site_id is null and g.sites is null as "all", g.rights, g.member_id, m.email, p.role, g.created_at, g.last_used_at
  from frondsight.oauth_grants g join frondsight.oauth_clients c on c.id = g.client_id join frondsight.workspaces w on w.id = g.workspace_id and w.closed_at is null
  join frondsight.workspace_members p on p.workspace_id = g.workspace_id and p.member_id = g.member_id join frondsight.members m on m.id = g.member_id
  ${"site" in of ? `join frondsight.sites s on s.id = $1 and s.workspace_id = g.workspace_id and (g.site_id = s.id or s.id = any(g.sites) or (g.site_id is null and g.sites is null)) and ${REACHES}` : ""}
  where g.turn > 0 and g.refresh_expires_at > now()${"workspace" in of ? " and g.workspace_id = $1" : "member" in of ? " and g.member_id = $1" : ""} order by g.created_at desc, g.id`, [Object.values(of)[0]]) as (App & { all: boolean })[])
  .map(({ all, ...app }) => ({ ...app, sites: all ? null : app.sites, rights: (app.rights ?? OLD_APPS).filter(isRight) }));

/** Forgets codes that nobody used, connections that ran out, and apps that nobody let in. */
export async function dropOldApps() {
  await sql("delete from frondsight.oauth_grants where (turn = 0 and code_expires_at < now() - interval '1 hour') or refresh_expires_at < now()");
  // Anybody can register an app, so the ones that were never let in are kept to a number.
  await sql(`delete from frondsight.oauth_clients c where not exists (select 1 from frondsight.oauth_grants where client_id = c.id) and (coalesce(used_at, created_at) < now() - interval '90 days'
    or (created_at < now() - interval '1 hour' and id in (select id from frondsight.oauth_clients where used_at is null order by created_at desc offset 2000)))`);
}
