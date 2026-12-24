import { execFile, execFileSync, fork, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { unstable_doesMiddlewareMatch as doesMatch } from "next/experimental/testing/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { createKey } from "../lib/auth/keys.ts";
import { written } from "../lib/bots/count.ts";
import { BOTS, FILTER } from "../lib/bots/data.ts";
import { takeVisits } from "../lib/bots/take.ts";
import { siteById } from "../lib/core/sites.ts";

/** The files that customers copy, each one running as it would at theirs, against the real way in. */
const later: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (run: () => unknown) => { later.push(run); } }));
const { POST } = await import("../app/api/v1/crawls/route.ts");

const FOLDER = fileURLToPath(new URL("../public/send/", import.meta.url)), read = (name: string) => readFileSync(FOLDER + name, "utf8"), load = (name: string): Promise<any> => import(/* @vite-ignore */ FOLDER + name);
const people = JSON.parse(readFileSync(new URL("bots/people.json", import.meta.url), "utf8")) as string[], PERSON = people[0];
const REAL = "132.196.86.7", GPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot";
const has = (program: string) => { try { execFileSync("sh", ["-c", `command -v ${program}`]); return true; } catch { return false; } };
const holder = globalThis as unknown as Record<string, unknown>, undo: (() => unknown)[] = [];

/** What came, and what it was answered. While `away` is not 0, nothing gets through and that is the answer. */
let heard: { url: string; headers: IncomingHttpHeaders; body: string; status: number }[] = [], away = 0, key: string, origin: string;
const inbox = createServer(async (asked, response) => {
  const parts: Buffer[] = [];
  for await (const part of asked) parts.push(part);
  const body = Buffer.concat(parts), answer = away ? new Response("{}", { status: away }) : await POST(new Request(`http://localhost${asked.url}`, { method: "POST", headers: asked.headers as Record<string, string>, body }));
  heard.push({ url: asked.url!, headers: asked.headers, body: (body[0] === 0x1f ? gunzipSync(body) : body).toString(), status: answer.status });
  response.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
});
const arrived = (count: number) => vi.waitFor(() => { expect(heard.length).toBeGreaterThanOrEqual(count); }, { timeout: 15_000, interval: 20 });
const settle = async () => { const waiting = later.splice(0).map(run => run()); await written(true); await Promise.all(waiting); };
/** What is counted, such as "gptbot list /pricing 200 1". */
const counted = async () => { await settle(); return (await sql<Record<string, string>>("select bot, proof, path, status, hits from frondsight.crawls order by bot, proof, path, status")).map(row => `${row.bot} ${row.proof} ${row.path} ${row.status} ${row.hits}`); };
/** Nothing about a person may have come along, and nothing that stands behind a question mark. */
const clean = () => { for (const { body, url } of heard) expect(body + url).not.toMatch(/jo@example|Windows NT 10/); };

const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "frondsight-bots-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};
const visit = (port: number, path: string, headers: Record<string, string> = {}, method = "GET") => new Promise<number>((resolve, reject) => {
  request({ port, host: "127.0.0.1", path, method, headers: { host: "example.com", "user-agent": GPT, ...headers }, agent: false }, answer => { answer.resume().on("end", () => resolve(answer.statusCode!)); }).on("error", reject).end();
});

