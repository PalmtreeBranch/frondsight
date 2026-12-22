import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { checkRedirect, dropOldApps, endByToken, isHere, isRegistered, letIn, listApps, readAsk, readerFor, receiver, registerApp, renewTokens, tokensForCode, type Ask, type Tokens } from "../lib/auth/oauth.ts";
import { createKey } from "../lib/auth/keys.ts";
import { setPassword } from "../lib/auth/password.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { VERSION } from "../lib/version.ts";
import manifest from "../package.json" with { type: "json" };

const HOME = "https://stats.example.com", BACK = "https://claude.ai/api/mcp/auth_callback";
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const proof = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
const person = async (email = "jo@example.com", role = "admin") => (await sql("insert into frondsight.members (email, password_hash, role) values ($1, 'x', $2) returning id", [email, role]))[0].id as string;
const app = async (redirect_uris: unknown = [BACK], client_name: unknown = "Claude") => (await registerApp({ redirect_uris, client_name })).client_id;
const query = (client_id: string, challenge: string, more: Record<string, unknown> = {}) => ({ client_id, redirect_uri: BACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s 1&2", resource: `${HOME}/api/mcp`, ...more });
/** From registering to the first tokens, the way an app goes through it. */
async function connect(member: string, siteId: string | null, client?: string) {
  const id = client ?? (await app()), { verifier, challenge } = proof(), asked = await readAsk(query(id, challenge), HOME), url = new URL(await letIn(asked.ask!, HOME, member, siteId)), code = url.searchParams.get("code")!;
  return { id, verifier, code, url, tokens: await tokensForCode({ app: id, code, redirect: BACK, verifier }) };
}
const why = async (work: Promise<unknown>) => { try { await work; } catch (error) { return (error as { kind?: string }).kind; } return "went through"; };

beforeEach(reset);
afterAll(stop);

describe("where an app may be answered", () => {
  it("takes https, this computer, editors and turned-around domains", () => {
    for (const address of [BACK, "http://localhost:3118/callback", "http://127.0.0.1/cb", "http://[::1]:80/cb", "cursor://anysphere.cursor-mcp/oauth/callback", "com.example.app:/callback"]) expect(checkRedirect(address)).toBe(address);
  });
  it("refuses what could run code, travel open or hide where it leads", () => {
    for (const address of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "vbscript:x", "blob:https://a.example/1", "http://evil.example/cb", "http://localhost.evil.example/", "https:evil.example/cb", "https:///evil.example", "https://claude.ai@evil.example/", "https://a.example/#x", "https://a.example/\ncb", "https://a.example\\cb", "https://exämple.com/", "ms-msdt:/id", "mailto:a@example.com", "", "x", 7, null, `https://a.example/${"x".repeat(500)}`]) expect(() => checkRedirect(address), String(address)).toThrow();
  });
  it("wants the registered address to the letter, except for the port on this computer", () => {
    expect(isRegistered([BACK], BACK)).toBe(true);
    for (const other of [`${BACK}/`, `${BACK}?x=1`, "https://claude.ai/other", "https://claude.ai.evil.example/api/mcp/auth_callback", "http://claude.ai/api/mcp/auth_callback", "https://claude.ai:8443/api/mcp/auth_callback"]) expect(isRegistered([BACK], other), other).toBe(false);
    const local = ["http://localhost:1/callback"];
    expect(isRegistered(local, "http://localhost:50123/callback")).toBe(true);
    for (const other of ["http://127.0.0.1:50123/callback", "http://localhost:50123/other", "https://localhost:50123/callback", "http://localhost:1@evil.example/callback", "http://localhost:50123/callback?next=x"]) expect(isRegistered(local, other), other).toBe(false);
  });
  it("names the receiver by its address", () => {
    expect(receiver(BACK)).toEqual({ host: "claude.ai", local: false });
    expect(receiver("http://localhost:3118/callback")).toEqual({ host: "localhost", local: true });
    expect(receiver("cursor://x/cb")).toEqual({ host: "cursor", local: true });
    // Letters that only look like others are shown the way the network writes them.
    expect(receiver("https://\u0441laude.ai/cb").host).toMatch(/^xn--.*\.ai$/);
  });
  it("knows its own address in the ways that apps write it", () => {
    for (const mine of [undefined, HOME, `${HOME}/`, `${HOME}/api/mcp`, `${HOME}/api/mcp/`, "HTTPS://Stats.Example.com/api/mcp"]) expect(isHere(mine, HOME), String(mine)).toBe(true);
    for (const other of ["https://else.example/api/mcp", "http://stats.example.com/api/mcp", `${HOME}/api/other`, `${HOME}:8443/api/mcp`, "x"]) expect(isHere(other, HOME), other).toBe(false);
  });
});

describe("registering", () => {
  it("answers with an app that has no secret, and tidies its name", async () => {
    const made = await registerApp({ redirect_uris: [BACK, BACK], client_name: "  Cl\u202Eau\u0000de\n\tx  ", token_endpoint_auth_method: "client_secret_basic", grant_types: ["implicit"] });
    expect(made).toMatchObject({ client_name: "Cl au de x", redirect_uris: [BACK], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] });
    expect(made).not.toHaveProperty("client_secret"); expect(made.client_id).toMatch(/^fs_client_/); expect(made.client_id_issued_at).toBeGreaterThan(1_700_000_000);
    expect(await registerApp({ redirect_uris: [BACK], client_name: { a: 1 } })).not.toHaveProperty("client_name");
    expect([...(await registerApp({ redirect_uris: [BACK], client_name: "é".repeat(5_000) })).client_name!]).toHaveLength(80);
  });
  it("refuses bodies without a good address", async () => {
    for (const body of [undefined, null, 7, {}, { redirect_uris: [] }, { redirect_uris: BACK }, { redirect_uris: Array(11).fill(BACK) }, { redirect_uris: [BACK, "javascript:alert(1)"] }]) expect(await why(registerApp(body))).toBe("invalid_redirect_uri");
    expect((await sql("select count(*) as n from frondsight.oauth_clients"))[0].n).toBe(0);
  });
});

