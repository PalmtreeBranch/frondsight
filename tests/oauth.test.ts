import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { allowApp } from "../app/actions/apps.ts";
import { POST as tokenRoute } from "../app/api/oauth/token/route.ts";
import Authorize from "../app/oauth/authorize/page.tsx";
import { checkRedirect, dropOldApps, endByToken, isHere, isRegistered, letIn, listApps, readAsk, readerFor, receiver, registerApp, renewTokens, serverMetadata, tokensForCode, type Ask, type Choice, type Tokens } from "../lib/auth/oauth.ts";
import { createKey } from "../lib/auth/keys.ts";
import type { Right } from "../lib/auth/roles.ts";
import { setPassword } from "../lib/auth/password.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { closeWorkspace } from "../lib/workspace/close.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { VERSION } from "../lib/version.ts";
import manifest from "../package.json" with { type: "json" };

// Closing a workspace asks Stripe about its plan first, and that is not there.
vi.mock("../lib/billing/billing.ts", async original => ({ ...(await original<object>()), closeCheckout: async () => {}, cancelPlan: async () => {} }));

const HOME = "https://stats.example.com", BACK = "https://claude.ai/api/mcp/auth_callback";
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const proof = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
const person = async (email = "jo@example.com", role: "admin" | "viewer" = "admin") => (await makeMember(email, role)).id;
const app = async (redirect_uris: unknown = [BACK], client_name: unknown = "Claude") => (await registerApp({ redirect_uris, client_name })).client_id;
const query = (client_id: string, challenge: string, more: Record<string, unknown> = {}) => ({ client_id, redirect_uri: BACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s 1&2", resource: `${HOME}/api/mcp`, ...more });
const ALL: Right[] = ["read", "visits", "money"];
/** What somebody ticked: one site, or every site of a workspace. */
const to = async ({ site, workspace }: { site?: string; workspace?: string }): Promise<Choice> => ({ workspace: workspace ?? (await sql<{ id: string }>("select workspace_id as id from frondsight.sites where id = $1", [site]))[0]?.id ?? await homeWorkspace(), sites: site === undefined ? null : [site], rights: ALL });
const every = () => to({});
/** From registering to the first tokens, the way an app goes through it. Without a site it is let in to all of them. */
async function connect(member: string, siteId: string | null, client?: string) {
  const id = client ?? (await app()), { verifier, challenge } = proof(), asked = await readAsk(query(id, challenge), HOME), url = new URL(await letIn(asked.ask!, HOME, member, await to(siteId ? { site: siteId } : {}))), code = url.searchParams.get("code")!;
  return { id, verifier, code, url, tokens: await tokensForCode({ app: id, code, redirect: BACK, verifier }) };
}
const why = async (work: Promise<unknown>) => { try { await work; } catch (error) { return (error as { kind?: string }).kind; } return "went through"; };

/** The page that asks shows here what it would let somebody choose from. */
vi.mock("@/components/app/consent", () => ({ Consent: ({ app, host, email, places }: Record<string, unknown>) => `[${JSON.stringify({ app, host, email, places })}]` }));
const offered = async (who: Browser, asked: Record<string, string>) => { const shown = String(await who.show(Authorize, {}, asked)), found = /\[\{.*\}\]/s.exec(shown.replaceAll("&quot;", '"')); return found ? JSON.parse(found[0])[0] : shown; };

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

describe("an app that is known by an address of its own", () => {
  const ID = "https://app.example.com/client.json", good = { client_id: ID, client_name: "Example app", redirect_uris: [BACK, "http://127.0.0.1:3000/cb", "javascript:alert(1)"], token_endpoint_auth_method: "none" };
  let off = () => {}, server: Server, asked: string[], looked: string[], answer: (path: string) => { status?: number; headers?: Record<string, string>; body: unknown };
  beforeEach(async () => {
    off = hostedOn(); asked = []; looked = []; answer = () => ({ body: good }); (limits.register as any).buckets.clear();
    server = createServer((request, response) => { asked.push(request.url!); const { status = 200, headers = {}, body } = answer(request.url!); response.writeHead(status, headers).end(typeof body === "string" ? body : JSON.stringify(body)); }); await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    (globalThis as any).__frondsightOutside = { instead: (url: URL) => (url.host === "app.example.com" ? `http://127.0.0.1:${(server.address() as AddressInfo).port}` : undefined), find: async (host: string) => { looked.push(host); return host === "inside.example.com" ? ["10.0.0.5"] : []; } };
  });
  afterEach(async () => { off(); delete (globalThis as any).__frondsightOutside; await new Promise(done => server.close(done)); });
  const read = (id = ID, more: Record<string, unknown> = {}) => readAsk(query(id, proof().challenge, more), HOME, "jo");

  it("is let in without registering, under the name in its document and the host that vouches for it", async () => {
    expect(serverMetadata(HOME)).toMatchObject({ client_id_metadata_document_supported: true }); const workspace = await workspaceIn("active"), jo = (await makeMember("jo@example.com", "admin", workspace)).id; await makeSite("s1", { workspace_id: workspace });
    expect((await read()).ask).toMatchObject({ app: ID, name: "Example app (app.example.com)", redirect: BACK }); expect((await read(ID, { redirect_uri: "http://127.0.0.1:51234/cb" })).ask).toMatchObject({ redirect: "http://127.0.0.1:51234/cb" }); expect(asked).toEqual(["/client.json"]);
    // Only what stands in the document gets an answer, and nothing that could run code even then.
    for (const redirect_uri of ["https://evil.example/cb", "javascript:alert(1)", `${BACK}/`]) { const no = await read(ID, { redirect_uri }); expect(no.ask).toBeUndefined(); expect(no.back).toBeUndefined(); }
    const { verifier, challenge } = proof(), { ask } = await readAsk(query(ID, challenge), HOME, jo), code = new URL(await letIn(ask!, HOME, jo, { workspace, sites: null, rights: ["read"] } as never)).searchParams.get("code")!;
    const call = (fields: Record<string, string>) => tokenRoute(new Request(`${HOME}/api/oauth/token`, { method: "POST", body: new URLSearchParams(fields).toString() })), given = await call({ grant_type: "authorization_code", client_id: ID, code, redirect_uri: BACK, code_verifier: verifier }); expect(given.status).toBe(200);
    const { access_token, refresh_token } = await given.json() as Tokens; expect((await readerFor(bearer(access_token)))!.rights).toEqual(["read"]);
    // A connection goes on when the document is gone. Nothing new is opened with it then.
    await sql("update frondsight.oauth_clients set checked_at = now() - interval '2 hours'"); answer = () => ({ status: 404, body: "" }); expect((await call({ grant_type: "refresh_token", client_id: ID, refresh_token })).status).toBe(200); expect((await read()).ask).toBeUndefined();
    // What the document says now is what counts, also where that is less than before.
    answer = () => ({ body: { ...good, client_name: "New name", redirect_uris: ["https://app.example.com/cb"] } }); expect((await read()).ask).toBeUndefined(); expect((await read(ID, { redirect_uri: "https://app.example.com/cb" })).ask).toMatchObject({ name: "New name (app.example.com)" });
  });
  it("is not believed when the document is wrong, and nobody hears what was", async () => {
    const said = new Set<string>(), wrong: ReturnType<typeof answer>[] = [{ status: 404, body: good }, { status: 201, body: good }, { status: 302, headers: { location: "https://app.example.com/other.json" }, body: "" }, { body: "<html>" }, { body: "null" }, { body: [] }, { body: { ...good, client_id: `${ID}?` } }, { body: { ...good, client_id: undefined } }, { body: { ...good, client_name: " " } },
      { body: { ...good, redirect_uris: [] } }, { body: { ...good, redirect_uris: BACK } }, { body: { ...good, redirect_uris: ["http://evil.example/cb"] } }, { body: { ...good, client_secret: "x" } }, { body: { ...good, token_endpoint_auth_method: "client_secret_basic" } }, { body: { ...good, more: "x".repeat(11_000) } }];
    for (const one of wrong) { answer = () => one; (limits.register as any).buckets.clear(); const no = await read(); expect(no.ask, JSON.stringify(one).slice(0, 90)).toBeUndefined(); said.add(JSON.stringify(no)); }
    said.add(JSON.stringify(await read("https://inside.example.com/client.json"))); said.add(JSON.stringify(await read("https://nowhere.example.com/client.json"))); expect([...said]).toHaveLength(1); expect([...said][0]).not.toContain("back");
    // Where a host leads is asked before anything is sent to it. An address without a name is refused by itself.
    expect(looked).toEqual(["inside.example.com", "nowhere.example.com"]); for (const host of ["127.0.0.1", "10.0.0.5", "[::1]", "169.254.169.254", "localhost"]) said.add(JSON.stringify(await read(`https://${host}/client.json`))); expect([...said]).toHaveLength(1);
    expect(asked).not.toContain("/other.json"); expect(await sql("select 1 from frondsight.oauth_clients")).toEqual([]);
  });
  it("is asked only at an address that is written in one way, so often, and never on an install of one's own", async () => {
    for (const id of ["http://app.example.com/client.json", "https://app.example.com", "https://app.example.com/", "https://app.example.com/a/../client.json", "https://app.example.com/%2e%2e/client.json", "https://APP.example.com/client.json", "https://app.example.com:443/client.json", `${ID}#x`, `${ID}?x=1`, "https://jo:x@app.example.com/client.json", `https://app.example.com/${"x".repeat(500)}`, "https://app.example.com/a\nb"]) expect((await read(id)).ask, id.slice(0, 60)).toBeUndefined();
    expect(asked).toEqual([]); answer = () => ({ status: 404, body: "" }); for (let i = 0; i < 60; i++) await read(); expect(asked.length).toBeLessThan(45); const often = asked.length;
    // One person who asks too often stands in nobody else's way.
    answer = () => ({ body: good }); expect((await readAsk(query(ID, proof().challenge), HOME, "bo")).ask).toBeDefined(); expect(asked).toHaveLength(often + 1);
    off(); off = () => {}; await sql("delete from frondsight.oauth_clients"); expect(serverMetadata(HOME)).not.toHaveProperty("client_id_metadata_document_supported"); expect((await readAsk(query(ID, proof().challenge), HOME, "cy")).ask).toBeUndefined(); expect(asked).toHaveLength(often + 1);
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
    expect(asked.ask).toEqual({ app: id, name: "Claude", redirect: BACK, state: "s 1&2", challenge, rights: ["read", "visits", "money", "notes", "manage"] });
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
    expect(await letIn(asked.ask!, HOME, await person(), await every())).toMatch(/^https:\/\/app\.example\/cb\?tenant=a%20b&x&code=fs_code_/);
  });
});

describe("tokens", () => {
  it("opens one site, or every site, and nothing after an hour", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(), one = await connect(me, "s1");
    expect(one.url.searchParams.get("state")).toBe("s 1&2"); expect(one.url.searchParams.get("iss")).toBe(HOME); expect(one.tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "read visits money" });
    expect(await readerFor(bearer(one.tokens.access_token))).toMatchObject({ every: false, sites: [{ id: "s1" }] });
    const all = await connect(me, null), reader = await readerFor(bearer(all.tokens.access_token)); expect(reader).toMatchObject({ every: true }); expect(reader!.sites.map(site => site.id).sort()).toEqual(["s1", "s2"]);
    await sql("update frondsight.oauth_grants set access_expires_at = now()"); expect(await readerFor(bearer(all.tokens.access_token))).toBeUndefined();
  });
  it("stores no code and no token", async () => {
    await makeSite(); const { code, tokens } = await connect(await person(), null), kept = JSON.stringify(await sql("select * from frondsight.oauth_grants"));
    for (const secret of [code, tokens.access_token, tokens.refresh_token]) expect(kept).not.toContain(secret);
  });
  it("wants the same app, address and verifier, and a code that is fresh", async () => {
    await makeSite(); const me = await person(), id = await app(), other = await app(), { verifier, challenge } = proof(), ask: Ask = { app: id, name: "", redirect: BACK, challenge, rights: ALL };
    const code = new URL(await letIn(ask, HOME, me, await every())).searchParams.get("code")!, given = { app: id, code, redirect: BACK, verifier };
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
    await makeSite(); const me = await person(), id = await app(), { verifier, challenge } = proof(), code = new URL(await letIn({ app: id, name: "", redirect: BACK, challenge, rights: ALL }, HOME, me, await every())).searchParams.get("code")!;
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
  it("lets the same app read two sites, each by a connection of its own", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(), one = await connect(me, "s1"), two = await connect(me, "s2", one.id), open = async (...all: { tokens: Tokens }[]) => Promise.all(all.map(async ({ tokens }) => !!(await readerFor(bearer(tokens.access_token)))));
    expect(await open(one, two)).toEqual([true, true]); const again = await connect(me, "s1", one.id); expect(await open(one, two, again)).toEqual([false, true, true]);
    // Whoever lets it read everything needs the others no more, and whoever then chooses one site does not leave the rest open.
    const all = await connect(me, null, one.id); expect(await open(two, again, all)).toEqual([false, false, true]); const less = await connect(me, "s2", one.id); expect(await open(all, less)).toEqual([false, true]);
  });
  it("lists what can read a site now", async () => {
    await makeSite("s1"); await makeSite("s2"); const me = await person(); await connect(me, "s1"); await connect(me, "s2"); await connect(me, null);
    await letIn({ app: await app(), name: "", redirect: BACK, challenge: proof().challenge, rights: ALL }, HOME, me, await every());
    expect((await listApps({ site: "s1" })).map(item => item.sites?.[0] ?? null).sort()).toEqual([null, "s1"].sort()); expect((await listApps({ site: "s1" }))[0]).toMatchObject({ name: "Claude", email: "jo@example.com", redirect_uri: BACK });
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
    await letIn({ app: idle, name: "", redirect: BACK, challenge: proof().challenge, rights: ALL }, HOME, me, await every()); await sql("update frondsight.oauth_grants set code_expires_at = now() - interval '2 hours' where turn = 0");
    await dropOldApps(); expect((await sql("select id from frondsight.oauth_clients")).map(row => row.id).sort()).toEqual([live.id, idle].sort()); expect((await sql("select client_id from frondsight.oauth_grants")).map(row => row.client_id)).toEqual([live.id]);
    await sql("insert into frondsight.oauth_clients (id, name, redirect_uris, created_at) select 'flood_' || n, '', '{}', now() - interval '2 hours' + n * interval '1 second' from generate_series(1, 2100) n");
    await dropOldApps(); expect((await sql("select count(*) as n from frondsight.oauth_clients where id like 'flood%'"))[0].n).toBeLessThanOrEqual(2000); expect(await sql("select 1 from frondsight.oauth_clients where id = $1", [live.id])).toHaveLength(1);
  });
});

describe("the page that asks, on an install of one's own", () => {
  it("offers the sites there are, with what the app asked for, and never speaks of a workspace", async () => {
    const jo = await makeMember("jo@example.com", "viewer"), me = await signedIn(jo), id = await app(), asked = query(id, proof().challenge, { resource: undefined, scope: "read money notes share keys" }); delete (asked as Record<string, unknown>).resource; const given = asked as Record<string, string>;
    expect(await offered(me, given)).toContain("There is no site here that you can read."); await makeSite("s1", { hostnames: ["example.com"] });
    // A viewer cannot give away what is not theirs, and nobody gives an app what no app gets.
    expect(await offered(me, given)).toEqual({ app: "Claude", host: "claude.ai", email: "jo@example.com", places: [{ id: jo.workspace, name: expect.any(String), all: true, rights: ["read", "money"], sites: [{ id: "s1", name: "Test", host: "example.com" }] }] });
    expect(await offered(await signedIn(), given)).toBe("/login"); expect(await offered(me, { ...given, client_id: "fs_client_x" })).toContain("This app cannot connect");
  });
  it("lets the app in to what was ticked, and to nothing that is not there", async () => {
    const me = await signedIn(await makeMember()), id = await app(), { challenge } = proof(), asked = Object.fromEntries(Object.entries(query(id, challenge, { scope: "read money notes" })).filter(([key]) => key !== "resource")) as Record<string, string>, allow = (choice: unknown, who = me) => who.run(() => allowApp(asked, choice as never)); await makeSite("s1"); await makeSite("s2");
    const workspace = await homeWorkspace(), last = async () => (await sql("select site_id, sites, rights from frondsight.oauth_grants order by created_at desc limit 1"))[0];
    expect(await allow({ workspace, sites: ["s1"], rights: [] })).toMatchObject({ ok: true, address: expect.stringMatching(/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=fs_code_/) }); expect(await last()).toEqual({ site_id: "s1", sites: ["s1"], rights: ["read"] });
    // Rights that it did not ask for, that no app gets and that nobody knows, all sent by hand.
    expect((await allow({ workspace, sites: ["s2", "s1"], rights: ["notes", "manage", "visits", "send", "keys", "root", 7] })).ok).toBe(true); expect(await last()).toEqual({ site_id: null, sites: ["s1", "s2"], rights: ["read", "notes"] });
    expect((await allow({ workspace, sites: null, rights: ["money"] })).ok).toBe(true); expect(await last()).toEqual({ site_id: null, sites: null, rights: ["read", "money"] });
    for (const sites of [[], undefined, "s1", 7, {}]) expect(await allow({ workspace, sites, rights: [] })).toEqual({ ok: false, error: "Tick at least one site." });
    for (const sites of [["s3"], ["s1", "s3"], [""], [7], [null]]) expect(await allow({ workspace, sites, rights: [] })).toEqual({ ok: false, error: "One of these sites no longer exists. Load the page again." });
    for (const junk of [undefined, null, "s1", 7, [], {}, { workspace: "s1" }, { workspace: "00000000-0000-4000-8000-000000000000" }, { sites: null, workspace: {} }]) expect(await allow(junk)).toEqual({ ok: false, error: "This workspace no longer exists. Choose another one." });
    for (const junk of [undefined, null, 7, "x", []]) expect(await me.run(() => allowApp(junk as never, { workspace, sites: ["s1"], rights: [] }))).toEqual({ ok: false, error: expect.stringMatching(/^FrondSight does not know this app/) }); expect(await allow({ workspace, sites: ["s1"], rights: [] }, await signedIn())).toBe("/login");
  });
});

describe("apps on a service", () => {
  let off = () => {}, one: string, two: string, jo: string, sam: string;
  const reach = async (member: string, where: { site?: string; workspace?: string }, client?: string) => { const id = client ?? (await app()), { verifier, challenge } = proof(), code = new URL(await letIn({ app: id, name: "", redirect: BACK, challenge, rights: ALL }, HOME, member, await to(where))).searchParams.get("code")!; return { id, ...(await tokensForCode({ app: id, code, redirect: BACK, verifier })) }; };
  const reads = async (token: string) => { const found = await readerFor(bearer(token)); return found && { workspace: found.turn.workspaceId, every: found.every, sites: found.sites.map(site => site.id), ...(found.locked ? { locked: found.locked } : {}) }; };
  beforeEach(async () => {
    off = hostedOn(); [one, two] = [await workspaceIn("active", { name: "One" }), await workspaceIn("active", { name: "Two" })]; jo = (await makeMember("jo@example.com", "admin", one)).id; await makeMember("jo@example.com", "viewer", two); sam = (await makeMember("sam@example.com", "admin", two)).id;
    await makeSite("s1", { workspace_id: one, name: "Shop" }); await makeSite("s2", { workspace_id: one, name: "Blog" }); await makeSite("s3", { workspace_id: two, name: "App" });
  });
  afterEach(() => off());

  it("read the workspace or the site that was chosen, and share its limit", async () => {
    const all = await reach(jo, { workspace: one }), site = await reach(jo, { site: "s3" }); expect(await reads(all.access_token)).toEqual({ workspace: one, every: true, sites: ["s1", "s2"] }); expect(await reads(site.access_token)).toEqual({ workspace: two, every: false, sites: ["s3"] });
    expect((await reads(await createKey("s1", "x", "read")))!.workspace).toBe(one); expect((await reads(await createKey("s2", "x", "read")))!.workspace).toBe(one); await makeSite("s4", { workspace_id: one }); await makeSite("s5", { workspace_id: two }); expect((await reads(all.access_token))!.sites).toEqual(["s1", "s2", "s4"]);
  });
  it("are not let in to what somebody may not see, or cannot see right now", async () => {
    const id = await app(), ask = { app: id, name: "", redirect: BACK, challenge: proof().challenge, rights: ALL }, say = async (member: string, where: { site?: string; workspace?: string }) => letIn(ask, HOME, member, await to(where)).catch(error => error.message);
    expect(await say(sam, { site: "s1" })).toBe("This workspace no longer exists. Choose another one."); for (const site of ["s1", "none"]) expect(await say(sam, { workspace: two, site })).toBe("One of these sites no longer exists. Load the page again."); for (const workspace of [one, "x"]) expect(await say(sam, { workspace })).toBe("This workspace no longer exists. Choose another one.");
    await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [two]); forgetStanding(two); for (const where of [{ site: "s3" }, { workspace: two }]) expect(await say(sam, where)).toMatch(/^This workspace is suspended\./); expect(await sql("select 1 from frondsight.oauth_grants")).toEqual([]);
  });
  it("have a connection for each workspace, and a new one only takes the place of that", async () => {
    const first = await reach(jo, { workspace: one }), other = await reach(jo, { workspace: two }, first.id), again = await reach(jo, { site: "s1" }, first.id); expect([await reads(first.access_token), (await reads(other.access_token))!.sites, (await reads(again.access_token))!.sites]).toEqual([undefined, ["s3"], ["s1"]]);
  });
  it("are listed where they can read, with nobody of another workspace", async () => {
    await reach(jo, { workspace: one }); await reach(jo, { workspace: two }); await reach(sam, { site: "s3" }); await reach(jo, { site: "s2" }); const list = async (site: string) => (await listApps({ site })).map(item => [item.email, item.sites?.[0] ?? null]);
    expect(await list("s1")).toEqual([["jo@example.com", null]]); expect(await list("s2")).toEqual([["jo@example.com", "s2"], ["jo@example.com", null]]); expect(await list("s3")).toEqual([["sam@example.com", "s3"], ["jo@example.com", null]]);
  });
  it("lose what their person loses", async () => {
    const here = await reach(jo, { workspace: one }), there = await reach(jo, { site: "s3" }); await sql("delete from frondsight.workspace_members where member_id = $1 and workspace_id = $2", [jo, two]);
    expect(await reads(there.access_token)).toBeUndefined(); expect(await why(renewTokens({ app: there.id, token: there.refresh_token }))).toBe("invalid_grant"); expect((await reads(here.access_token))!.sites).toEqual(["s1", "s2"]);
  });
  it("hear why the reports are shut, and nothing at all once the workspace is closed", async () => {
    const all = await reach(jo, { workspace: one }), key = await createKey("s1", "x", "read"), call = async (token: string, method: string, params?: object) => ((await answerMcp((await readerFor(bearer(token)))!, { jsonrpc: "2.0", id: 1, method, params }, new Headers())) as any); await insert("notices", { workspace_id: one, kind: "x", period: "x" });
    expect((await call(all.access_token, "initialize")).body.result.instructions).toContain("every site of this workspace"); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [one]); forgetStanding(one);
    for (const [token, name] of [[all.access_token, "get_overview"], [all.access_token, "list_sites"], [key, "get_overview"]]) { const { status, body } = await call(token, "tools/call", { name, arguments: { site: "s1" } }); expect(status).toBe(200); expect(body.result).toEqual({ isError: true, content: [{ type: "text", text: "This workspace is suspended. Write to support@example.com to sort it out." }] }); }
    expect((await call(all.access_token, "tools/list")).body.result.tools.length).toBeGreaterThan(3); await closeWorkspace(one); expect([await reads(all.access_token), await reads(key)]).toEqual([undefined, undefined]);
  });
  it("ask which workspace is meant when somebody is in several", async () => {
    const id = await app(), given = query(id, proof().challenge) as Record<string, string>, me = await signedIn((await sql("select id, session_epoch from frondsight.members where id = $1", [jo]))[0] as never), you = await signedIn((await sql("select id, session_epoch from frondsight.members where id = $1", [sam]))[0] as never);
    const shown = async (who: typeof me) => ((await offered(who, given)) as any).places.map((place: any) => [place.name, place.all, place.rights.includes("manage"), place.sites.map((site: any) => site.id)]);
    expect(await shown(me)).toEqual([["One", true, true, ["s1", "s2"]], ["Two", true, false, ["s3"]]]); expect(await shown(you)).toEqual([["Two", true, true, ["s3"]]]);
    expect(await you.run(async () => allowApp(given, { workspace: one, sites: ["s1"], rights: [] }))).toEqual({ ok: false, error: "This workspace no longer exists. Choose another one." }); expect((await you.run(() => allowApp(given, { workspace: two, sites: ["s3"], rights: [] }))).ok).toBe(true);
    await sql("delete from frondsight.workspace_members where member_id = $1", [sam]); expect(await offered(you, given)).toContain("There is no site here that you can read.");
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
  const send = (method: string, params: object | undefined, headers: Record<string, string>) => answerMcp({ turn: { id: "s1", workspaceId: "w" }, sites: [site], every: false, rights: ALL, by: { kind: "key", id: "1", name: "x" } }, { jsonrpc: "2.0", id: 1, method, params }, new Headers(headers));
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
    const reader = { turn: { id: "s1", workspaceId: "w" }, sites: [site], every: false, rights: ALL, by: { kind: "key" as const, id: "1", name: "x" } };
    for (const message of [null, 7, "x", {}, [], { jsonrpc: "2.0" }, { jsonrpc: "2.0", id: 1, method: 7 }]) expect((await answerMcp(reader, message as never, new Headers())).body).toMatchObject({ error: { code: -32600 } });
    expect(await answerMcp(reader, { jsonrpc: "2.0", method: "notifications/initialized" }, new Headers())).toEqual({ status: 202 });
    expect(VERSION).toBe(manifest.version);
  });
});
