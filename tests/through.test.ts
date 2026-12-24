import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildSync, transformSync } from "esbuild";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSite, reset } from "./helpers.ts";
import { POST as direct } from "../app/api/e/route.ts";
import { POST } from "../app/p/[key]/e/route.ts";
import { sql } from "../lib/core/db.ts";
import { PATH_ADVICE, PATH_CHOICES, PATH_GUIDES, pathTag } from "../lib/through/guides.ts";
import { passed, pathKey, siteOfKey, TRIAL, TRIAL_BROWSER } from "../lib/through/path.ts";
import { siteAddress, tryPath } from "../lib/through/try.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const body = (path = "/", site = "s1", more = {}) => JSON.stringify({ s: site, n: "$pageview", u: `https://www.example.com${path}`, tz: "Europe/Stockholm", ...more });
const send = (key: string, headers: Record<string, string>, text = body()) => POST(new Request(`https://analytics.example.com/p/${key}/e`, { method: "POST", body: text, headers: { "user-agent": UA, "x-forwarded-for": "198.51.100.1", ...headers } }), { params: Promise.resolve({ key }) });
const visitors = async () => (await sql<{ visitor_id: string; country: string | null }>("select distinct visitor_id, country from frondsight.sessions order by country nulls last"));
beforeEach(async () => { await reset(); delete (globalThis as any).__frondsightPassed; await makeSite("s1"); });
afterEach(() => vi.unstubAllGlobals());

describe("the key of a path", () => {
  it("is good for one site, and not when a letter of it is another one", () => {
    const key = pathKey("s1"); expect(key).toMatch(/^s1\.[\w-]{22}$/); expect(siteOfKey(key)).toBe("s1"); expect(siteOfKey(pathKey("shop.x"))).toBe("shop.x");
    for (const wrong of [key.slice(0, -1), `${key}a`, key.replace("s1", "s2"), key.replace(/.$/, last => (last === "a" ? "b" : "a")), "s1.", ".", "", "s1", `s1.${"é".repeat(22)}`, "x".repeat(10_000)]) expect(siteOfKey(wrong), wrong.slice(0, 40)).toBeNull();
  });
});