describe("asking somebody", () => {
  it("reads a good request, with a way back for a no", async () => {
    const id = await app(), { challenge } = proof(), asked = await readAsk(query(id, challenge), HOME);
    expect(asked.ask).toEqual({ app: id, name: "Claude", redirect: BACK, state: "s 1&2", challenge });
    const back = new URL(asked.back!); expect(back.origin + back.pathname).toBe(BACK); expect(Object.fromEntries(back.searchParams)).toMatchObject({ error: "access_denied", state: "s 1&2", iss: HOME });
  });
  it("sends nobody to an address that is not registered", async () => {
    const id = await app(), { challenge } = proof();
    for (const wrong of [{ client_id: "fs_client_x" }, { client_id: undefined }, { client_id: [id, id] }, { redirect_uri: "https://evil.example/" }, { redirect_uri: "javascript:alert(1)" }]) {
      const asked = await readAsk(query(id, challenge, wrong), HOME); expect(asked.ask).toBeUndefined(); expect(asked.back).toBeUndefined(); expect((asked as { problem: string }).problem).toBeTruthy();
    }
    expect((await readAsk(query(id, challenge, { state: "x".repeat(2_001) }), HOME)).ask).toBeUndefined();
  });
  it("tells the app what is wrong with the rest", async () => {
    const id = await app(), { challenge } = proof();
    for (const [wrong, kind] of [[{ response_type: "token" }, "unsupported_response_type"], [{ response_type: undefined }, "unsupported_response_type"], [{ code_challenge: undefined }, "invalid_request"], [{ code_challenge: "short" }, "invalid_request"], [{ code_challenge_method: "plain" }, "invalid_request"], [{ code_challenge_method: undefined }, "invalid_request"], [{ resource: "https://else.example/api/mcp" }, "invalid_target"]] as const) {
      const asked = await readAsk(query(id, challenge, wrong), HOME); expect(asked.ask).toBeUndefined(); expect(new URL(asked.back!).searchParams.get("error")).toBe(kind);
    }
  });
  it("keeps the query that an address already has", async () => {
    const own = "https://app.example/cb?tenant=a%20b&x", id = await app([own]), { challenge } = proof(), asked = await readAsk(query(id, challenge, { redirect_uri: undefined }), HOME);
    expect(await letIn(asked.ask!, HOME, await person(), null)).toMatch(/^https:\/\/app\.example\/cb\?tenant=a%20b&x&code=fs_code_/);
  });
});