beforeAll(async () => { await new Promise<void>(done => inbox.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${(inbox.address() as AddressInfo).port}`; });
beforeEach(async () => {
  await reset();
  for (const name of ["__frondsightBotNames", "__frondsightBotLists", "__frondsightCrawls", "__frondsightCrawlLimit", "__frondsightLines", "__frondsightBotsHeard"]) delete holder[name];
  holder.__frondsightNameServers = ["127.0.0.1:9"]; heard = []; away = 0; later.length = 0;
  await makeSite("s1", { hostnames: ["example.com"] }); key = await createKey("s1", "Bots", "write");
  Object.assign(process.env, { FRONDSIGHT_URL: origin, FRONDSIGHT_BOTS_KEY: key });
});
afterEach(async () => { await settle(); vi.unstubAllGlobals(); delete process.env.FRONDSIGHT_URL; delete process.env.FRONDSIGHT_BOTS_KEY; delete holder.__frondsightNameServers; for (const end of undo.splice(0).reverse()) await end(); });
afterAll(async () => { inbox.closeAllConnections(); inbox.close(); await stop(); });

describe("the filter", () => {
  const rough = new RegExp(FILTER, "i");
  /** The bots of which nothing gets through. One comes with its whole user agent where that is known, and else with its name. */
  const lost = (passes: (agent: string) => boolean) => BOTS.filter(bot => bot.match.length && !(bot.agent ? [bot.agent] : bot.match.map(name => ` ${name}`)).some(passes)).map(bot => bot.id).sort();

  it("stands word for word in every file that looks for bots by itself", () => {
    // Netlify looks by itself, and the two requests carry a filter of their own.
    const files = readdirSync(FOLDER).filter(name => !read(name).replaceAll("\\/", "/").includes(FILTER));
    expect(files.sort()).toEqual(["cloudflare-logpush.json", "netlify-edge-function.js", "vercel-drain.json"]);
  });
  it("lets no person through, and hardly any bot go", () => {
    expect(people.filter(agent => rough.test(agent))).toEqual([]);
    expect(lost(agent => rough.test(agent))).toEqual(["apple-podcasts", "facebook-old", "google-imageproxy", "google-lighthouse", "google-old-agents"]);
  });
  it("is spelled out for Next.js and Vercel, where big and small letters differ", async () => {
    const { config } = await load("nextjs-proxy.ts"), spelled = config.matcher[0].has[0].value as string, exact = new RegExp(`^${spelled}$`);
    for (const { agent } of BOTS) if (agent && rough.test(agent)) expect(exact.test(agent), agent).toBe(true);
    expect(people.filter(agent => exact.test(agent))).toEqual([]);
    expect(JSON.parse(read("vercel-drain.json")).filter.filter.text).toBe(`matchesPattern(log/userAgent, '${spelled}')`);
  });
  it("fits into what Cloudflare takes, and is as good there", () => {
    const { filter } = JSON.parse(read("cloudflare-logpush.json")), parts = JSON.parse(filter).where.or as { key: string; operator: string; value: string }[], passes = (agent: string) => parts.some(({ value }) => agent.includes(value));
    expect(parts.every(part => part.key === "ClientRequestUserAgent" && part.operator === "contains")).toBe(true);
    expect([parts.length <= 10, Buffer.byteLength(filter) <= 1_000]).toEqual([true, true]);
    expect(people.filter(passes)).toEqual([]);
    expect(BOTS.filter(bot => bot.agent && !passes(bot.agent)).map(bot => bot.id).sort()).toEqual(["apple-podcasts", "cohere-names", "facebook-old", "google-imageproxy", "google-lighthouse", "teams-preview", "whatsapp"]);
  });
});

describe("a server on Node.js", () => {
  /** Runs a server that a file of ours was loaded into, with its timers a hundred times as fast. */
  async function serve(code: string, env: Record<string, string> = {}) {
    const dir = folder({ "soon.mjs": "const real = globalThis.setTimeout; globalThis.setTimeout = (run, ms, ...more) => real(run, ms / 100, ...more);", "server.mjs": `import { createServer } from "node:http";\ncreateServer((request, response) => { ${code} }).listen(0, "127.0.0.1", function () { process.send(this.address().port); });` });
    copyFileSync(`${FOLDER}node-server.mjs`, join(dir, "frondsight-bots.mjs"));
    const child = fork("server.mjs", [], { cwd: dir, execArgv: ["--import", "./soon.mjs", "--import", "./frondsight-bots.mjs"], env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe", "ipc"] }), said: string[] = [];
    child.stderr!.on("data", text => said.push(String(text)));
    undo.push(() => new Promise<void>(done => { child.once("exit", () => done()); child.kill("SIGKILL"); }));
    return { port: await new Promise<number>(resolve => child.once("message", message => resolve(message as number))), said };
  }

  it("reports bots with what they asked for and what they got, and nobody else", async () => {
    // A framework that shortens the address while it works, as they do below a router.
    const { port, said } = await serve(`request.url = request.url.replace(/^\\/shop/, ""); response.statusCode = request.url.startsWith("/gone") ? 404 : 200; response.end("ok");`);
    const forwarded = { "x-forwarded-for": `8.8.8.8, ${REAL}`, "x-forwarded-proto": "https" };
    await Promise.all([visit(port, "/pricing?email=jo@example.com", forwarded), visit(port, "/pricing", forwarded, "HEAD"), visit(port, "/shop/gone", forwarded), visit(port, "/form", forwarded, "POST"), visit(port, "/person?email=jo@example.com", { ...forwarded, "user-agent": PERSON })]);
    await arrived(1);
    await vi.waitFor(() => { expect(heard.flatMap(({ body }) => body.split("\n"))).toHaveLength(4); }, { timeout: 5_000 });
    expect(await counted()).toEqual(["gptbot list /pricing 200 2", "gptbot list /shop/gone 404 1"]);
    clean(); expect(said).toEqual([]);
  });
  it("does not believe an address that the visitor wrote", async () => {
    const { port } = await serve(`response.end("ok");`, { FRONDSIGHT_PROXIES: "0" });
    await visit(port, "/", { "x-forwarded-for": REAL }); await arrived(1);
    expect(await counted()).toEqual(["gptbot failed / 200 1"]);
    expect(JSON.parse(heard[0].body).ip).toBe("127.0.0.1");
  });
  it("shows a signature also of who looks like a browser", async () => {
    const { port } = await serve(`response.end("ok");`);
    await visit(port, "/", { "user-agent": PERSON, "signature-agent": '"https://chatgpt.com"', signature: "sig1=:AAAA:", "signature-input": 'sig1=("@authority")' }); await arrived(1);
    expect(JSON.parse(heard[0].body)).toMatchObject({ signature: "sig1=:AAAA:", signatureInput: 'sig1=("@authority")', signatureAgent: '"https://chatgpt.com"' });
  });
  it("keeps what it could not send, says so once, and counts it once", async () => {
    away = 503;
    const { port, said } = await serve(`response.end("ok");`);
    await visit(port, "/a", { "x-forwarded-for": REAL }); await arrived(1);
    await visit(port, "/b", { "x-forwarded-for": REAL }); await arrived(2);
    away = 0; await arrived(3);
    await vi.waitFor(async () => { expect(await counted()).toEqual(["gptbot list /a 200 1", "gptbot list /b 200 1"]); }, { timeout: 5_000 });
    expect(said.join("").match(/not counted: FrondSight answered with 503/g)).toHaveLength(1);
  });
  it("gives up on a key that is wrong, and says where to look", async () => {
    const { port, said } = await serve(`response.end("ok");`, { FRONDSIGHT_BOTS_KEY: "fs_write_wrong" });
    expect(await visit(port, "/")).toBe(200); await arrived(1);
    await vi.waitFor(() => { expect(said.join("")).toMatch(/answered with 401\. Look at FRONDSIGHT_URL and FRONDSIGHT_BOTS_KEY/); });
    await new Promise(done => setTimeout(done, 400)); expect(heard).toHaveLength(1);
  });
  it("leaves a server alone that was given no key", async () => {
    const { port, said } = await serve(`response.end("ok");`, { FRONDSIGHT_BOTS_KEY: "" });
    expect(await visit(port, "/")).toBe(200);
    await new Promise(done => setTimeout(done, 100));
    expect([heard.length, said.join("")]).toEqual([0, "[frondsight] Visits of bots are not counted: FRONDSIGHT_URL or FRONDSIGHT_BOTS_KEY is not set.\n"]);
  });
});

describe("a server that works with Request and Response", () => {
  const asked = (url: string, headers: Record<string, string> = {}, more: RequestInit = {}) => new Request(url, { headers: { "user-agent": GPT, ...headers }, ...more });
  it("reports after the answer", async () => {
    const { reportBot } = await load("request-response.mjs"), waiting: Promise<unknown>[] = [], waitUntil = (promise: Promise<unknown>) => { waiting.push(promise); };
    reportBot(asked("https://example.com/a?email=jo@example.com"), new Response("", { status: 404 }), { ip: REAL, waitUntil });
    reportBot(asked("http://127.0.0.1:3000/b", { "x-forwarded-host": "example.com", "x-forwarded-proto": "https", "x-forwarded-for": `8.8.8.8, ${REAL}` }), new Response(""), { waitUntil });
    reportBot(asked("http://127.0.0.1:3000/c", { "x-forwarded-host": "example.com", "x-forwarded-for": `${REAL}, 10.0.0.1` }), new Response(""), { proxies: 2, waitUntil, url: origin, key });
    reportBot(asked("https://example.com/person?email=jo@example.com", { "user-agent": PERSON }), new Response(""), { ip: REAL, waitUntil });
    expect(waiting).toHaveLength(3); await Promise.all(waiting);
    expect(await counted()).toEqual(["gptbot list /a 404 1", "gptbot list /b 200 1", "gptbot list /c 200 1"]);
    clean();
  });
  it("is never in the way", async () => {
    const { reportBot } = await load("request-response.mjs"), waiting: Promise<unknown>[] = [];
    reportBot(asked("https://example.com/"), undefined, { url: "http://127.0.0.1:9", key: "x", waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); } });
    await expect(Promise.all(waiting)).resolves.toEqual([undefined]);
    delete process.env.FRONDSIGHT_BOTS_KEY;
    expect(reportBot(asked("https://example.com/"), new Response(""), {})).toBeUndefined();
  });
});

describe("Next.js", () => {
  it("runs for bots and for what they read, and for nobody else", async () => {
    const { config } = await load("nextjs-proxy.ts"), runs = (path: string, headers: Record<string, string>) => doesMatch({ config, url: `https://example.com${path}`, headers });
    for (const path of ["/", "/pricing", "/robots.txt", "/llms.txt", "/sitemap.xml", "/docs/start.md", "/a/b/c?x=1"]) expect(runs(path, { "user-agent": GPT }), path).toBe(true);
    for (const path of ["/_next/static/a.js", "/api/hello"]) expect(runs(path, { "user-agent": GPT }), path).toBe(false);
    expect(people.filter(agent => runs("/pricing", { "user-agent": agent }))).toEqual([]);
    expect(runs("/pricing", { "user-agent": PERSON, "signature-agent": '"https://chatgpt.com"' })).toBe(true);
  });
  it("sends the page with the base path, and the address that the proxy added", async () => {
    const { NextRequest } = await vi.importActual<typeof import("next/server")>("next/server"), { proxy } = await load("nextjs-proxy.ts"), waiting: Promise<unknown>[] = [], event = { waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); } };
    const asked = (url: string, headers: Record<string, string>, nextConfig = {}) => new NextRequest(url, { headers: { host: "example.com", "x-forwarded-proto": "https", "x-forwarded-for": `8.8.8.8, ${REAL}`, "user-agent": GPT, ...headers }, nextConfig });
    expect(proxy(asked("http://localhost:3000/shop/hello?email=jo@example.com", {}, { basePath: "/shop" }), event)).toBeUndefined();
    proxy(asked("http://localhost:3000/robots.txt", {}), event);
    proxy(asked("http://localhost:3000/person?email=jo@example.com", { "user-agent": PERSON }), event);
    expect(waiting).toHaveLength(2); await Promise.all(waiting);
    // It runs before the page, so there is no status.
    expect(await counted()).toEqual(["gptbot list /robots.txt 0 1", "gptbot list /shop/hello 0 1"]);
    clean();
  });
});

