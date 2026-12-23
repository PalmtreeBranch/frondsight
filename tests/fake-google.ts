import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A made-up Google: signing in, taking back, the list of properties, and the questions of Search Console, as its documentation
 * describes them. It is as strict as the real one about what it is asked, and it hides terms and days like the real one.
 */
export interface Hit { day: string; /** Null for a term that Google keeps to itself. */ term: string | null; page: string; country: string; device: "DESKTOP" | "MOBILE" | "TABLET"; clicks: number; shown: number; position: number }
export interface Property { siteUrl: string; permissionLevel: string }
interface Given { status?: number; body?: unknown; html?: string; wait?: number; headers?: Record<string, string>; cut?: boolean }
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly", OPERATORS = ["equals", "notEquals", "contains", "notContains", "includingRegex", "excludingRegex"], DIMENSIONS = ["date", "query", "page", "country", "device"];

/** As the real one words them. Numbers of projects are made up. */
export const ANSWERS = {
  wrongToken: { error: { code: 401, message: "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.", errors: [{ message: "Invalid Credentials", domain: "global", reason: "authError", location: "Authorization", locationType: "header" }], status: "UNAUTHENTICATED" } },
  denied: (siteUrl: string) => ({ error: { code: 403, message: `User does not have sufficient permission for site '${siteUrl}'. See also: https://support.google.com/webmasters/answer/2451999.`, errors: [{ message: "User does not have sufficient permission for site", domain: "global", reason: "forbidden" }] } }),
  quota: { error: { code: 403, message: "Search Analytics QPS quota exceeded. Learn about usage limits: https://developers.google.com/webmaster-tools/limits.", errors: [{ message: "Search Analytics QPS quota exceeded.", domain: "usageLimits", reason: "quotaExceeded" }] } },
  off: { error: { code: 403, message: "Google Search Console API has not been used in project 100000000000 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=100000000000 then retry.", errors: [{ message: "Google Search Console API has not been used", domain: "usageLimits", reason: "accessNotConfigured" }] } },
  noList: { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" } },
};

export async function fakeGoogle() {
  const clients = new Map<string, { secret: string; back: string }>(), accounts = new Map<string, Property[]>(), hits = new Map<string, Hit[]>(), codes = new Map<string, { account: string; client: string; back: string; challenge: string }>();
  const refresh = new Map<string, string>(), access = new Map<string, { account: string; until: number }>(), keys = new Map<string, { key: KeyObject; id: string }>(), asked: { path: string; body: any }[] = [], tokens: URLSearchParams[] = [], revoked: string[] = [], agents = new Set<string>();
  const google = {
    port: 0, clients, accounts, hits, codes, refresh, access, keys, asked, tokens, revoked, agents,
    /** The last day that has been counted. */ counted: "2026-12-20", /** Answers to give in place of the right ones, first come first. */ instead: [] as { path: RegExp; give: Given }[], /** How many are asking at the same time, and the most there ever were. */ now: 0, most: 0, days: null as number | null,
    /** What a person does in their browser: agree to what the address asks for. Gives back where Google sends them. */
    agree(address: string, account: string): URL {
      const url = new URL(address), given = Object.fromEntries(url.searchParams), client = clients.get(given.client_id);
      if (url.origin + url.pathname !== "https://accounts.google.com/o/oauth2/v2/auth") throw new Error("This is not where Google signs people in");
      if (!client) throw new Error("invalid_client");
      if (given.redirect_uri !== client.back) throw new Error("redirect_uri_mismatch");
      if (given.response_type !== "code" || given.scope !== SCOPE || given.access_type !== "offline" || !given.prompt.includes("consent") || given.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(given.code_challenge) || !(given.state?.length >= 43)) throw new Error("invalid_request");
      const code = `4/0${randomText()}`, back = new URL(given.redirect_uri);
      codes.set(code, { account, client: given.client_id, back: given.redirect_uri, challenge: given.code_challenge });
      back.search = String(new URLSearchParams({ state: given.state, code, scope: SCOPE }));
      return back;
    },
    /** Ends what somebody agreed to, as they can do it themselves in their account. */
    end(account: string) { for (const map of [refresh, access] as Map<string, unknown>[]) for (const [token, of] of map) if (of === account || (of as { account?: string }).account === account) map.delete(token); },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  let count = 0;
  const randomText = () => `${++count}${createHash("sha256").update(`${count}:${Math.random()}`).digest("base64url")}`;
  const open = (account: string) => { const token = `ya29.${randomText()}`; access.set(token, { account, until: Date.now() + 3_599_000 }); return token; };

  function token(form: URLSearchParams): [number, unknown] {
    const given = Object.fromEntries(form), wrong = (error: string, error_description?: string): [number, unknown] => [error === "invalid_client" ? 401 : 400, { error, ...(error_description ? { error_description } : {}) }];
    if (given.grant_type === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      const [head, claims, signature] = given.assertion.split("."), said = JSON.parse(Buffer.from(claims, "base64url").toString()), known = keys.get(said.iss), now = Date.now() / 1_000;
      if (!known) return wrong("invalid_grant", "Invalid grant: account not found");
      if (JSON.parse(Buffer.from(head, "base64url").toString()).kid !== known.id || !verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), known.key, Buffer.from(signature, "base64url"))) return wrong("invalid_grant", "Invalid JWT Signature.");
      if (said.aud !== "https://oauth2.googleapis.com/token" || said.scope !== SCOPE || !(said.iat <= now + 5) || said.exp - said.iat > 3_600 || said.exp < now) return wrong("invalid_grant", "Invalid JWT: Token must be a short-lived token (60 minutes) and in a reasonable timeframe. Check your iat and exp values in the JWT claim.");
      return [200, { access_token: open(said.iss), expires_in: 3_599, token_type: "Bearer" }];
    }
    const client = clients.get(given.client_id);
    if (!client || client.secret !== given.client_secret) return wrong("invalid_client", "The OAuth client was not found.");
    if (given.grant_type === "refresh_token") {
      const account = refresh.get(given.refresh_token);
      return account ? [200, { access_token: open(account), expires_in: 3_599, scope: SCOPE, token_type: "Bearer" }] : wrong("invalid_grant", "Token has been expired or revoked.");
    }
    const code = codes.get(given.code);
    codes.delete(given.code);
    if (given.grant_type !== "authorization_code" || !code || code.client !== given.client_id || code.back !== given.redirect_uri || createHash("sha256").update(given.code_verifier ?? "").digest("base64url") !== code.challenge) return wrong("invalid_grant", "Bad Request");
    const forLong = `1//0${randomText()}`;
    refresh.set(forLong, code.account);
    return [200, { access_token: open(code.account), expires_in: 3_599, refresh_token: forLong, scope: SCOPE, token_type: "Bearer", ...(google.days ? { refresh_token_expires_in: google.days * 86_400 } : {}) }];
  }

  function query(siteUrl: string, body: any): [number, unknown] {
    const bad = (message: string): [number, unknown] => [400, { error: { code: 400, message, errors: [{ message, domain: "global", reason: "invalidParameter" }] } }], day = /^\d{4}-\d\d-\d\d$/;
    if (!day.test(body.startDate) || !day.test(body.endDate) || body.startDate > body.endDate) return bad("Invalid date range");
    if (!Array.isArray(body.dimensions) || body.dimensions.some((name: string) => !DIMENSIONS.includes(name)) || new Set(body.dimensions).size !== body.dimensions.length) return bad("Invalid dimensions");
    if (!(body.rowLimit >= 1 && body.rowLimit <= 25_000) || !(body.startRow >= 0) || body.type !== "web" || body.dataState !== "final" || !["auto", "byPage", "byProperty", undefined].includes(body.aggregationType)) return bad("Invalid value");
    const tests: ((hit: Hit) => boolean)[] = [], named = new Set<string>();
    const of = (hit: Hit, name: string) => (name === "date" ? hit.day : name === "query" ? hit.term : name === "page" ? hit.page : name === "country" ? hit.country : hit.device);
    for (const group of body.dimensionFilterGroups ?? []) {
      if (group.groupType !== "and" || Object.keys(group).some(key => !["groupType", "filters", "filterLists"].includes(key))) return bad("Invalid group");
      for (const { dimension, operator = "equals", expression, ...more } of group.filters ?? []) {
        if (!DIMENSIONS.slice(1).includes(dimension) || !OPERATORS.includes(operator) || typeof expression !== "string" || expression.length > 4_096 || Object.keys(more).length) return bad("Invalid filter");
        // What RE2 does not know either.
        if (/Regex$/.test(operator) && /\(\?[=!<]|\\[1-9]/.test(expression)) return bad("Invalid regular expression");
        const same = dimension === "query" || dimension === "page" ? (a: string) => a : (a: string) => a.toLowerCase(), regex = /Regex$/.test(operator) ? new RegExp(expression.replace(/^\(\?i\)/, ""), expression.startsWith("(?i)") ? "iu" : "u") : null;
        named.add(dimension);
        tests.push(hit => { const value = of(hit, dimension); if (value === null) return false; const fits = regex ? regex.test(value) : operator.toLowerCase().includes("contain") ? same(value).includes(same(expression)) : same(value) === same(expression); return /^(not|excluding)/.test(operator) ? !fits : fits; });
      }
      for (const { dimension, expressions } of group.filterLists ?? []) {
        if (!["country", "device"].includes(dimension) || !Array.isArray(expressions) || !expressions.length || expressions.length > 1_000 || named.has(dimension)) return bad("Invalid filter list");
        tests.push(hit => expressions.some((one: string) => one.toLowerCase() === of(hit, dimension)!.toLowerCase()));
      }
    }
    const byPage = body.aggregationType === "byPage" || body.dimensions.includes("page") || named.has("page"), rows = new Map<string, { keys: string[]; clicks: number; shown: number; places: number; one: Map<string, number> }>();
    for (const hit of hits.get(siteUrl) ?? []) {
      if (hit.day < body.startDate || hit.day > body.endDate || hit.day > google.counted || !tests.every(test => test(hit))) continue;
      const keys = body.dimensions.map((name: string) => of(hit, name));
      if (keys.includes(null)) continue;
      const name = JSON.stringify(keys);
      if (!rows.has(name)) rows.set(name, { keys, clicks: 0, shown: 0, places: 0, one: new Map() });
      const row = rows.get(name)!;
      row.clicks += hit.clicks; row.places += hit.position * hit.shown;
      // Two pages in one list of answers are shown once for a property, and twice by page.
      const search = JSON.stringify([hit.day, hit.term, hit.country, hit.device]);
      row.one.set(search, byPage ? (row.one.get(search) ?? 0) + hit.shown : Math.max(row.one.get(search) ?? 0, hit.shown));
      row.shown += hit.shown;
    }
    const byDay = body.dimensions.length === 1 && body.dimensions[0] === "date";
    const list = [...rows.values()].map(row => { const impressions = [...row.one.values()].reduce((sum, one) => sum + one, 0); return { keys: row.keys, clicks: row.clicks, impressions, position: row.places / row.shown }; })
      .sort((a, b) => (byDay ? (a.keys[0] < b.keys[0] ? -1 : 1) : b.clicks - a.clicks || b.impressions - a.impressions || (a.keys.join() < b.keys.join() ? -1 : 1))).slice(body.startRow, body.startRow + body.rowLimit);
    return [200, list.length ? { rows: list } : {}];
  }

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [], url = new URL(request.url!, "http://google");
    google.now++; google.most = Math.max(google.most, google.now);
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString(), form = new URLSearchParams(text), say = (status: number, body: unknown, headers = {}) => { response.writeHead(status, { "content-type": "application/json; charset=UTF-8", ...headers }); response.end(JSON.stringify(body)); };
    try {
      agents.add(request.headers["user-agent"] ?? "");
      if (url.pathname === "/token") tokens.push(form);
      if (url.pathname.startsWith("/webmasters")) asked.push({ path: decodeURIComponent(url.pathname), body: text ? JSON.parse(text) : null });
      const at = google.instead.findIndex(({ path }) => path.test(url.pathname));
      if (at >= 0) {
        const [{ give }] = google.instead.splice(at, 1);
        if (give.wait) await new Promise(resolve => setTimeout(resolve, give.wait));
        if (give.cut) { response.writeHead(200, { "content-type": "application/json", "content-length": "1000" }); response.write('{"rows":[{"ke'); response.destroy(); return; }
        if (give.html) { response.writeHead(give.status ?? 200, { "content-type": "text/html" }); response.end(give.html); return; }
        if (give.status || give.body !== undefined) return say(give.status ?? 200, give.body ?? {}, give.headers);
      }
      if (request.method === "POST" && url.pathname === "/token") return say(...token(form));
      if (request.method === "POST" && url.pathname === "/revoke") {
        const account = refresh.get(form.get("token") ?? "");
        if (!account) return say(400, { error: "invalid_token" });
        revoked.push(account); google.end(account);
        return say(200, {});
      }
      const may = access.get(/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
      if (!may || may.until < Date.now()) return say(401, ANSWERS.wrongToken);
      if (request.method === "GET" && url.pathname === "/webmasters/v3/sites") return say(200, accounts.get(may.account)?.length ? { siteEntry: accounts.get(may.account) } : {});
      const one = /^\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(url.pathname), siteUrl = decodeURIComponent(one?.[1] ?? "");
      if (request.method !== "POST" || !one) return say(404, { error: { code: 404, message: "Not Found" } });
      if (!accounts.get(may.account)?.some(property => property.siteUrl === siteUrl && property.permissionLevel !== "siteUnverifiedUser")) return say(403, ANSWERS.denied(siteUrl));
      return say(...query(siteUrl, JSON.parse(text)));
    } catch (error) { say(500, { error: { code: 500, message: String(error) } }); } finally { google.now--; }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  google.port = (server.address() as AddressInfo).port;
  return google;
}
export type FakeGoogle = Awaited<ReturnType<typeof fakeGoogle>>;
export const publicKeyOf = (pem: string) => createPublicKey(pem);