describe("tokens", () => {
  it("opens one site, or every site, and nothing after an hour", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(), one = await connect(me, "s1");
    expect(one.url.searchParams.get("state")).toBe("s 1&2"); expect(one.url.searchParams.get("iss")).toBe(HOME); expect(one.tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "reports" });
    expect(await readerFor(bearer(one.tokens.access_token))).toMatchObject({ key: "s1", every: false, sites: [{ id: "s1" }] });
    const every = await connect(me, null), reader = await readerFor(bearer(every.tokens.access_token)); expect(reader).toMatchObject({ key: me, every: true }); expect(reader!.sites.map(site => site.id).sort()).toEqual(["s1", "s2"]);
    await sql("update frondsight.oauth_grants set access_expires_at = now()"); expect(await readerFor(bearer(every.tokens.access_token))).toBeUndefined();
  });
  it("stores no code and no token", async () => {
    await makeSite(); const { code, tokens } = await connect(await person(), null), kept = JSON.stringify(await sql("select * from frondsight.oauth_grants"));
    for (const secret of [code, tokens.access_token, tokens.refresh_token]) expect(kept).not.toContain(secret);
  });
  it("wants the same app, address and verifier, and a code that is fresh", async () => {
    await makeSite(); const me = await person(), id = await app(), other = await app(), { verifier, challenge } = proof(), ask: Ask = { app: id, name: "", redirect: BACK, challenge };
    const code = new URL(await letIn(ask, HOME, me, null)).searchParams.get("code")!, given = { app: id, code, redirect: BACK, verifier };
    for (const wrong of [{ app: other }, { redirect: "https://claude.ai/other" }, { verifier: proof().verifier }, { verifier: "" }, { verifier: challenge }, { code: "fs_code_x" }, { code: "" }]) expect(await why(tokensForCode({ ...given, ...wrong }))).toBe("invalid_grant");
    await sql("update frondsight.oauth_grants set code_expires_at = now() - interval '1 second'"); expect(await why(tokensForCode(given))).toBe("invalid_grant");
    await sql("update frondsight.oauth_grants set code_expires_at = now() + interval '1 minute'"); expect(await why(tokensForCode(given))).toBe("went through");
  });
  it("closes everything when a code comes a second time, but not for somebody without the verifier", async () => {
    await makeSite(); const { id, code, verifier, tokens } = await connect(await person(), null), again = { app: id, code, redirect: BACK, verifier };
    expect(await why(tokensForCode({ ...again, verifier: proof().verifier }))).toBe("invalid_grant"); expect(await readerFor(bearer(tokens.access_token))).toBeDefined();
    expect(await why(tokensForCode(again))).toBe("invalid_grant"); expect(await readerFor(bearer(tokens.access_token))).toBeUndefined(); expect(await why(renewTokens({ app: id, token: tokens.refresh_token }))).toBe("invalid_grant");
  });
  it("gives one pair when two ask with one code at the same moment", async () => {
    await makeSite(); const me = await person(), id = await app(), { verifier, challenge } = proof(), code = new URL(await letIn({ app: id, name: "", redirect: BACK, challenge }, HOME, me, null)).searchParams.get("code")!;
    const said = await Promise.all([1, 2, 3].map(() => why(tokensForCode({ app: id, code, redirect: BACK, verifier })))); expect(said.filter(text => text === "went through")).toHaveLength(1);
  });
  it("renews, and the old token goes with the turn", async () => {
    await makeSite(); const { id, tokens } = await connect(await person(), null), next = await renewTokens({ app: id, token: tokens.refresh_token });
    expect(next.access_token).not.toBe(tokens.access_token); expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(await readerFor(bearer(tokens.access_token))).toBeUndefined(); expect(await readerFor(bearer(next.access_token))).toBeDefined();
    expect(await why(renewTokens({ app: await app(), token: next.refresh_token }))).toBe("invalid_grant"); expect(await why(renewTokens({ app: id, token: next.access_token }))).toBe("invalid_grant");
    expect(await why(renewTokens({ app: id, token: next.refresh_token }))).toBe("went through");
  });
  it("gives the same answer again to an app that never got it", async () => {
    await makeSite(); const { id, tokens } = await connect(await person(), null), ask = () => renewTokens({ app: id, token: tokens.refresh_token }), first = await ask();
    expect(await ask()).toEqual(first);
    // Hours later the new pair has still not been seen, so it was lost and not stolen.
    await sql("update frondsight.oauth_grants set turned_at = now() - interval '5 hours', access_expires_at = now() - interval '4 hours'"); expect(await ask()).toEqual(first); expect(await readerFor(bearer(first.access_token))).toBeDefined();
  });
  it("answers two that renew at the same moment alike", async () => {
    await makeSite(); const { id, tokens } = await connect(await person(), null), pairs = await Promise.all([1, 2, 3, 4].map(() => renewTokens({ app: id, token: tokens.refresh_token })));
    expect(new Set(pairs.map(pair => pair.access_token)).size).toBe(1); expect((await sql("select turn from frondsight.oauth_grants"))[0].turn).toBe(2);
  });
  it("ends the connection when an old token turns up after the new one is in use", async () => {
    await makeSite(); const { id, tokens } = await connect(await person(), null), next = await renewTokens({ app: id, token: tokens.refresh_token }); await readerFor(bearer(next.access_token));
    await sql("update frondsight.oauth_grants set turned_at = now() - interval '2 minutes'"); expect(await why(renewTokens({ app: id, token: tokens.refresh_token }))).toBe("invalid_grant");
    expect(await readerFor(bearer(next.access_token))).toBeUndefined(); expect(await why(renewTokens({ app: id, token: next.refresh_token }))).toBe("invalid_grant");
  });
  it("ends after ninety days without use", async () => {
    await makeSite(); const { id, tokens } = await connect(await person(), null); await sql("update frondsight.oauth_grants set refresh_expires_at = now() - interval '1 second'"); expect(await why(renewTokens({ app: id, token: tokens.refresh_token }))).toBe("invalid_grant");
  });
});