describe("functions in front of a site", () => {
  it("Cloudflare Worker: hands on the site as it is, and reports each request once", async () => {
    const { default: worker } = await load("cloudflare-worker.js"), real = fetch, waiting: Promise<unknown>[] = [], context = { passThroughOnException: vi.fn(), waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); } };
    vi.stubGlobal("fetch", (to: Request | string, more?: RequestInit) => (to instanceof Request ? Promise.resolve(new Response("the site", { status: 410 })) : real(to, more)));
    const ask = (path: string, ray: string, headers: Record<string, string> = {}) => worker.fetch(new Request(`https://example.com${path}`, { headers: { "user-agent": GPT, "cf-connecting-ip": REAL, "cf-ray": ray, ...headers } }), { FRONDSIGHT_URL: origin, FRONDSIGHT_BOTS_KEY: key }, context) as Promise<Response>;
    const answers = [await ask("/a?email=jo@example.com", "1"), await ask("/a?email=jo@example.com", "1"), await ask("/person?email=jo@example.com", "2", { "user-agent": PERSON })];
    expect([answers.map(answer => answer.status), await answers[2].text(), context.passThroughOnException.mock.calls.length]).toEqual([[410, 410, 410], "the site", 3]);
    expect(waiting).toHaveLength(2); await Promise.all(waiting);
    expect(await counted()).toEqual(["gptbot list /a 410 1"]);
    clean();
  });
  it("Netlify: hands on the site as it is, and is started for bots only", async () => {
    vi.stubGlobal("Netlify", { env: { get: (name: string) => process.env[name] } });
    const { default: run, config } = await load("netlify-edge-function.js"), waiting: Promise<unknown>[] = [];
    const answer = await run(new Request("https://example.com/a?email=jo@example.com", { headers: { "user-agent": GPT } }), { ip: REAL, next: async () => new Response("the site", { status: 203 }), waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); } });
    expect([answer.status, await answer.text()]).toEqual([203, "the site"]); await Promise.all(waiting);
    expect(await counted()).toEqual(["gptbot list /a 203 1"]);
    expect(config).toMatchObject({ path: "/*", onError: "bypass", header: { "netlify-agent-category": "(ai-agent|crawler)" } }); clean();
  });
});