describe("a visit that a site passes on", () => {
  it("belongs to whom the server says, and not to the server", async () => {
    for (const address of ["203.0.113.7", "203.0.113.7", "2001:db8:1::5"]) expect((await send(pathKey("s1"), { "x-frondsight-address": address })).status).toBe(202);
    expect(await visitors()).toHaveLength(2); expect(passed("s1")).toMatchObject({ hidden: false });
  });

  it("is counted without an address too, with the country of its clock, and the page says so", async () => {
    // One without the header, one with something else in it, and one with the address inside of a data center.
    for (const headers of [{}, { "x-frondsight-address": "unknown" }, { "x-frondsight-address": "10.0.0.4" }]) expect((await send(pathKey("s1"), headers as Record<string, string>)).status).toBe(202);
    expect((await visitors()).map(row => row.country)).toEqual(["SE"]); expect(passed("s1")).toMatchObject({ hidden: true });
  });

  it("is turned away with a wrong key, or when it is for another site", async () => {
    await makeSite("s2"); for (const answer of [await send("s1.wrong", {}), await send(pathKey("s2"), {}), await send(pathKey("s1"), {}, body("/", "s2")), await send(pathKey("s1"), {}, "null"), await send(pathKey("s1"), {}, "no json")]) { expect(answer.status).toBe(404); expect(answer.headers.get("x-frondsight")).toBe("wrong-key"); }
    expect(await visitors()).toEqual([]); expect(passed("s1")).toBeNull();
  });

  it("may be sent from another address of the site, whose pages can read what became of it", async () => {
    for (const answer of [await send(pathKey("s1"), {}), await send("s1.wrong", {}), await send(pathKey("s1"), {}, "x".repeat(20_000))]) {
      expect(answer.headers.get("access-control-allow-origin")).toBe("*"); expect(answer.headers.get("access-control-expose-headers")).toBe("x-frondsight, x-frondsight-why"); expect(answer.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });

  it("is believed only here: nobody can say at the open door who they are", async () => {
    for (const address of ["203.0.113.7", "203.0.113.8"]) await direct(new Request("https://analytics.example.com/api/e", { method: "POST", body: body(), headers: { "user-agent": UA, "x-forwarded-for": "198.51.100.1", "x-frondsight-address": address } }));
    expect(await visitors()).toHaveLength(1);
  });
});

describe("a visit that only tries the way", () => {
  const trial = (headers: Record<string, string> = {}, text = JSON.stringify({ s: "s1", n: TRIAL }), key = pathKey("s1")) => send(key, { "user-agent": TRIAL_BROWSER, "x-frondsight-address": "203.0.113.7", ...headers }, text).then(answer => answer.status);
  it("says with its status what arrived and what did not, and is counted nowhere", async () => {
    expect(await trial()).toBe(202);
    expect(await trial({}, undefined, "s1.old")).toBe(410); expect(await trial({}, "")).toBe(411); expect(await trial({ "user-agent": "node" })).toBe(406);
    for (const address of ["", "unknown", "10.0.0.4", "172.64.1.1"]) expect(await trial({ "x-frondsight-address": address }), address).toBe(428);
    for (const name of ["cookie", "authorization"]) expect(await trial({ [name]: "a=b" })).toBe(431);
    expect(await sql("select from frondsight.events")).toEqual([]); expect(passed("s1")).toBeNull();
  });
  it("opens nothing: it is held to the key, the site and the size like every other one", async () => {
    await makeSite("s2"); expect((await send("s1.old", {}, JSON.stringify({ s: "s1", n: TRIAL }))).status).toBe(404); expect(await trial({}, "x".repeat(20_000))).toBe(413);
    // Whoever is no trial, and only calls its event like that, gets nowhere with it.
    expect((await send(pathKey("s1"), {}, JSON.stringify({ s: "s1", n: TRIAL }))).status).toBe(406); expect(await sql("select from frondsight.events")).toEqual([]);
  });
});

/** Our side, with everything that arrives there. */
const arrived: { url: string; headers: Headers }[] = [];
/** What our side does instead, when it is not well. */
let instead: (() => Promise<Response>) | undefined;
async function us(url: string, init: RequestInit = {}) {
  expect(init.signal, "a time after which it gives up").toBeInstanceOf(AbortSignal); if (instead) return instead();
  const request = new Request(url, init); arrived.push({ url, headers: request.headers });
  const [, key, file] = new URL(url).pathname.match(/^\/p\/([^/]+)\/(.+)$/)!;
  return file === "f.js" ? new Response("script()", { headers: { "content-type": "application/javascript", "set-cookie": "a=b" } }) : POST(new Request(url, init), { params: Promise.resolve({ key }) });
}
const TARGET = () => `https://analytics.example.com/p/${pathKey("s1")}`;
const VISIT = { method: "POST", body: body("/pricing"), headers: { "user-agent": UA, "content-type": "text/plain", cookie: "session=secret", authorization: "Bearer secret", "x-forwarded-for": "203.0.113.9, 198.51.100.4", "cf-connecting-ip": "203.0.113.9" } };
/** Who asks the text of each of them, the way their platform does it. */
const CALLS: Record<string, (code: Record<string, any>, request: Request, file: string) => Promise<Response>> = {
  next: (code, request, file) => code[request.method](request, { params: Promise.resolve({ file }) }),
  cloudflare: (code, request) => code.default.fetch(request),
  pages: (code, request, file) => code.onRequest({ request, params: { file } }),
  netlify: (code, request, file) => code.default(request, { params: { file }, ip: "203.0.113.9" }),
  vercel: (code, request) => code[request.method](request),
  nuxt: (code, request, file) => code.default({ request, file }),
  svelte: (code, request, file) => code[request.method]({ request, params: { file }, getClientAddress: () => "203.0.113.9" }),
  astro: (code, request, file) => code[request.method]({ request, params: { file }, clientAddress: "203.0.113.9" }),
  router: (code, request, file) => code[request.method === "GET" ? "loader" : "action"]({ request, params: { file } }),
};

describe("the texts to copy", () => {
  beforeEach(() => { arrived.length = 0; instead = undefined; vi.stubGlobal("fetch", us); vi.stubGlobal("defineEventHandler", (work: unknown) => work); vi.stubGlobal("toWebRequest", (event: any) => event.request); vi.stubGlobal("getRouterParam", (event: any) => event.file); vi.stubGlobal("getRequestIP", () => "203.0.113.9"); });

  it.each(Object.keys(CALLS))("pass on the script and a visit, and nothing that is private: %s", async key => {
    const guide = PATH_GUIDES.find(item => item.key === key)!, { code } = transformSync(guide.code(TARGET()), { loader: guide.language as "ts", format: "esm" });
    const module = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`${code}\n// ${key}`).toString("base64")}`), ask = (path: string, init?: RequestInit) => CALLS[key](module, new Request(`https://www.example.com${path}`, init), path.split("/").pop()!);
    const script = await ask(guide.src); expect(script.status).toBe(200); expect(await script.text()).toBe("script()"); expect(script.headers.get("content-type")).toMatch(/javascript/); expect(script.headers.get("cache-control")).toBe("public, max-age=3600"); expect(script.headers.get("set-cookie")).toBeNull();
    const visit = await ask(guide.api, VISIT); expect(visit.status).toBe(202); expect(await visit.text()).toBe(""); expect(visit.headers.get("cache-control")).toBe("no-store"); if (guide.src !== guide.api) expect((await ask(guide.api.replace(/e$/, "other"))).status).toBe(404); expect(arrived).toHaveLength(2);
    expect(Object.fromEntries(arrived[1].headers)).toMatchObject({ "user-agent": UA, "x-frondsight-address": "203.0.113.9" }); for (const name of ["cookie", "authorization"]) expect(arrived[1].headers.get(name)).toBeNull();
    expect(passed("s1")).toMatchObject({ hidden: false }); expect(await sql("select path from frondsight.events")).toEqual([{ path: "/pricing" }]);
    // When we are away or broken, their site goes on, and no browser keeps that for an hour.
    instead = () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")); for (const answer of [await ask(guide.src), await ask(guide.api, VISIT)]) { expect(answer.status).toBe(502); expect(answer.headers.get("cache-control")).toBe("no-store"); }
    instead = async () => new Response("<h1>broken</h1>", { status: 500, headers: { "content-type": "text/html" } }); const broken = await ask(guide.src); expect(broken.status).toBe(500); expect(await broken.text()).toBe(""); expect(broken.headers.get("cache-control")).toBe("no-store");
  });

  it("have a text for every other server as well, with the tag that belongs to it", () => {
    for (const guide of PATH_GUIDES) {
      const code = guide.code(TARGET()), tag = pathTag(guide, "s1"); expect(code + (guide.also?.code ?? ""), guide.key).not.toMatch(/example\.com\/p\/undefined|\t/); expect(code, guide.key).toContain(TARGET().split("/p/")[1]); expect(code.toLowerCase(), guide.key).toContain("x-frondsight-address"); expect(code, guide.key).not.toMatch(/\$\{|\[object|"undefined"/);
      expect(tag).toContain(`src="${guide.src}"`); expect(tag).toContain(`data-api="${guide.api}"`); expect(tag).toContain('data-site="s1"');
    }
    expect(new Set(PATH_GUIDES.map(guide => guide.key)).size).toBe(PATH_GUIDES.length);
    for (const key of ["node", "firebase"]) expect(() => new Function("app", "express", "require", "exports", PATH_GUIDES.find(guide => guide.key === key)!.code(TARGET())), key).not.toThrow();
    // Every one of them says what it ran in, and every kind of server that people ask for can be chosen.
    for (const guide of PATH_GUIDES) if (guide.key !== "other") expect(guide.tried, guide.key).toMatch(/^Tried with .+\.$/);
    expect(PATH_CHOICES.map(({ label }) => label)).toEqual(expect.arrayContaining(["Django", "DigitalOcean", "FastAPI", "Firebase Hosting", "Flask", "Laravel", "Ruby on Rails", "Vue.js, GitHub Pages, or a site of files only"])); expect(PATH_CHOICES.at(-1)?.label).toBe("Something else"); expect(new Set(PATH_CHOICES.map(({ value }) => value)).size).toBe(PATH_GUIDES.length + PATH_ADVICE.length);
  });
});

/** A server that stands in for ours, or for that of a customer. It writes down what arrives. */
interface Arrived { method: string; url: string; headers: Record<string, unknown>; text: string }
const servers: Server[] = [];
async function serverOf(answer: (asked: Arrived) => { status: number; headers?: Record<string, string>; text?: string } | null) {
  const seen: Arrived[] = [], server = createServer(async (request, response) => { let text = ""; for await (const part of request) text += part; const asked = { method: request.method!, url: request.url!, headers: request.headers, text }, said = answer(asked); seen.push(asked); if (said) response.writeHead(said.status, said.headers).end(said.text); });
  servers.push(server); await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); return { seen, server, port: (server.address() as { port: number }).port };
}
afterAll(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } });
const standIn = () => serverOf(({ method }) => (method === "POST" ? { status: 202 } : { status: 200, headers: { "set-cookie": "a=b" }, text: "script()" }));
const has = (command: string, args: string[], sure = /./) => promisify(execFile)(command, args).then(({ stdout, stderr }) => sure.test(stdout + stderr), () => false);
const [php, python, ruby, nginx] = await Promise.all([has("php", ["-m"], /^curl$/m), has("python3", ["--version"]), has("ruby", ["--version"]), has("nginx", ["-v"])]);
const textOf = (key: string, port: number) => PATH_GUIDES.find(guide => guide.key === key)!.code(`http://127.0.0.1:${port}/p/${pathKey("s1")}`);
/** What our side has to get, and nothing else of the visitor. */
const isRight = (visit: Arrived, address: string) => { expect(visit).toMatchObject({ method: "POST", url: `/p/${pathKey("s1")}/e`, text: VISIT.body, headers: { "user-agent": UA, "x-frondsight-address": address } }); expect(visit.headers).not.toHaveProperty("cookie"); expect(visit.headers).not.toHaveProperty("authorization"); };