describe("looking after connections", () => {
  it("replaces the earlier connection of the same person with the same app", async () => {
    await makeSite(); const me = await person(), you = await person("sam@example.com", "viewer"), first = await connect(me, null), theirs = await connect(you, null, first.id), second = await connect(me, "s1", first.id);
    expect(await readerFor(bearer(first.tokens.access_token))).toBeUndefined(); expect(await readerFor(bearer(theirs.tokens.access_token))).toBeDefined(); expect(await readerFor(bearer(second.tokens.access_token))).toBeDefined();
  });
  it("lists what can read a site now", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(); await connect(me, "s1"); await connect(me, "s2"); await connect(me, null);
    await letIn({ app: await app(), name: "", redirect: BACK, challenge: proof().challenge }, HOME, me, null);
    expect((await listApps("s1")).map(item => item.site_id).sort()).toEqual([null, "s1"].sort()); expect((await listApps("s1"))[0]).toMatchObject({ name: "Claude", email: "jo@example.com", redirect_uri: BACK });
  });
  it("ends with the site, the person, their password and a goodbye", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(), you = await person("sam@example.com"), open = async (tokens: Tokens) => !!(await readerFor(bearer(tokens.access_token)));
    const site = await connect(me, "s2"), own = await connect(me, null), theirs = await connect(you, null);
    await sql("delete from frondsight.sites where id = 's2'"); expect([await open(site.tokens), await open(own.tokens), await open(theirs.tokens)]).toEqual([false, true, true]);
    expect(await setPassword(me, "another long password")).toMatchObject({ id: me, session_epoch: 2 }); expect([await open(own.tokens), await open(theirs.tokens)]).toEqual([false, true]);
    await endByToken(theirs.tokens.refresh_token, own.id); expect(await open(theirs.tokens)).toBe(true); await endByToken(theirs.tokens.refresh_token, theirs.id); expect(await open(theirs.tokens)).toBe(false);
    const last = await connect(you, null); await sql("delete from frondsight.members where id = $1", [you]); expect(await open(last.tokens)).toBe(false);
  });
  it("forgets what ran out, and apps nobody let in", async () => {
    await makeSite(); const me = await person(), live = await connect(me, null), idle = await app(), old = await app(), ended = await connect(me, null);
    await sql("update frondsight.oauth_clients set created_at = now() - interval '91 days' where id = any($1)", [[old, live.id]]); await sql("update frondsight.oauth_clients set used_at = now() - interval '91 days' where id = $1", [ended.id]); await sql("update frondsight.oauth_grants set refresh_expires_at = now() - interval '1 day' where client_id = $1", [ended.id]);
    await letIn({ app: idle, name: "", redirect: BACK, challenge: proof().challenge }, HOME, me, null); await sql("update frondsight.oauth_grants set code_expires_at = now() - interval '2 hours' where turn = 0");
    await dropOldApps(); expect((await sql("select id from frondsight.oauth_clients")).map(row => row.id).sort()).toEqual([live.id, idle].sort()); expect((await sql("select client_id from frondsight.oauth_grants")).map(row => row.client_id)).toEqual([live.id]);
    await sql("insert into frondsight.oauth_clients (id, name, redirect_uris, created_at) select 'flood_' || n, '', '{}', now() - interval '2 hours' + n * interval '1 second' from generate_series(1, 2100) n");
    await dropOldApps(); expect((await sql("select count(*) as n from frondsight.oauth_clients where id like 'flood%'"))[0].n).toBeLessThanOrEqual(2000); expect(await sql("select 1 from frondsight.oauth_clients where id = $1", [live.id])).toHaveLength(1);
  });
});