describe("requests that switch something on", () => {
  it("Cloudflare sends what we read, to where we are", async () => {
    const job = JSON.parse(read("cloudflare-logpush.json")), to = new URL(job.destination_conf), now = new Date().toISOString();
    expect([to.href.split("?")[0], to.searchParams.get("header_Authorization")]).toEqual(["https://analytics.example.com/api/v1/crawls", "Bearer fs_..."]);
    const values: Record<string, unknown> = { ClientIP: REAL, ClientRequestHost: "example.com", ClientRequestMethod: "GET", ClientRequestPath: "/a", ClientRequestSource: "eyeball", ClientRequestUserAgent: GPT, EdgeResponseStatus: 404, EdgeStartTimestamp: now, RayID: "1" };
    const names = job.output_options.field_names as string[];
    expect([...names].sort()).toEqual(Object.keys(values).sort());
    // Each one is of use: without it, something is missing in what we count.
    const count = async (left: string[]) => { await sql("delete from frondsight.crawl_ids"); await takeVisits((await siteById("s1"))!, Buffer.from(JSON.stringify(Object.fromEntries(left.map(name => [name, values[name]])))), { most: 100_000 }); const rows = await counted(); await sql("delete from frondsight.crawls"); return rows.join(); };
    expect(await count(names)).toBe("gptbot list /a 404 1");
    for (const name of names.filter(name => !["ClientRequestMethod", "ClientRequestSource", "RayID"].includes(name))) expect(await count(names.filter(one => one !== name)), name).not.toBe("gptbot list /a 404 1");
  });
  it("Vercel sends what we read, to where we are", () => {
    const drain = JSON.parse(read("vercel-drain.json"));
    expect(drain).toMatchObject({ projects: "some", schemas: { log: { version: "v1" } }, delivery: { type: "http", endpoint: "https://analytics.example.com/api/v1/crawls", encoding: "ndjson", headers: { Authorization: "Bearer fs_..." } } });
  });
});

