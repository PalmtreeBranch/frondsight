import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { addressOf, end, named, read, send, tokens } from "./ask.ts";
import { canKeep, connection, type Connection } from "./keep.ts";
import { Stop } from "./stop.ts";
import { clean } from "./text.ts";

const MINUTES = 10;
/** Without a shell in between, because the address holds what a server said, and a shell would read some of its signs as orders. */
function openBrowser(address: string): void {
  const [program, ...before] = process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : ["xdg-open"];
  try { spawn(program, [...before, address], { stdio: "ignore", detached: true, shell: false }).on("error", () => { /* The address stands on the screen. */ }).unref(); } catch { /* The same. */ }
}
/** Whether a browser that opens here is one that somebody sees. */
const hasBrowser = () => !process.env.FRONDSIGHT_NO_BROWSER && !process.env.SSH_CONNECTION && !process.env.SSH_TTY && (["darwin", "win32"].includes(process.platform) || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY);

const page = (answer: ServerResponse, status: number, text: string) => answer.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer", "cache-control": "no-store", connection: "close" })
  .end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>FrondSight</title><body style="font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0 24px"><p>${text}</p></body></html>`);
const equal = (a: string, b: string) => { const one = Buffer.from(a), other = Buffer.from(b); return one.length === other.length && timingSafeEqual(one, other); };

/** Signs in with the browser, the way any app is let in: the person ticks the sites and the rights there, and the code comes back to this computer. */
export async function withBrowser(typed: string, tell: (line: string) => void): Promise<Connection> {
  const address = addressOf(typed); canKeep();
  const about = read(await send(`${address}/.well-known/oauth-authorization-server`), address);
  if (!about.issuer || !about.authorization_endpoint) throw new Stop(3, `${address} answers, but not like FrondSight. Look whether the address is right.`);
  // Every address that the server names is looked at before one of them hears anything.
  const [issuer, authorize] = [about.issuer, about.authorization_endpoint, about.token_endpoint, about.registration_endpoint, about.revocation_endpoint].map(one => named(one, address));
  const state = randomBytes(24).toString("base64url"), verifier = randomBytes(48).toString("base64url");
  let done: (code: string) => void, fail: (error: Error) => void, waiting: ServerResponse | undefined;
  const code = new Promise<string>((yes, no) => { done = yes; fail = no; }); code.catch(() => { /* It is waited for below. */ });
  const server = createServer((request, answer) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1"), given = (name: string) => url.searchParams.get(name) ?? "";
    if (request.method !== "GET" || url.pathname !== "/callback") return void page(answer, 404, "There is nothing here.");
    // Any page can call this address. Only the one that was opened knows the state, and only from there an answer counts, also a no.
    if (!equal(given("state"), state) || (given("iss") && given("iss") !== about.issuer) || waiting) return void page(answer, 400, "This does not belong to the sign-in that is waiting. Go back to the terminal and look there.");
    if (!given("code")) { page(answer, 200, "Nothing was connected. You can close this page."); fail(new Stop(1, given("error") === "access_denied" ? "Cancel was pressed in the browser. Nothing was connected." : clean(given("error_description") || "The server gave no code."))); return; }
    waiting = answer; done(given("code"));
  });
  await new Promise<void>((yes, no) => server.once("error", error => no(new Stop(2, `Nothing can listen on this computer (${(error as NodeJS.ErrnoException).code}). Use a key instead: frondsight login ${address} --token`))).listen(0, "127.0.0.1", yes));
  const late = setTimeout(() => fail(new Stop(1, `Nobody answered in ${MINUTES} minutes. Run the same command again.`)), MINUTES * 60_000);
  try {
    const back = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const app = read(await send(`${address}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "FrondSight in the terminal", redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none" }) }), address);
    if (typeof app.client_id !== "string") throw new Stop(1, clean(app.error_description ?? app.error ?? "The server does not take new apps."), app);
    const ask = new URL(authorize);
    for (const [name, value] of Object.entries({ response_type: "code", client_id: app.client_id, redirect_uri: back, state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })) ask.searchParams.set(name, value);
    if (hasBrowser()) { tell(`Opening your browser. If nothing opens, go to ${ask.href}`); openBrowser(ask.href); }
    else tell(`Open this address in a browser on this computer: ${ask.href}\nIs there none? Stop with Ctrl+C, make a key in FrondSight under Settings, API and assistants, and run: frondsight login ${address} --token`);
    const got = await tokens(address, { grant_type: "authorization_code", client_id: app.client_id, code: await code, redirect_uri: back, code_verifier: verifier }).catch(error => { if (waiting) page(waiting, 200, "That did not work. The terminal says why."); throw error; });
    page(waiting!, 200, "You are signed in. Go back to the terminal.");
    return { address: new URL(issuer).origin, kind: "app", client: app.client_id, ...got };
  } finally { clearTimeout(late); server.close(); server.closeAllConnections?.(); }
}
export const isAppToken = (token: string) => token.startsWith("fs_app_");
/** A key that somebody made in Settings, as it came in by standard input. */
export function withKey(typed: string, given: string): Connection {
  const address = addressOf(typed), token = given.trim();
  if (!/^fs_[\w-]{10,200}$/.test(token)) throw new Stop(2, token ? "That is no key. One begins with fs_ and stands in one line." : "No key came through standard input.");
  if (isAppToken(token)) throw new Stop(2, "That is the token of an app, which ends after an hour. Make a key under Settings, API and assistants.");
  canKeep(); return { address, kind: "key", token };
}
/** Ends the connection at the server. A key goes on, because other programs may use it. */
export async function leave(old = connection()): Promise<void> { if (old?.kind === "app") await end(old); }
