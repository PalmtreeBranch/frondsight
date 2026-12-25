import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { from, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { DELETE, GET, OPTIONS } from "../app/api/mcp/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { checkRedirect, letIn, readAsk, readerFor, registerApp, tokensForCode } from "../lib/auth/oauth.ts";
import { recordServerEvents, takeHit } from "../lib/ingest/record.ts";
import { answerMcp } from "../lib/reports/mcp.ts";
import { enrichSite, resolveSurfacePair } from "../lib/reports/surfaces.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";

const HOME = "https://stats.example.com";
const BACK = "https://claude.ai/api/mcp/auth_callback";
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const proof = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function connectWorkspace(memberId: string, rights?: string[]) {
  const client = await registerApp({ redirect_uris: [BACK], client_name: "Antigravity" });
  const { verifier, challenge } = proof();
  const asked = await readAsk({ client_id: client.client_id, redirect_uri: BACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: `${HOME}/api/mcp` }, HOME);
  const url = new URL(await letIn(asked.ask!, HOME, memberId, { workspace: await homeWorkspace() }));
  const tokens = await tokensForCode({ app: client.client_id, code: url.searchParams.get("code")!, redirect: BACK, verifier });
  if (rights) {
    await sql("update frondsight.oauth_grants set rights = $1 where client_id = $2 and member_id = $3", [rights, client.client_id, memberId]);
  }
  return tokens;
}

const ask = async (headers: Headers, method: string, params?: object, extraHeaders: Record<string, string> = {}) => {
  const reader = (await readerFor(headers))!;
  expect(reader).toBeDefined();
  const merged = new Headers(headers);
  for (const [k, v] of Object.entries(extraHeaders)) merged.set(k, v);
  return answerMcp(reader, { jsonrpc: "2.0", id: 1, method, params }, merged, HOME);
};

beforeEach(reset);
afterAll(stop);

describe("MCP 2029 protocol, CORS, DELETE, and OAuth schemes", () => {
  it("handles DELETE 204, GET 405, and exposes/allows full MCP CORS headers", async () => {
    const del = DELETE();
    expect(del.status).toBe(204);
    expect(del.headers.get("access-control-allow-origin")).toBe("*");
    expect(del.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
    expect(del.headers.get("access-control-expose-headers")).toContain("MCP-Protocol-Version");
    expect(del.headers.get("access-control-expose-headers")).toContain("Mcp-Session-Id");

    const get = GET();
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toContain("DELETE");

    const opt = OPTIONS();
    expect(opt.status).toBe(204);
    expect(opt.headers.get("access-control-allow-methods")).toContain("DELETE");
    for (const h of ["Authorization", "Content-Type", "MCP-Protocol-Version", "Mcp-Method", "Mcp-Name", "Mcp-Session-Id"]) {
      expect(opt.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(h.toLowerCase());
    }
  });

  it("allows universal AI client redirect URI schemes in OAuth", () => {
    for (const uri of [
      "antigravity://oauth/callback",
      "claude://mcp/callback",
      "chatgpt://oauth/callback",
      "copilot://auth/callback",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "vscode://ms-vscode.copilot/callback",
    ]) {
      expect(checkRedirect(uri), uri).toBe(uri);
    }
  });

  it("declares tools, resources, and prompts capabilities in both legacy and 2026-07-28 modes", async () => {
    await makeSite("s1");
    const key = bearer(await createKey("s1", "mcp", "read"));
    const init = (await ask(key, "initialize", { protocolVersion: "2025-11-25" })).body as any;
    expect(init.result.capabilities).toEqual({ tools: {}, resources: {}, prompts: {} });

    const NEW = "2026-07-28";
    const disc = (await ask(
      key,
      "server/discover",
      { _meta: { "io.modelcontextprotocol/protocolVersion": NEW, "io.modelcontextprotocol/clientCapabilities": {} } },
      { "mcp-protocol-version": NEW, "mcp-method": "server/discover" },
    )).body as any;
    expect(disc.result.capabilities).toEqual({ tools: {}, resources: {}, prompts: {} });
  });
});

describe("MCP structuredContent, Resources, Prompts, and Surface tools", () => {
  it("enriches list_sites, returns structuredContent, and runs compare_surfaces + surface_install_guide", async () => {
    const mkt = await makeSite("voca_mkt", { name: "Voca Marketing", surface: "marketing", product_group: "Voca", hostnames: ["voca.example"], route_rules: { includeHosts: ["voca.example"], excludePaths: ["/portal/*"] }, currency: "EUR" });
    const prod = await makeSite("voca_prod", { name: "Voca Portal", surface: "product", product_group: "Voca", hostnames: ["voca.example"], route_rules: { includeHosts: ["voca.example"], includePaths: ["/portal/*"] }, currency: "EUR" });
    await takeHit(JSON.stringify({ s: mkt.id, n: "$pageview", u: "https://voca.example/pricing", us: "google", um: "cpc" }), from("10.0.0.1"));
    await takeHit(JSON.stringify({ s: mkt.id, n: "lead", u: "https://voca.example/pricing", p: { kind: "Demo" } }), from("10.0.0.1"));
    await recordServerEvents(prod, [{ event: "signup_completed", accountId: "org_1", userId: "u_1" }]);

    const member = await makeMember("admin@example.com", "admin");
    const tokens = await connectWorkspace(member.id);
    const hdr = bearer(tokens.access_token);

    // Enriched list_sites + structuredContent wrapping array as { items }
    const listed = (await ask(hdr, "tools/call", { name: "list_sites", arguments: {} })).body as any;
    expect(listed.result.structuredContent).toHaveProperty("items");
    const mktEntry = listed.result.structuredContent.items.find((s: any) => s.id === "voca_mkt");
    expect(mktEntry).toMatchObject({ id: "voca_mkt", surface: "marketing", product_group: "Voca", paired_site_id: "voca_prod" });

    // compare_surfaces
    const compared = (await ask(hdr, "tools/call", { name: "compare_surfaces", arguments: { product_group: "Voca", range: "30d" } })).body as any;
    expect(compared.result.isError).toBeUndefined();
    expect(compared.result.structuredContent).toMatchObject({
      productGroup: "Voca",
      marketing: { siteId: "voca_mkt", visitors: 1, leads: 1 },
      product: { siteId: "voca_prod", activeAccounts: 1, newAccounts: 1 },
      bridge: { visitorToNewAccountRate: 1 },
    });
    expect(JSON.parse(compared.result.content[0].text)).toEqual(compared.result.structuredContent);

    // surface_install_guide
    const guide = (await ask(hdr, "tools/call", { name: "surface_install_guide", arguments: { product_group: "Voca", framework: "next" } })).body as any;
    expect(guide.result.structuredContent).toMatchObject({
      mode: "unified",
      split: "path",
      marketingSiteId: "voca_mkt",
      productSiteId: "voca_prod",
    });
    expect(guide.result.structuredContent.scriptTag).toContain('data-product-site="voca_prod"');
    expect(guide.result.structuredContent.scriptTag).toContain('data-product-paths="/portal"');
    expect(guide.result.structuredContent.csp).toContain(HOME);
  });

  it("exposes MCP Resources and enforces site authorization", async () => {
    const s1 = await makeSite("s1", { name: "Site One", surface: "marketing", product_group: "Acme", hostnames: ["acme.test"] });
    const s2 = await makeSite("s2", { name: "Site Two", surface: "product", product_group: "Acme", hostnames: ["app.acme.test"] });
    await recordServerEvents(s1, [{ event: "cta_clicked", accountId: "a1" }]);

    const key = bearer(await createKey("s1", "only-s1", "read"));
    const listRes = (await ask(key, "resources/list")).body as any;
    expect(listRes.result.resources.map((r: any) => r.uri)).toContain("frondsight://sites");
    expect(listRes.result.resources.map((r: any) => r.uri)).toContain("frondsight://sites/s1/summary");
    expect(listRes.result.resources.map((r: any) => r.uri)).not.toContain("frondsight://sites/s2/summary");

    const tmpl = (await ask(key, "resources/templates/list")).body as any;
    expect(tmpl.result.resourceTemplates.map((t: any) => t.uriTemplate)).toEqual([
      "frondsight://sites/{siteId}/summary",
      "frondsight://sites/{siteId}/events",
      "frondsight://sites/{siteId}/install",
    ]);

    const sitesDoc = (await ask(key, "resources/read", { uri: "frondsight://sites" })).body as any;
    expect(JSON.parse(sitesDoc.result.contents[0].text)).toHaveLength(1);

    const summaryDoc = (await ask(key, "resources/read", { uri: "frondsight://sites/s1/summary" })).body as any;
    expect(JSON.parse(summaryDoc.result.contents[0].text)).toMatchObject({ site: { id: "s1" }, product: { active: 1 } });

    const eventsDoc = (await ask(key, "resources/read", { uri: "frondsight://sites/s1/events" })).body as any;
    expect(JSON.parse(eventsDoc.result.contents[0].text).known.events).toContain("cta_clicked");

    const installDoc = (await ask(key, "resources/read", { uri: "frondsight://sites/s1/install" })).body as any;
    expect(installDoc.result.contents[0].mimeType).toBe("text/markdown");
    expect(installDoc.result.contents[0].text).toContain('data-site="s1"');

    // Unauthorized sibling resource must return -32002
    const denied = (await ask(key, "resources/read", { uri: `frondsight://sites/${s2.id}/summary` })).body as any;
    expect(denied.error.code).toBe(-32002);
  });

  it("exposes all 4 MCP Prompts and validates required arguments", async () => {
    await makeSite("s1");
    const key = bearer(await createKey("s1", "k", "read"));
    const list = (await ask(key, "prompts/list")).body as any;
    expect(list.result.prompts.map((p: any) => p.name)).toEqual([
      "weekly_review",
      "diagnose_drop",
      "marketing_to_portal_audit",
      "setup_tracking",
    ]);

    const weekly = (await ask(key, "prompts/get", { name: "weekly_review", arguments: { site: "s1" } })).body as any;
    expect(weekly.result.messages[0].content.text).toContain("get_overview");

    const audit = (await ask(key, "prompts/get", { name: "marketing_to_portal_audit", arguments: { product_group: "Voca" } })).body as any;
    expect(audit.result.messages[0].content.text).toContain("compare_surfaces");

    const missing = (await ask(key, "prompts/get", { name: "diagnose_drop", arguments: {} })).body as any;
    expect(missing.error.code).toBe(-32602);
  });

  it("strictly gates create_product_sites behind admin sites:write scope", async () => {
    await makeSite("s1");
    const readKey = bearer(await createKey("s1", "k", "read"));
    const admin = await makeMember("admin@example.com", "admin");
    const viewer = await makeMember("viewer@example.com", "viewer");

    const defaultAdminTok = bearer((await connectWorkspace(admin.id)).access_token);
    const viewerWriteTok = bearer((await connectWorkspace(viewer.id, ["sites:write"])).access_token);
    const adminWriteTok = bearer((await connectWorkspace(admin.id, ["sites:write"])).access_token);

    // Never exposed or callable on read keys, default reports OAuth tokens, or non-admin grants!
    for (const hdr of [readKey, defaultAdminTok, viewerWriteTok]) {
      const listed = (await ask(hdr, "tools/list")).body as any;
      expect(listed.result.tools.some((t: any) => t.name === "create_product_sites")).toBe(false);
      const called = (await ask(hdr, "tools/call", { name: "create_product_sites", arguments: { product_group: "Blocked", marketing_hostnames: ["blocked.test"], product_hostnames: ["app.blocked.test"] } })).body as any;
      expect(called.error.code).toBe(-32602);
    }

    // Exposed and works atomically for admin grant with explicit sites:write scope
    const listedWrite = (await ask(adminWriteTok, "tools/list")).body as any;
    expect(listedWrite.result.tools.some((t: any) => t.name === "create_product_sites")).toBe(true);
    const created = (await ask(adminWriteTok, "tools/call", {
      name: "create_product_sites",
      arguments: { product_group: "Nova", marketing_hostnames: ["nova.example"], product_hostnames: ["app.nova.example"], currency: "USD" },
    })).body as any;
    expect(created.result.isError).toBeUndefined();
    expect(created.result.structuredContent).toMatchObject({
      productGroup: "Nova",
      split: "subdomain",
      marketingRouteRules: { includeHosts: ["nova.example"] },
      productRouteRules: { includeHosts: ["app.nova.example"] },
    });
    expect(created.result.structuredContent.installSnippet).toContain('data-product-hosts="app.nova.example"');
  });

  it("enforces workspace_members.only_sites on OAuth letIn, readerFor, compare_surfaces, and resources", async () => {
    const ws = await homeWorkspace();
    await makeSite("voca_mkt", { workspace_id: ws, name: "Voca Marketing", surface: "marketing", product_group: "Voca", hostnames: ["voca.example"] });
    await makeSite("voca_prod", { workspace_id: ws, name: "Voca Portal", surface: "product", product_group: "Voca", hostnames: ["app.voca.example"] });

    // Create a viewer who initially has full workspace grant + a single-site grant on voca_prod
    const viewer = await makeMember("scoped@example.com", "viewer", ws);
    const wsTokens = await connectWorkspace(viewer.id, ["sites:write"]);

    const client = await registerApp({ redirect_uris: [BACK], client_name: "PortalClient" });
    const { verifier, challenge } = proof();
    const askedProd = await readAsk({ client_id: client.client_id, redirect_uri: BACK, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", resource: `${HOME}/api/mcp` }, HOME);
    const prodCodeUrl = new URL(await letIn(askedProd.ask!, HOME, viewer.id, { site: "voca_prod" }));
    const prodTokens = await tokensForCode({ app: client.client_id, code: prodCodeUrl.searchParams.get("code")!, redirect: BACK, verifier });

    // Admin now restricts viewer to only_sites = ['voca_mkt']
    await sql("update frondsight.workspace_members set only_sites = $1 where workspace_id = $2 and member_id = $3", [["voca_mkt"], ws, viewer.id]);

    // 1. New workspace-wide OAuth grant must be rejected
    const { challenge: ch2 } = proof();
    const askedWs = await readAsk({ client_id: client.client_id, redirect_uri: BACK, response_type: "code", code_challenge: ch2, code_challenge_method: "S256", resource: `${HOME}/api/mcp` }, HOME);
    await expect(letIn(askedWs.ask!, HOME, viewer.id, { workspace: ws })).rejects.toThrow("This workspace no longer exists. Choose another one.");
    await expect(letIn(askedWs.ask!, HOME, viewer.id, { site: "voca_prod" })).rejects.toThrow("This site no longer exists. Choose another one.");

    // 2. Existing single-site grant for voca_prod is immediately revoked
    expect(await readerFor(bearer(prodTokens.access_token))).toBeUndefined();

    // 3. Existing workspace grant can ONLY see voca_mkt — never voca_prod, compare_surfaces, or sites:write
    const hdr = bearer(wsTokens.access_token);
    const listed = (await ask(hdr, "tools/call", { name: "list_sites", arguments: {} })).body as any;
    expect(listed.result.structuredContent.items.map((s: any) => s.id)).toEqual(["voca_mkt"]);
    expect(listed.result.structuredContent.items[0].paired_site_id).toBeNull();

    const compared = (await ask(hdr, "tools/call", { name: "compare_surfaces", arguments: { product_group: "Voca" } })).body as any;
    expect(compared.result.isError).toBe(true);

    const prodResource = (await ask(hdr, "resources/read", { uri: "frondsight://sites/voca_prod/summary" })).body as any;
    expect(prodResource.error.code).toBe(-32002);
  });

  it("never pairs sites across different workspaces and handles malformed resource URIs gracefully", async () => {
    const mktA = await makeSite("mkt_a", { workspace_id: (await sql<{ id: string }>("insert into frondsight.workspaces (name) values ('WS A') returning id"))[0].id, name: "Acme Marketing", surface: "marketing", product_group: "Acme" });
    const prodB = await makeSite("prod_b", { workspace_id: (await sql<{ id: string }>("insert into frondsight.workspaces (name) values ('WS B') returning id"))[0].id, name: "Acme Portal", surface: "product", product_group: "Acme" });

    expect(enrichSite(mktA, [mktA, prodB]).paired_site_id).toBeNull();
    expect(resolveSurfacePair([mktA, prodB], { site: "mkt_a" })).toBeNull();
    expect(() => resolveSurfacePair([mktA, prodB], { product_group: "Acme" })).toThrow(/No paired marketing \+ product sites/);
    expect(resolveSurfacePair([mktA, prodB], {})).toBeNull();

    // Malformed percent encoding in resource URI returns -32002 instead of throwing URIError (-32603)
    const key = bearer(await createKey("mkt_a", "k", "read"));
    const bad = (await ask(key, "resources/read", { uri: "frondsight://sites/%E0%A4%A/summary" })).body as any;
    expect(bad.error.code).toBe(-32002);
  });
});