describe("a log", () => {
  const run = promisify(execFile), line = (path: string, agent = GPT, ip = REAL) => `${ip} - - [${new Date().toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1/$2/$3:$4 +0000")}] "GET ${path} HTTP/1.1" 200 12 "-" "${agent}"\n`;
  /** One run of the script, the way cron starts it. */
  const sent = async (log: string, site = "https://example.com", more: Record<string, string> = {}) => {
    const state = join(log, "..", "state"), program = join(FOLDER, "send-log.sh");
    const { stdout, stderr } = await run("sh", [program, log, ...(site ? [site] : [])], { env: { ...process.env, FRONDSIGHT_URL: origin, FRONDSIGHT_BOTS_KEY: key, FRONDSIGHT_STATE: state, ...more } }).catch(error => error as { stdout: string; stderr: string });
    return `${stdout}${stderr}`;
  };
  const logIn = (text = "") => join(folder({ "access.log": text }), "access.log");

  it("goes out once, with the lines of bots and no other", async () => {
    const log = logIn(line("/a") + line("/person?email=jo@example.com", PERSON) + line("/b"));
    expect(await sent(log)).toBe(""); expect(await sent(log)).toBe("");
    expect(heard).toHaveLength(1); expect(heard[0].url).toBe("/api/v1/crawls?site=https://example.com"); clean();
    appendFileSync(log, line("/c") + line("/half").slice(0, 40)); await sent(log);
    appendFileSync(log, line("/half").slice(40)); await sent(log);
    expect(await counted()).toEqual(["/a", "/b", "/c", "/half"].map(path => `gptbot list ${path} 200 1`));
    // Nobody but its owner can read what it remembers, among it the key.
    for (const name of readdirSync(join(log, "../state"))) expect(statSync(join(log, "../state", name)).mode & 0o077, name).toBe(0);
  });
  it("begins again when the log was renamed or emptied", async () => {
    const log = logIn(line("/a") + line("/b"));
    await sent(log); renameSync(log, `${log}.1`); writeFileSync(log, line("/c")); await sent(log);
    truncateSync(log); await sent(log); appendFileSync(log, line("/d")); await sent(log);
    expect(await counted()).toEqual(["/a", "/b", "/c", "/d"].map(path => `gptbot list ${path} 200 1`));
  });
  it("keeps its place while we are away, and says so once", async () => {
    const log = logIn(line("/a"));
    away = 503; expect(await sent(log)).toMatch(/answered with 503/); expect(await sent(log)).toBe("");
    appendFileSync(log, line("/b")); away = 0; expect(await sent(log)).toBe("");
    expect(await counted()).toEqual(["gptbot list /a 200 1", "gptbot list /b 200 1"]);
    expect(await sent(log, undefined, { FRONDSIGHT_BOTS_KEY: "fs_write_wrong" })).toBe("");
    appendFileSync(log, line("/c")); expect(await sent(log, undefined, { FRONDSIGHT_BOTS_KEY: "fs_write_wrong" })).toMatch(/answered with 401/);
  });
  it("can be one of JSON that names the site, as Nginx and Caddy write it", async () => {
    const now = new Date().toISOString(), nginx = (path: string, ua: string, more = {}) => `${JSON.stringify({ url: `https://example.com${path}`, method: "GET", ua, ip: REAL, status: 200, time: now, signature: "", signatureInput: "", signatureAgent: "", ...more })}\n`;
    const caddy = (uri: string, ua: string) => `${JSON.stringify({ ts: Date.now() / 1_000, request: { client_ip: REAL, method: "GET", host: "example.com", uri, tls: {}, headers: { "User-Agent": [ua], Referer: ["https://bot.example"] } }, status: 404 })}\n`;
    const log = logIn(nginx("/n", GPT) + nginx("/person?email=jo@example.com", PERSON) + nginx("/signed", PERSON, { signatureAgent: '"https://chatgpt.com"', signature: "sig1=:AAAA:", signatureInput: 'sig1=("@authority")' }) + caddy("/c", GPT) + caddy("/person?email=jo@example.com", PERSON));
    expect(await sent(log, "")).toBe("");
    expect(heard[0].body.trim().split("\n")).toHaveLength(3); expect(heard[0].url).toBe("/api/v1/crawls");
    expect(await counted()).toEqual(["gptbot list /c 404 1", "gptbot list /n 200 1"]);
    expect(heard[0].body).not.toContain("jo@example");
  });
  it("is what our file makes Nginx write", { skip: !has("nginx") }, async () => {
    const port = await free(), dir = folder({});
    writeFileSync(join(dir, "nginx.conf"), `daemon off; pid ${dir}/pid; error_log ${dir}/error.log;\nevents {}\nhttp {\n${["client_body", "proxy", "fastcgi", "uwsgi", "scgi"].map(name => `${name}_temp_path ${dir}/${name};`).join(" ")}\n${read("nginx.conf")}\nserver { listen 127.0.0.1:${port}; access_log ${dir}/access.log frondsight if=$frondsight_log; location / { return 404; } }\n}`);
    const nginx = spawn("nginx", ["-p", dir, "-e", join(dir, "error.log"), "-c", join(dir, "nginx.conf")], { stdio: "ignore" });
    undo.push(() => new Promise<void>(done => { nginx.once("exit", () => done()); nginx.kill("SIGTERM"); }));
    await listening(port);
    await visit(port, "/a?email=jo@example.com", { "user-agent": `${GPT} "odd\\" ü` }); await visit(port, "/person", { "user-agent": PERSON });
    await visit(port, "/signed", { "user-agent": PERSON, "signature-agent": '"https://chatgpt.com"' });
    // Nginx answers first and writes its line after that.
    const log = join(dir, "access.log"), lines = () => readFileSync(log, "utf8").trim().split("\n"); await vi.waitFor(() => expect(lines()).toHaveLength(2), 10_000);
    const found = lines().map(text => JSON.parse(text));
    expect(found).toMatchObject([{ url: "http://example.com/a", method: "GET", ip: "127.0.0.1", status: 404 }, { url: "http://example.com/signed", signatureAgent: '"https://chatgpt.com"' }]);
    expect(await sent(log, "")).toBe(""); expect(await counted()).toEqual(["gptbot failed /a 404 1"]);
  });
});

