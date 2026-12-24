import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text as readAll } from "node:stream/consumers";

/**
 * A made-up Google where people sign in, as its documentation describes it: the page that asks who they are, the token for a
 * code, and the keys that it signs with. It is as strict as the real one about what it is asked. `fake-google.ts` is the one
 * for Search Console.
 */
export interface Person { /** The number that Google has for them. */ sub: string; email: string; email_verified?: boolean; /** The company that the account belongs to. */ hd?: string }
interface Asked { person: Person; client: string; back: string; challenge: string; nonce: string }
type Json = Record<string, unknown>;
const HOSTS = ["accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com"], text64 = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const safe = (text: string) => text.replace(/[&<>"']/g, letter => `&#${letter.charCodeAt(0)};`);
/** A number for whoever has this address, always the same one. */
export const numberOf = (email: string) => String(BigInt(`0x${createHash("sha256").update(email).digest("hex").slice(0, 16)}`)).padStart(21, "1");

export class GoogleDoor {
  /** Who may send people here, each with a secret and the one address that they go back to. */
  readonly clients = new Map<string, { secret: string; back: string }>();
  readonly codes = new Map<string, Asked>();
  /** The keys that it shows. It signs with the last one. */
  keys: { kid: string; key: KeyObject; open: KeyObject }[] = [];
  /** How often it was asked for its keys, and for a token. */
  readonly asked = { keys: 0, tokens: 0 };
  /** Changes what the next token says, or how it is signed. */
  forge?: (token: { head: Json; claims: Json; key: KeyObject }) => string | void;
  /** What it answers in place of a token. */
  problem?: [status: number, body: unknown];
  /** It takes so long to answer, in milliseconds. */
  wait = 0;
  port = 0;
  #server = createServer((request, response) => { this.answer(request, response, new URL(request.url!, "http://google")).catch(error => { response.writeHead(500).end(String(error)); }); });

  constructor() { this.turn(); }
  static async open(): Promise<GoogleDoor> {
    const door = new GoogleDoor();
    await new Promise<void>(resolve => door.#server.listen(0, "127.0.0.1", resolve));
    door.port = (door.#server.address() as AddressInfo).port;
    return door;
  }
  close() { this.#server.closeAllConnections(); return new Promise<void>(resolve => this.#server.close(() => resolve())); }
  /** For `__frondsightOutside`. */
  readonly instead = (url: URL): string | undefined => (HOSTS.includes(url.hostname) ? `http://127.0.0.1:${this.port}` : undefined);

  /** Another key from now on. Google does that every few weeks, and shows the old one for a while. */
  turn(keep = 1) { const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 }); this.keys = [...this.keys.slice(-keep), { kid: randomBytes(20).toString("hex"), key: privateKey, open: publicKey }]; }

  /** What somebody does in their browser: they choose who they are. Gives back where Google sends them, or the reason why it stays on a page of its own. */
  choose(address: string | URL, person: Person | "stop"): URL {
    const given = Object.fromEntries(new URL(address).searchParams), client = this.clients.get(given.client_id);
    if (!client) throw new Error("invalid_client");
    if (given.redirect_uri !== client.back) throw new Error("redirect_uri_mismatch");
    if (given.response_type !== "code" || given.scope !== "openid email" || given.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(given.code_challenge ?? "") || !(given.state?.length >= 30) || !(given.nonce?.length >= 30)) throw new Error("invalid_request");
    const back = new URL(client.back);
    if (person === "stop") { back.search = String(new URLSearchParams({ error: "access_denied", state: given.state })); return back; }
    const code = `4/0${randomBytes(30).toString("base64url")}`;
    this.codes.set(code, { person, client: given.client_id, back: client.back, challenge: given.code_challenge, nonce: given.nonce });
    back.search = String(new URLSearchParams({ state: given.state, code, scope: "email openid https://www.googleapis.com/auth/userinfo.email", authuser: "0", prompt: "none" }));
    return back;
  }

  #token(given: Record<string, string>): [number, unknown] {
    const client = this.clients.get(given.client_id), known = this.codes.get(given.code);
    if (!client || client.secret !== given.client_secret) return [401, { error: "invalid_client", error_description: "The OAuth client was not found." }];
    this.codes.delete(given.code);
    if (given.grant_type !== "authorization_code") return [400, { error: "unsupported_grant_type" }];
    if (!known || known.client !== given.client_id || createHash("sha256").update(given.code_verifier ?? "").digest("base64url") !== known.challenge) return [400, { error: "invalid_grant", error_description: "Bad Request" }];
    if (given.redirect_uri !== known.back) return [400, { error: "redirect_uri_mismatch", error_description: "Bad Request" }];
    return [200, { access_token: `ya29.${randomBytes(20).toString("hex")}`, expires_in: 3599, scope: "openid https://www.googleapis.com/auth/userinfo.email", token_type: "Bearer", id_token: this.say(known) }];
  }
  /** The token about a person, signed. */
  say({ person, client, nonce }: Pick<Asked, "person" | "client" | "nonce">): string {
    const now = Math.floor(Date.now() / 1_000), { kid, key } = this.keys.at(-1)!, { sub, email, hd, email_verified = true } = person;
    const token = { head: { alg: "RS256", kid, typ: "JWT" } as Json, claims: { iss: "https://accounts.google.com", azp: client, aud: client, sub, ...(hd ? { hd } : {}), email, email_verified, at_hash: "abc", nonce, iat: now, exp: now + 3_600 } as Json, key };
    const forge = this.forge; this.forge = undefined;
    const other = forge?.(token);
    if (other !== undefined) return other as string;
    const body = `${text64(token.head)}.${text64(token.claims)}`;
    return `${body}.${sign("RSA-SHA256", Buffer.from(body), token.key).toString("base64url")}`;
  }

  /** Answers a request. The path stands in `url`, because a page of another server can hand its requests on. */
  async answer(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const say = (status: number, body: unknown, headers: Record<string, string> = {}) => void response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers }).end(JSON.stringify(body));
    if (this.wait) await new Promise(resolve => setTimeout(resolve, this.wait));
    if (url.pathname.endsWith("/token") && request.method === "POST") { this.asked.tokens++; const given = Object.fromEntries(new URLSearchParams(await readAll(request))); return say(...(this.problem ?? this.#token(given))); }
    if (url.pathname.endsWith("/oauth2/v3/certs")) { this.asked.keys++; return say(200, { keys: this.keys.map(({ kid, open }) => ({ ...open.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" })) }, { "cache-control": "public, max-age=22387, must-revalidate, no-transform" }); }
    if (url.pathname.endsWith("/o/oauth2/v2/auth")) return this.#page(response, url);
    return say(404, { error: "not_found" });
  }
  /** The page that asks who they are, for trying it out in a browser. */
  #page(response: ServerResponse, url: URL) {
    const who = url.searchParams.get("choose"), email = url.searchParams.get("address")?.trim().toLowerCase() ?? "";
    try {
      if (who) {
        const person = who === "stop" ? who : { sub: url.searchParams.get("sub")?.trim() || numberOf(email), email, email_verified: who !== "unverified", ...(who === "company" ? { hd: email.split("@")[1] } : {}) };
        return void response.writeHead(302, { location: this.choose(url, person).href }).end();
      }
      const hidden = [...url.searchParams].map(([name, value]) => `<input type="hidden" name="${safe(name)}" value="${safe(value)}">`).join("");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>A made-up Google</title><style>body{font:16px/1.5 system-ui;max-width:420px;margin:40px auto;padding:0 16px}label,button{display:block;margin:12px 0}</style><h1>A made-up Google</h1>
        <form>${hidden}<label>Address <input name="address" type="email" value="sam@gmail.com"></label><label>Its number at Google <input name="sub" placeholder="one that fits the address"></label>
        <button name="choose" value="gmail">This is my account</button><button name="choose" value="company">It belongs to my company</button><button name="choose" value="unverified">Google has not checked the address</button><button name="choose" value="stop" formnovalidate>Cancel</button></form></html>`);
    } catch (error) { response.writeHead(400, { "content-type": "text/plain" }).end(`Error 400: ${(error as Error).message}`); }
  }
}