describe.runIf(php)("the text for PHP, in PHP", () => {
  let child: ChildProcess | undefined;
  afterAll(() => { child?.kill(); });
  /** Starts it at a port that was free a moment ago, and at another one when somebody else was faster. It says itself when it is ready. */
  async function start(folder: string): Promise<string> {
    for (;;) {
      const free = await serverOf(() => null); await new Promise(done => free.server.close(done));
      const next = child = spawn("php", ["-S", `127.0.0.1:${free.port}`, "-t", folder], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PHP_CLI_SERVER_WORKERS: "1" } });
      if (await new Promise<boolean>(done => { next.stderr!.on("data", part => { if (/ started/.test(String(part))) done(true); }); next.once("exit", () => done(false)); })) return `http://127.0.0.1:${free.port}`;
    }
  }
  it("passes on the script and a visit", async () => {
    const { seen, server, port } = await standIn(), folder = await mkdtemp(join(tmpdir(), "through-")); await writeFile(join(folder, "stats.php"), textOf("php", port));
    const url = `${await start(folder)}/stats.php`, script = await fetch(url);
    expect(script.status).toBe(200); expect(script.headers.get("content-type")).toMatch(/javascript/); expect(script.headers.get("cache-control")).toBe("public, max-age=3600"); expect(script.headers.get("set-cookie")).toBeNull(); expect(await script.text()).toBe("script()");
    expect((await fetch(url, VISIT)).status).toBe(202); isRight(seen.at(-1)!, "203.0.113.9"); const { "x-forwarded-for": _, ...plain } = VISIT.headers; expect((await fetch(url, { ...VISIT, headers: plain })).status).toBe(202); isRight(seen.at(-1)!, "127.0.0.1");
    server.closeAllConnections(); await new Promise(done => server.close(done)); const away = await fetch(url); expect(away.status).toBe(502); expect(away.headers.get("cache-control")).toBe("no-store"); expect(await away.text()).toBe("");
  });
  it("is PHP in Laravel as well", async () => { const file = join(await mkdtemp(join(tmpdir(), "through-")), "frondsight.php"); await writeFile(file, textOf("laravel", 1)); expect((await promisify(execFile)("php", ["-l", file])).stdout).toContain("No syntax errors"); });
});