describe("what a connected app is told", () => {
  const ask = async (headers: Headers, method: string, params?: object) => (await answerMcp((await readerFor(headers))!, { jsonrpc: "2.0", id: 1, method, params }, new Headers())).body as any;
  it("keeps a key to its own site, without a word about others", async () => {
    await makeSite("s1"); await makeSite("s2"); const key = bearer(await createKey("s1", "x", "read")), { tools } = (await ask(key, "tools/list")).result;
    expect(tools.some((tool: any) => tool.name === "list_sites" || tool.inputSchema.properties.site)).toBe(false); expect((await ask(key, "tools/call", { name: "list_sites" })).error.code).toBe(-32602);
    expect((await ask(key, "tools/call", { name: "get_overview", arguments: { site: "s2" } })).result.isError).toBe(true); expect((await ask(key, "tools/call", { name: "get_overview", arguments: {} })).result.isError).toBeUndefined();
    expect(await readerFor(bearer(await createKey("s1", "x", "write")))).toBeUndefined();
  });
  it("names the site in every question when there are several", async () => {
    await makeSite("s1"); await makeSite("s2"); const { tokens } = await connect(await person(), null), token = bearer(tokens.access_token), { tools } = (await ask(token, "tools/list")).result;
    const overview = tools.find((tool: any) => tool.name === "get_overview"); expect(overview.inputSchema.required).toContain("site"); expect(overview.inputSchema.properties.site.enum.sort()).toEqual(["s1", "s2"]);
    expect(JSON.parse((await ask(token, "tools/call", { name: "list_sites" })).result.content[0].text).map((site: any) => site.id).sort()).toEqual(["s1", "s2"]);
    for (const args of [{}, { site: "s3" }, { site: null }]) { const { result } = await ask(token, "tools/call", { name: "get_overview", arguments: args }); expect(result.isError).toBe(true); expect(result.content[0].text).toContain("s1 (Test)"); }
    expect((await ask(token, "tools/call", { name: "get_overview", arguments: { site: "s2" } })).result.isError).toBeUndefined();
  });
  it("needs no site while there is one, and says when there is none", async () => {
    const { tokens } = await connect(await person(), null), token = bearer(tokens.access_token); expect((await ask(token, "tools/call", { name: "get_overview", arguments: {} })).result.content[0].text).toBe("There is no site here yet.");
    await makeSite("s1"); expect((await ask(token, "tools/call", { name: "get_overview", arguments: {} })).result.isError).toBeUndefined(); expect((await ask(token, "tools/list")).result.tools.find((tool: any) => tool.name === "get_overview").inputSchema.required ?? []).not.toContain("site");
  });
});

