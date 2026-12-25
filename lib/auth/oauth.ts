import { createHash } from "node:crypto";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hmac, randomToken, safeEqual, sha256 } from "../core/secret.ts";
import { hosted } from "../core/env.ts";
import { siteById, sitesOf, type Site } from "../core/sites.ts";
import { lockedText, standing } from "../workspace/standing.ts";
import { siteForKey } from "./keys.ts";
import { siteFor, workspaceFor } from "./rights.ts";

/**
 * Sign-in for apps such as claude.ai: OAuth with PKCE, the way the MCP specification asks for it.
 *
 * Any app may register, and what it says about itself proves nothing. What counts is somebody who is signed in here, reads
 * where the answer will go, and says yes. The app then gets a token for an hour and one to renew it with. They open the
 * reports and nothing else, and only their hashes are stored.
 */

/** A no, in the words that the protocol has for it. */
export class Refusal extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) { super(message); this.kind = kind; }
}

const SCOPE = "reports", HOUR = 3600;
/** The address that an app connects to. A token is only good here. */
export const mcpAddress = (origin: string) => `${origin}/api/mcp`;
export const resourceMetadata = (origin: string) => ({ resource: mcpAddress(origin), authorization_servers: [origin], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "FrondSight" });
export const serverMetadata = (origin: string) => ({
  issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/api/oauth/token`, registration_endpoint: `${origin}/api/oauth/register`, revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"], scopes_supported: [SCOPE], authorization_response_iss_parameter_supported: true,
});
/** Goes with a 401, and tells the app where to sign in. */
export const challenge = (origin: string, wrong: boolean) => `Bearer ${wrong ? 'error="invalid_token", error_description="Sign in again, or use another key.", ' : ""}resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", scope="${SCOPE}"`;

/* Registering */

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
/** Editors that open an address of their own. Other apps can turn their domain around, as in com.example.app. */
const EDITORS = ["cursor:", "vscode:", "vscode-insiders:", "windsurf:", "zed:", "antigravity:", "claude:", "chatgpt:", "copilot:"];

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

/** No line breaks, and nothing invisible that could turn the text on the page around. */
const clean = (value: unknown) => (typeof value === "string" ? [...value.slice(0, 1_000).normalize("NFKC").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim()].slice(0, 80).join("") : "");

export async function registerApp(body: any) {
  const asked = body?.redirect_uris;
  if (!Array.isArray(asked) || !asked.length || asked.length > 10) throw new Refusal("invalid_redirect_uri", "Give from one to ten redirect_uris.");
  const addresses = [...new Set(asked.map(checkRedirect))], id = `fs_client_${randomToken(16)}`, name = clean(body.client_name);
  const row = await one<{ created_at: Date }>("insert into frondsight.oauth_clients (id, name, redirect_uris) values ($1, $2, $3) returning created_at", [id, name, addresses]);
  return { client_id: id, client_id_issued_at: Math.floor(row!.created_at.getTime() / 1000), ...(name ? { client_name: name } : {}), redirect_uris: addresses, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE };
}

/* Asking somebody */

export interface Ask { app: string; name: string; redirect: string; state?: string; challenge: string }
export type Asked = { ask: Ask; /** Where a no leads. */ back: string } | { ask?: undefined; problem: string; /** Only set when the app may be told about it. */ back?: string };

/** The answer goes along in the address. "iss" says who answers, so an app that talks to several servers cannot mix them up. */
const answerAt = (redirect: string, origin: string, state: string | undefined, values: Record<string, string>) => `${redirect}${redirect.includes("?") ? "&" : "?"}${new URLSearchParams({ ...values, ...(state === undefined ? {} : { state }), iss: origin })}`;

/** An app may say which address it wants a token for. Any other address than this one is a mix-up, or a trick. */
export function isHere(resource: string | undefined, origin: string): boolean {
  if (resource === undefined) return true;
  try { const url = new URL(resource); return url.origin === new URL(origin).origin && /^(\/api\/mcp)?\/?$/.test(url.pathname) && !url.search && !url.hash; } catch { return false; }
}

/** Reads what an app asks for. Nobody is sent anywhere on their own: a problem is shown here, with a button that leads back. */
export async function readAsk(query: Record<string, unknown>, origin: string): Promise<Asked> {
  const word = (key: string) => { const value = query[key]; return typeof value === "string" && value ? value : undefined; };
  const id = word("client_id"), app = id && id.length < 100 ? await one<{ id: string; name: string; redirect_uris: string[] }>("select id, name, redirect_uris from frondsight.oauth_clients where id = $1", [id]) : undefined;
  if (!app) return { problem: "FrondSight does not know this app, or has forgotten it. Remove the connection in the app, then add it again." };
  const redirect = word("redirect_uri") ?? (app.redirect_uris.length === 1 ? app.redirect_uris[0] : undefined);
  if (!redirect || !isRegistered(app.redirect_uris, redirect)) return { problem: "The app wants the answer at an address that it never registered, so it gets none. Remove the connection in the app, then add it again." };
  const state = word("state"), no = (kind: string, problem: string) => ({ problem, back: answerAt(redirect, origin, state, { error: kind, error_description: problem }) });
  if ((state?.length ?? 0) > 2_000) return { problem: "The app sent more than FrondSight takes. Try again from the app." };
  if (word("response_type") !== "code") return no("unsupported_response_type", "The app asks for a kind of sign-in that FrondSight does not have.");
  if (word("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(word("code_challenge") ?? "")) return no("invalid_request", "The app does not protect its sign-in with PKCE and S256, so FrondSight does not go on.");
  if (!isHere(word("resource"), origin)) return no("invalid_target", `The app asks for another address than ${mcpAddress(origin)}. Connect it to that one.`);
  return { ask: { app: app.id, name: app.name, redirect, state, challenge: word("code_challenge")! }, back: answerAt(redirect, origin, state, { error: "access_denied", error_description: "The person said no." }) };
}

/** What an app is let in to: one site, or every site of a workspace, also those that come later. */
export type Reach = { site: string } | { workspace: string };

/** Somebody said yes. The address that comes back takes a code to the app, good for five minutes and for one use. Throws text for the reader when what they chose is not theirs to open. */
export async function letIn(ask: Ask, origin: string, memberId: string, reach: Reach): Promise<string> {
  // This comes out of a browser, so it can be anything.
  const { site: siteId = null, workspace: workspaceId = "" } = Object(reach) as { site?: string; workspace?: string }, code = `fs_code_${randomToken(32)}`;
  const ws = siteId === null ? await workspaceFor(memberId, workspaceId) : undefined;
  const workspace = siteId === null ? (ws && ws.only_sites === null ? ws.workspace.id : undefined) : (await siteFor(memberId, siteId, true))?.site.workspace_id;
  if (!workspace) throw new Error(`This ${siteId === null ? "workspace" : "site"} no longer exists. Choose another one.`);
  const now = await standing(workspace);
  if (!now.reports) throw new Error(lockedText(now));
  await sql("insert into frondsight.oauth_grants (client_id, member_id, workspace_id, site_id, code_hash, code_expires_at, code_challenge, redirect_uri) values ($1, $2, $3, $4, $5, now() + interval '5 minutes', $6, $7)", [ask.app, memberId, workspace, siteId, sha256(code), ask.challenge, ask.redirect]);
  return answerAt(ask.redirect, origin, ask.state, { code });
}

/* Tokens */

export interface Tokens { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string }

/** The pair follows from the connection and the turn, so an answer that got lost on the way can be given again. */
const pairOf = (id: string, turn: number) => ({ access: `fs_app_${hmac(`${id}:${turn}`, "app access")}`, renewal: `fs_renew_${hmac(`${id}:${turn}`, "app renewal")}` });

async function handOut(db: Queryable, grant: { id: string; client_id: string }, turn: number): Promise<Tokens> {
  const { access, renewal } = pairOf(grant.id, turn);
  await db.query(`update frondsight.oauth_grants set access_hash = $2, access_expires_at = now() + interval '1 hour', refresh_hash = $3, refresh_expires_at = now() + interval '90 days', turn = $4,
    old_refresh_hash = case when turn < $4 then refresh_hash else old_refresh_hash end, turned_at = case when turn < $4 then now() else turned_at end, used = used and turn = $4 where id = $1`, [grant.id, sha256(access), sha256(renewal), turn]);
  await db.query("update frondsight.oauth_clients set used_at = now() where id = $1", [grant.client_id]);
  return { access_token: access, token_type: "Bearer", expires_in: HOUR, refresh_token: renewal, scope: SCOPE };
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
    // Connecting the same app again takes the place of the earlier connection. Two for one site each can stand side by side, but none that reaches further than what was chosen now.
    await db.query("delete from frondsight.oauth_grants where client_id = $1 and member_id = $2 and workspace_id = $3 and id <> $4 and (site_id is null or $5::text is null or site_id = $5)", [grant.client_id, grant.member_id, grant.workspace_id, grant.id, grant.site_id]);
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

export const isKnownApp = async (id: string | undefined) => !!id && id.length < 100 && !!(await one("select 1 from frondsight.oauth_clients where id = $1", [id]));
/** The app says goodbye. Whether there was anything to end is nobody's business. */
export const endByToken = (token: string, app: string) => sql("delete from frondsight.oauth_grants where client_id = $2 and (access_hash = $1 or refresh_hash = $1 or old_refresh_hash = $1)", [sha256(token), app]);

/* Reading */

export interface Reader {
  /** What the limit on questions counts by. */ key: string;
  sites: Site[];
  /** Let in to every site, so each question has to say which one it is about. */ every: boolean;
  /** Workspace id for workspace-scoped operations. */ workspaceId?: string;
  /** Granted scopes (always ["reports"] for read keys and default OAuth grants; "sites:write" only when explicitly granted to an admin). */ scopes?: string[];
  /** Why the reports cannot be read right now, as the answer to every question. */ locked?: string;
}

/** `key` counts for a self-hosted install. On a service all readers of a workspace share one limit, or a second key would double it. */
async function reader(workspaceId: string, key: string, sites: Site[], every: boolean, scopes: string[] = [SCOPE]): Promise<Reader | undefined> {
  const now = await standing(workspaceId);
  return now.state === "closed" ? undefined : { key: hosted() ? workspaceId : key, sites, every, workspaceId, scopes, ...(now.reports ? {} : { locked: lockedText(now) }) };
}

/** Who may read the reports: a read key opens its own site, a connected app what somebody chose for it. That whoever chose is still in the workspace is seen to by the database, which ends their connections with their place. */
export async function readerFor(headers: Headers): Promise<Reader | undefined> {
  const token = /^Bearer\s+(fs_app_\S+)$/i.exec(headers.get("authorization") || "")?.[1];
  const own = (site: Site | undefined) => site && reader(site.workspace_id, site.id, [site], false, [SCOPE]);
  if (!token) return own(await siteForKey(headers, "read"));
  const grant = await one<{ id: string; site_id: string | null; workspace_id: string; member_id: string; rights: string[] | null; role: string; only_sites: string[] | null; stale: boolean }>(
    `select g.id, g.site_id, g.workspace_id, g.member_id, g.rights, p.role, p.only_sites,
       (not g.used or g.last_used_at is null or g.last_used_at < now() - interval '1 minute') as stale
     from frondsight.oauth_grants g
     join frondsight.workspace_members p on p.workspace_id = g.workspace_id and p.member_id = g.member_id
     where g.access_hash = $1 and g.access_expires_at > now()`,
    [sha256(token)],
  );
  if (!grant) return undefined;
  if (grant.stale) await sql("update frondsight.oauth_grants set last_used_at = now(), used = true where id = $1", [grant.id]);
  if (grant.site_id) {
    if (grant.only_sites && !grant.only_sites.includes(grant.site_id)) return undefined;
    return own(await siteById(grant.site_id));
  }
  const all = await sitesOf(grant.workspace_id);
  const allowed = grant.only_sites ? all.filter(site => grant.only_sites!.includes(site.id)) : all;
  const extra = grant.role === "admin" && grant.only_sites === null && Array.isArray(grant.rights) ? grant.rights.filter(r => r === "sites:write") : [];
  const scopes = [SCOPE, ...extra];
  return reader(grant.workspace_id, grant.member_id, allowed, true, scopes);
}

/* Looking after */

export interface App { id: string; name: string; redirect_uri: string; site_id: string | null; member_id: string; email: string; created_at: Date; last_used_at: Date | null }
/** The apps that can read this site now. */
export const listApps = (siteId: string) => sql<App>(`select g.id, c.name, g.redirect_uri, g.site_id, g.member_id, m.email, g.created_at, g.last_used_at from frondsight.sites s
  join frondsight.oauth_grants g on g.workspace_id = s.workspace_id and (g.site_id = s.id or g.site_id is null) join frondsight.oauth_clients c on c.id = g.client_id
  join frondsight.members m on m.id = g.member_id where s.id = $1 and g.turn > 0 and g.refresh_expires_at > now() order by g.created_at desc, g.id`, [siteId]);

/** Forgets codes that nobody used, connections that ran out, and apps that nobody let in. */
export async function dropOldApps() {
  await sql("delete from frondsight.oauth_grants where (turn = 0 and code_expires_at < now() - interval '1 hour') or refresh_expires_at < now()");
  // Anybody can register an app, so the ones that were never let in are kept to a number.
  await sql(`delete from frondsight.oauth_clients c where not exists (select 1 from frondsight.oauth_grants where client_id = c.id) and (coalesce(used_at, created_at) < now() - interval '90 days'
    or (created_at < now() - interval '1 hour' and id in (select id from frondsight.oauth_clients where used_at is null order by created_at desc offset 2000)))`);
}