/** The parts of each framework that its text touches, to call it with a script, a visit, an address that is none, and a visit while we are away. */
const FRAMES = `import json, sys, types
key, code, address, away = sys.argv[1:]
fake = lambda name, **parts: sys.modules.__setitem__(name, types.SimpleNamespace(**parts))
class Headers(dict):
    def get(self, name, otherwise=None): return dict.get(self, name.lower(), otherwise)
class Asked:
    def __init__(self, method, body, given): self.method, self.body, self.headers, self.META, self.client = method, body, Headers(given), {"REMOTE_ADDR": "127.0.0.1"}, types.SimpleNamespace(host="127.0.0.1"); self.access_route = [part.strip() for part in given["x-forwarded-for"].split(",")] if "x-forwarded-for" in given else ["127.0.0.1"]
    def get_data(self): return self.body
class Answer:
    def __init__(self, content=b"", status_code=200, headers=None, status=None): self.all = (content, status or status_code, headers or {})
now = types.SimpleNamespace()
class Current:
    def __getattr__(self, name): return getattr(now.asked, name)
views, app = [], types.SimpleNamespace(); app.route = app.api_route = lambda *path, **more: lambda view: views.append(view) or view
fake("flask", request=Current()); fake("fastapi", Depends=lambda f: f, Request=Asked, Response=Answer)
for name in ("django", "django.views", "django.views.decorators"): fake(name)
fake("django.http", HttpResponse=Answer); fake("django.views.decorators.csrf", csrf_exempt=lambda view: view)
def ask(code, method, file, body, given):
    scope = {"app": app}; exec(compile(code, key, "exec"), scope); now.asked = Asked(method, body, given); view = scope["stats"] if key == "django" else views[-1]
    answer = view(file) if key == "flask" else view(file, now.asked, body if method == "POST" else None) if key == "fastapi" else view(now.asked, file)
    content, status, headers = answer.all if isinstance(answer, Answer) else (*answer, {})[:3]
    return [content.decode() if isinstance(content, bytes) else content, status, dict(headers)]
visit = json.loads(sys.stdin.read()); given = visit["headers"]
print(json.dumps([ask(code, "GET", "f.js", b"", {}), ask(code, "POST", "e", visit["body"].encode(), given), ask(code, "GET", "other", b"", {}), ask(code.replace(address, away), "GET", "f.js", b"", {}), ask(code.replace(address, away), "POST", "e", visit["body"].encode(), given)]))`;
describe.runIf(python)("the texts for Python, in Python", () => {
  it.each(["django", "fastapi", "flask"])("pass on the script and a visit, and go on without us: %s", async key => {
    const { seen, port } = await standIn(), address = `http://127.0.0.1:${port}/`, child = spawn("python3", ["-I", "-c", FRAMES, key, textOf(key, port), address, "http://127.0.0.1:1/"], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, NO_PROXY: "127.0.0.1" } }); child.stdin!.end(JSON.stringify({ body: VISIT.body, headers: VISIT.headers }));
    let said = ""; for await (const part of child.stdout!) said += part; const [script, visit, other, ...away] = JSON.parse(said) as [string, number, Record<string, string>][];
    expect(script).toEqual(["script()", 200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=3600" }]); expect(visit).toEqual(["", 202, { "Content-Type": "text/plain", "Cache-Control": "no-store" }]); expect(other[1]).toBe(404); expect(seen).toHaveLength(2); isRight(seen[1], "203.0.113.9");
    for (const answer of away) expect(answer).toEqual(["", 502, { "Content-Type": "text/plain", "Cache-Control": "no-store" }]);
  });
});

