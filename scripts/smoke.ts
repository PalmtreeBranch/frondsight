/** Checks a running install from the outside: node scripts/smoke.ts http://localhost:3000. Needs the same DATABASE_URL and APP_SECRET as the app. */
import { strict as assert } from "node:assert";
import { createHmac, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { pool, sql } from "../lib/core/db.ts";
import { hosted } from "../lib/core/env.ts";
import { encrypt } from "../lib/core/secret.ts";
import { checkStart } from "../lib/core/start.ts";
import { createKey } from "../lib/auth/keys.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { createFrondSight } from "../sdk/frondsight.mjs";

const base = (process.argv[2] || "http://localhost:3000").replace(/\/$/, ""), site = `smoke-${randomUUID().slice(0, 8)}`, secret = "whsec_smoke";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const checks: [string, () => Promise<void>][] = [];
const check = (name: string, run: () => Promise<void>) => checks.push([name, run]);
await checkStart();
// On a hosted install the test is a customer of its own, one without an end or a limit.
const workspace = hosted() ? (await sql("insert into frondsight.workspaces (name) values ('Smoke test') returning id"))[0].id : await homeWorkspace();
await sql("insert into frondsight.sites (id, workspace_id, name, stripe_secret_enc) values ($1, $2, 'Smoke test', $3)", [site, workspace, encrypt(secret)]);
const write = await createKey(site, "smoke", "write"), read = await createKey(site, "smoke", "read"), auth = (key: string) => ({ authorization: `Bearer ${key}` });
const events = () => sql("select * from frondsight.events where site_id = $1 order by id", [site]);

check("is healthy and serves the script and the SDK", async () => {
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  const script = await fetch(`${base}/f.js`); assert.equal(script.status, 200); assert.match(script.headers.get("content-type") ?? "", /javascript/); assert(gzipSync(await script.text()).length < 4000);
  // The first one loads the second where a page needs it, so a proxy has to let both through.
  const second = await fetch(`${base}/f-more.js`); assert.equal(second.status, 200); assert.match(second.headers.get("content-type") ?? "", /javascript/); assert.equal(second.headers.get("access-control-allow-origin"), "*");
  assert.equal((await fetch(`${base}/sdk/frondsight.mjs`)).status, 200);
});
check("keeps strangers out", async () => {
  const page = await fetch(`${base}/${site}`, { redirect: "manual" }); assert([302, 303, 307].includes(page.status)); assert.match(page.headers.get("location") ?? "", /login|setup/);
  for (const path of ["live", "breakdown", "timeline", "status", "props", "export?report=accounts"]) assert.equal((await fetch(`${base}/api/app/${site}/${path}`)).status, 401, path);
  assert.equal((await post("/api/v1/events", { event: "x" })).status, 401);
  assert.equal((await post("/api/v1/events", { event: "x" }, auth(read))).status, 401);
  assert.equal((await fetch(`${base}/api/v1/reports/overview`, { headers: auth(write) })).status, 401);
  assert([401, 503].includes((await fetch(`${base}/api/cron`)).status));
});
check("counts a visit and takes personal data out of it", async () => {
  const hit = { s: site, n: "$pageview", u: "https://example.com/pricing?email=jo@example.com", k: randomUUID(), w: 1280 };
  const response = await post("/api/e", JSON.stringify(hit), { "content-type": "text/plain", "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });
  assert(response.status < 300, String(response.status));
  const [row] = await events(); assert.equal(row.path, "/pricing"); assert(!JSON.stringify(row).includes("jo@"));
  await post("/api/e", JSON.stringify({ ...hit, k: randomUUID() }), { "content-type": "text/plain", "user-agent": "Googlebot/2.1" });
  assert.equal((await events()).length, 1);
});
check("records events from the SDK, once each", async () => {
  const frondsight = createFrondSight({ url: base, key: write });
  frondsight.track("signup_completed", { accountId: "org_1", userId: "u_1", id: "signup:org_1", props: { plan: "pro", contact: "jo@example.com" } });
  frondsight.track("signup_completed", { accountId: "org_1", userId: "u_1", id: "signup:org_1" });
  frondsight.track("number_connected", { accountId: "org_1" });
  await frondsight.flush(); await frondsight.identify({ accountId: "org_1", accountProps: { plan: "pro" }, attribution: { utm_source: "newsletter", utm_medium: "email" } });
  const rows = (await events()).filter(row => row.account_id === "org_1"); assert.equal(rows.length, 2); assert.equal(rows[0].props.contact, undefined);
  const [account] = await sql("select * from frondsight.accounts where site_id = $1", [site]); assert.equal(account.channel, "Email"); assert.equal(account.props.plan, "pro");
});
check("takes signed Stripe events and refuses the rest", async () => {
  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid", created: Math.floor(Date.now() / 1000), data: { object: { id: "in_1", customer: "cus_1", amount_paid: 4900, currency: "eur", metadata: { account_id: "org_1" }, customer_email: "jo@example.com" } } });
  const time = Math.floor(Date.now() / 1000), sign = (key: string) => ({ "stripe-signature": `t=${time},v1=${createHmac("sha256", key).update(`${time}.${body}`).digest("hex")}` });
  assert.equal((await post(`/api/stripe/${site}`, body, sign("wrong"))).status, 400);
  assert.equal((await post(`/api/stripe/${site}`, body, sign(secret))).status, 200); assert.equal((await post(`/api/stripe/${site}`, body, sign(secret))).status, 200);
  const paid = (await events()).filter(row => row.revenue !== null); assert.equal(paid.length, 1); assert.equal(Number(paid[0].revenue), 49); assert.equal(paid[0].account_id, "org_1"); assert(!JSON.stringify(paid).includes("jo@"));
});
check("takes what your ads cost", async () => {
  const day = new Date().toISOString().slice(0, 10), row = { date: day, channel: "Paid search", source: "google", campaign: "spring", amount: 120.5, currency: "EUR" };
  assert.equal((await post("/api/v1/spend", { rows: [row] })).status, 401);
  for (let times = 0; times < 2; times++) assert.equal((await post("/api/v1/spend", { rows: [row] }, auth(write))).status, 200);
  assert.equal(Number((await sql("select sum(amount) from frondsight.spend where site_id = $1", [site]))[0].sum), 120.5);
});
check("shows an app where to sign in", async () => {
  const refused = await post("/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }), told = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate") ?? "")?.[1];
  assert.equal(refused.status, 401); assert(told, "no word about where to sign in"); assert.equal(new URL(told).pathname, "/.well-known/oauth-protected-resource/api/mcp");
  // The address it names may be the public one, which need not be reachable from here.
  const resource = await (await fetch(base + new URL(told).pathname)).json(), server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(resource.authorization_servers[0], server.issuer); assert.equal(resource.resource, `${server.issuer}/api/mcp`); assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  const made = await post("/api/oauth/register", { client_name: "smoke", redirect_uris: ["http://localhost:1/callback"] }), { client_id } = await made.json(); assert.equal(made.status, 201);
  const ask = new URLSearchParams({ client_id, redirect_uri: "http://localhost:1/callback", response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256" });
  const page = await fetch(`${base}/oauth/authorize?${ask}`, { redirect: "manual" }); assert([302, 303, 307].includes(page.status), "asked somebody who is not signed in"); assert.match(page.headers.get("location") ?? "", /login|setup/);
  await sql("delete from frondsight.oauth_clients where id = $1", [client_id]);
  assert.equal((await post("/api/oauth/register", { redirect_uris: ["javascript:alert(1)"] })).status, 400);
});
check("answers Claude over MCP", async () => {
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: auth(read) } }));
  const { tools } = await client.listTools(); assert(tools.length >= 6);
  // These take a saved funnel or the steps of a new one, and a new site has nothing saved.
  const steps = [{ event: "signup_completed" }, { event: "number_connected" }], given: Record<string, Record<string, unknown>> = { run_funnel: { steps }, explain_funnel: { steps } };
  for (const tool of tools.filter(item => !item.inputSchema.required?.length)) { const answer = await client.callTool({ name: tool.name, arguments: given[tool.name] ?? {} }); assert(!answer.isError, `${tool.name}: ${JSON.stringify(answer.content)}`); }
  assert((await client.callTool({ name: tools[0].name, arguments: { from: "nonsense", to: "'; drop" } })) !== undefined);
  await client.close();
});
check("erases an account", async () => {
  assert.equal((await post("/api/v1/erase", { accountId: "org_1" }, auth(write))).status, 200);
  assert.equal((await events()).filter(row => row.account_id === "org_1").length, 0);
});

let failed = 0;
for (const [name, run] of checks) { try { await run(); console.log(`ok      ${name}`); } catch (error) { failed++; console.log(`FAILED  ${name}\n        ${error instanceof Error ? error.message : error}`); } }
await sql("delete from frondsight.sites where id = $1", [site]); if (hosted()) await sql("delete from frondsight.workspaces where id = $1", [workspace]); await pool().end();
process.exitCode = failed ? 1 : 0;