describe("two generations of the protocol", () => {
  const NEW = "2026-07-28", meta = (version = NEW, more = {}) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, ...more } });
  let site: Awaited<ReturnType<typeof makeSite>>; beforeEach(async () => { site = await makeSite("s1"); });
  const send = (method: string, params: object | undefined, headers: Record<string, string>) => answerMcp({ key: "s1", sites: [site], every: false }, { jsonrpc: "2.0", id: 1, method, params }, new Headers(headers));
  const fresh = (method: string, name?: string) => ({ "mcp-protocol-version": NEW, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) });
  it("still opens with initialize for older clients, in a version both know", async () => {
    const { status, body } = await send("initialize", { protocolVersion: "2025-06-18" }, {}) as any; expect(status).toBe(200); expect(body.result.protocolVersion).toBe("2025-06-18"); expect(body.result).not.toHaveProperty("resultType");
    expect(((await send("initialize", { protocolVersion: "1900-01-01" }, {})).body as any).result.protocolVersion).toBe("2025-11-25"); expect(((await send("ping", undefined, {})).body as any).result).toEqual({});
    expect(await send("nope", undefined, {})).toMatchObject({ status: 200, body: { error: { code: -32601 } } });
  });
  it("tells newer clients what it can do without a handshake", async () => {
    const { status, body } = await send("server/discover", meta(), fresh("server/discover")) as any; expect(status).toBe(200);
    expect(body.result).toMatchObject({ resultType: "complete", capabilities: { tools: {} }, cacheScope: "private" }); expect(body.result.supportedVersions).toContain(NEW); expect(body.result.ttlMs).toBeGreaterThan(0); expect(body.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("frondsight");
    expect(((await send("tools/list", meta(), fresh("tools/list"))).body as any).result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect(((await send("tools/call", { name: "get_overview", arguments: {}, ...meta() }, fresh("tools/call", "get_overview"))).body as any).result).toMatchObject({ resultType: "complete", content: [{ type: "text" }] });
  });
  it("compares the headers with the message", async () => {
    for (const headers of [{}, { "mcp-protocol-version": NEW }, { ...fresh("tools/list"), "mcp-protocol-version": "2025-11-25" }, { "mcp-protocol-version": NEW, "mcp-method": "ping" }]) expect(await send("tools/list", meta(), headers as never)).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    expect(await send("tools/list", undefined, fresh("tools/list"))).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    expect(await send("tools/call", { name: "get_overview", ...meta() }, fresh("tools/call", "get_revenue"))).toMatchObject({ status: 400, body: { error: { code: -32020 } } });
    const wrapped = `=?base64?${Buffer.from("get_overview").toString("base64")}?=`; expect((await send("tools/call", { name: "get_overview", ...meta() }, fresh("tools/call", wrapped))).status).toBe(200);
  });
  it("names the versions it knows when asked in another, and turns away what the new one dropped", async () => {
    expect(await send("tools/list", meta("2031-01-01"), { "mcp-protocol-version": "2031-01-01" })).toMatchObject({ status: 400, body: { error: { code: -32022, data: { requested: "2031-01-01", supported: expect.arrayContaining([NEW, "2025-11-25"]) } } } });
    for (const method of ["initialize", "ping", "nope"]) expect(await send(method, meta(), fresh(method))).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
    expect(await send("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": NEW } }, fresh("tools/list"))).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    expect((await send("tools/list", meta("2025-11-25"), { "mcp-protocol-version": "2025-11-25" })).status).toBe(200);
  });
  it("answers nonsense without falling over", async () => {
    const reader = { key: "s1", sites: [site], every: false };
    for (const message of [null, 7, "x", {}, [], { jsonrpc: "2.0" }, { jsonrpc: "2.0", id: 1, method: 7 }]) expect((await answerMcp(reader, message as never, new Headers())).body).toMatchObject({ error: { code: -32600 } });
    expect(await answerMcp(reader, { jsonrpc: "2.0", method: "notifications/initialized" }, new Headers())).toEqual({ status: 202 });
    expect(VERSION).toBe(manifest.version);
  });
});