describe.runIf(ruby)("the text for Rails, in Ruby", () => {
  it("passes on the script and a visit, and goes on without us", async () => {
    const { seen, port } = await standIn(), text = textOf("rails", port), frame = `require "json"\nmodule ActionController; class API; attr_accessor :request, :params, :response, :said; def render(body:, status:, content_type:) = (self.said = [status, body, content_type]); def head(status) = (self.said = [status]); end; end
Asked = Struct.new(:method, :raw_post, :user_agent, :remote_ip) { def post? = method == "POST"; def get? = method == "GET" }\nclass Kept < Hash; def set_header(name, value) = (self[name] = value); end
def ask(method, file, body) = (it = FrondsightController.new; it.request = Asked.new(method, body, ${JSON.stringify(UA)}, "203.0.113.9"); it.params = { file: file }; it.response = Kept.new; it.stats; [it.said, it.response])
${text}\nputs JSON.dump([ask("GET", "f.js", ""), ask("POST", "e", ARGV[0])]); FrondsightController.send(:remove_const, :ADDRESS); FrondsightController::ADDRESS = "http://127.0.0.1:1/p/x"; puts JSON.dump(ask("GET", "f.js", ""))`;
    const { stdout } = await promisify(execFile)("ruby", ["-e", frame, VISIT.body], { env: { ...process.env, no_proxy: "127.0.0.1" } }), [[script, visit], away] = stdout.trim().split("\n").map(line => JSON.parse(line));
    expect(script).toEqual([[200, "script()", "text/javascript; charset=utf-8"], { "Cache-Control": "public, max-age=3600" }]); expect(visit).toEqual([[202, "", "text/plain"], { "Cache-Control": "no-store" }]); isRight(seen[1], "203.0.113.9"); expect(away[0]).toEqual(["bad_gateway"]);
  });
});