/** A port that nobody has, and the moment when somebody answers on it. */
const free = () => new Promise<number>(resolve => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)); }); });
const listening = (port: number) => vi.waitFor(() => visit(port, "/up", { "user-agent": PERSON }), { timeout: 10_000, interval: 50 });

describe("PHP", { skip: !has("php") }, () => {
  it("reports after the page, also when the page breaks off", async () => {
    const port = await free(), dir = folder({ "index.php": `<?php\ndefine('FRONDSIGHT_URL', '${origin}');\ndefine('FRONDSIGHT_BOTS_KEY', '${key}');\nrequire __DIR__ . '/frondsight-bots.php';\nif (strpos($_SERVER['REQUEST_URI'], '/gone') === 0) { http_response_code(410); die('gone'); }\necho 'ok';` });
    copyFileSync(`${FOLDER}php.php`, join(dir, "frondsight-bots.php"));
    const php = spawn("php", ["-d", "variables_order=EGPCS", "-S", `127.0.0.1:${port}`, "index.php"], { cwd: dir, stdio: "ignore" });
    undo.push(() => new Promise<void>(done => { php.once("exit", () => done()); php.kill("SIGTERM"); }));
    await listening(port);
    expect([await visit(port, "/a?email=jo@example.com"), await visit(port, "/gone/x"), await visit(port, "/person?email=jo@example.com", { "user-agent": PERSON })]).toEqual([200, 410, 200]);
    await arrived(2);
    expect(await counted()).toEqual(["gptbot failed /a 200 1", "gptbot failed /gone/x 410 1"]); clean();
  });
  it("is written so that PHP can read it, for WordPress as well", () => {
    for (const name of readdirSync(FOLDER).filter(name => name.endsWith(".php"))) expect(execFileSync("php", ["-l", FOLDER + name]).toString(), name).toMatch(/^No syntax errors/);
  });
});

it("leaves nothing behind in the folder of the files", () => { expect(readdirSync(FOLDER).filter(name => /state|\.log$/.test(name) || !existsSync(FOLDER + name))).toEqual([]); });