describe.runIf(nginx)("the text for Nginx", () => {
  it("is one that Nginx takes", async () => {
    const folder = await mkdtemp(join(tmpdir(), "through-")); await writeFile(join(folder, "ca.pem"), await caOf(folder)); await writeFile(join(folder, "nginx.conf"), `pid ${folder}/pid; error_log ${folder}/log; events {} http { access_log off; ${["client_body", "proxy", "fastcgi", "uwsgi", "scgi"].map(name => `${name}_temp_path ${folder}/${name};`).join(" ")} server { listen 127.0.0.1:1; ${PATH_GUIDES.find(guide => guide.key === "nginx")!.code(`https://127.0.0.1/p/${pathKey("s1")}`).replace("/etc/ssl/certs/ca-certificates.crt", `${folder}/ca.pem`)} } }`);
    expect((await promisify(execFile)("nginx", ["-t", "-e", `${folder}/log`, "-c", `${folder}/nginx.conf`])).stderr).toContain("test is successful");
  });
});
/** A certificate of nobody, for a list that has to hold one. */
async function caOf(folder: string) { await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${folder}/key`, "-out", `${folder}/made`, "-subj", "/CN=nobody", "-days", "2"]); return readFile(`${folder}/made`); }

describe("the test of a way", () => {
  const guide = (key: string) => PATH_GUIDES.find(item => item.key === key)!, JS = { status: 200, headers: { "content-type": "text/javascript" }, text: "/* FrondSight */ console.info('[frondsight] here')" };
  /** A site of a customer that answers with the script, and with this to a visit. */
  const site = async (visit: number, script: { status: number; headers?: Record<string, string>; text?: string } | null = JS) => { const made = await serverOf(({ method }) => (method === "GET" ? script : { status: visit, headers: { location: "/login?next=secret" } })); return { ...made, at: `http://127.0.0.1:${made.port}` }; };
  const go = async (at: string, key = "nginx", limit?: number) => tryPath({ id: "s1", hostnames: [] }, guide(key), at, limit);
  it("asks for the script and sends a visit, the way a browser does, and says that it arrives", async () => {
    const { seen, at } = await site(202), tried = await go(`${at}/some/page?token=secret`); expect(tried).toMatchObject({ tone: "success", title: "Visits arrive through your site" });
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["GET /stats/f.js", "POST /stats/e"]); expect(JSON.parse(seen[1].text)).toEqual({ s: "s1", n: "$trial" }); expect(seen[1].headers).toMatchObject({ "user-agent": TRIAL_BROWSER, "content-type": "text/plain;charset=UTF-8", origin: at, cookie: "frondsight_trial=1" });
    expect(tried.steps).toEqual([{ asked: `GET ${at}/stats/f.js`, said: expect.stringMatching(/^200 after [\d,]+ ms$/) }, { asked: `POST ${at}/stats/e`, said: expect.stringMatching(/^202 after [\d,]+ ms$/) }]);
    const php = await site(202); await go(php.at, "php"); expect(php.seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["GET /stats.php", "POST /stats.php"]);
  });
  it("knows the script, also where something took its first line away", async () => {
    const real = buildSync({ entryPoints: [fileURLToPath(new URL("../tracker/tracker.ts", import.meta.url))], bundle: true, minify: true, format: "esm", target: "es2019", write: false }).outputFiles[0].text; expect(real).not.toContain("FrondSight, MIT");
    for (const text of [real, "/* FrondSight, MIT */\n(()=>{})();", "/[?&]frondsight=(ignore|count)\\b/.exec(location.search)"]) expect(await go((await site(202, { ...JS, text })).at)).toMatchObject({ tone: "success" });
  });
  it("names what is wrong with the script, and sends no visit then", async () => {
    for (const [script, title] of [[{ status: 404 }, /^There is nothing at http.*\/stats\/f\.js yet$/], [{ status: 502 }, /gets no answer from FrondSight/], [{ status: 500 }, /answers with an error \(500\)/], [{ status: 403 }, /turned our test away \(403\)/], [{ status: 429 }, /too much to do/], [{ status: 204 }, /answers with 204, and not with the script/], [{ status: 200, text: "<!doctype html><p>[frondsight]" }, /not our script/], [{ status: 200, text: "alert(1)" }, /not our script/],
      [{ ...JS, headers: { "content-type": "text/plain", "x-content-type-options": "nosniff" } }, /no browser runs it/]] as const) { const { at, seen } = await site(202, script), tried = await go(at); expect(tried.title).toMatch(title); expect(tried.tone).not.toBe("success"); expect(tried.text).toBeTruthy(); expect(seen).toHaveLength(1); }
    const login = await serverOf(({ url }) => (url.startsWith("/login") ? { status: 200, text: "<p>Who are you?" } : { status: 302, headers: { location: "/login?next=secret" } })); expect(await go(`http://127.0.0.1:${login.port}`)).toMatchObject({ title: `Your site leads on to http://127.0.0.1:${login.port}/login`, tone: "danger" });
  });
  it("names what is wrong with a visit, from the status that ours gave it", async () => {
    for (const [status, title] of [[410, "Your site sends an old key"], [428, "Visits arrive, but your server does not say who is visiting"], [406, "Visits arrive without the name of the browser"], [411, "Visits arrive empty"], [431, "Visits arrive, and the cookies of your visitors with them"], [404, "The script loads, but visits go nowhere"], [405, "The script loads, but visits are turned away (405)"], [502, "Your server gets no answer from FrondSight"], [429, "There was too much to do just now"], [500, "Your site answers a visit with an error (500)"], [419, "The script loads, but your site turns visits away (419)"], [200, "Something else takes the visits (200)"], [302, "Your site leads on to another address"]] as const) { const tried = await go((await site(status)).at); expect(tried.title).toBe(title); expect(tried.tone).not.toBe("success"); expect(tried.text).toBeTruthy(); }
    const away = await go((await site(302)).at); expect(away.text).toMatch(/^This address leads on to http:\/\/127\.0\.0\.1:\d+\/login\. Leave the two addresses out/); expect(away.steps[1].said).toBe("leads on"); expect((await go((await site(403)).at, "svelte")).text).toContain("set ORIGIN"); expect((await go((await site(428)).at, "nginx")).text).toContain("set_real_ip_from"); expect((await go((await site(428)).at, "django")).text).toContain("X-Forwarded-For");
  });
  it("follows a site to its other address, and says when nobody is there", async () => {
    const real = await site(202), first = await serverOf(({ url }) => ({ status: 301, headers: { location: `${real.at}${url}` } })), tried = await go(`http://127.0.0.1:${first.port}`); expect(tried.tone).toBe("success"); expect(real.seen).toHaveLength(2); expect(first.seen).toHaveLength(1);
    expect(await go((await site(202, null)).at, "nginx", 150)).toMatchObject({ title: "Your site did not answer in time", steps: [{ said: "no answer" }] });
  });
  it("never goes to a place that is not one of the site's", () => {
    expect(siteAddress("www.example.com/pricing", ["example.com"])).toBe("https://www.example.com"); expect(siteAddress(" HTTPS://Example.com ", ["example.com"])).toBe("https://example.com"); expect(siteAddress("anything.example.org", [])).toBe("https://anything.example.org");
    for (const wrong of ["", "   ", "https://", "ftp://example.com", "javascript:alert(1)", "a b"]) expect(() => siteAddress(wrong, []), wrong).toThrow("Write the address of your site"); for (const other of ["example.org", "notexample.com", "example.com.evil.org", "127.0.0.1", "https://example.com@evil.org"]) expect(() => siteAddress(other, ["example.com"]), other).toThrow("is not a domain of this site");
  });
});
