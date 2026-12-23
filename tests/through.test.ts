import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { transformSync } from "esbuild";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSite, reset } from "./helpers.ts";
import { POST as direct } from "../app/api/e/route.ts";
import { POST } from "../app/p/[key]/e/route.ts";
import { sql } from "../lib/core/db.ts";
import { PATH_GUIDES, pathTag } from "../lib/through/guides.ts";
import { passed, pathKey, siteOfKey } from "../lib/through/path.ts";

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

/** Our side, with everything that arrives there. */
const arrived: { url: string; headers: Headers }[] = [];
async function us(url: string, init: RequestInit = {}) {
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
  netlify: (code, request, file) => code.default(request, { params: { file }, ip: "203.0.113.9" }),
  vercel: (code, request) => code[request.method](request),
  nuxt: (code, request, file) => code.default({ request, file }),
  svelte: (code, request, file) => code[request.method]({ request, params: { file }, getClientAddress: () => "203.0.113.9" }),
  astro: (code, request, file) => code[request.method]({ request, params: { file }, clientAddress: "203.0.113.9" }),
  router: (code, request, file) => code[request.method === "GET" ? "loader" : "action"]({ request, params: { file } }),
};

describe("the texts to copy", () => {
  beforeEach(() => { arrived.length = 0; vi.stubGlobal("fetch", us); vi.stubGlobal("defineEventHandler", (work: unknown) => work); vi.stubGlobal("toWebRequest", (event: any) => event.request); vi.stubGlobal("getRouterParam", (event: any) => event.file); vi.stubGlobal("getRequestIP", () => "203.0.113.9"); });

  it.each(Object.keys(CALLS))("pass on the script and a visit, and nothing that is private: %s", async key => {
    const guide = PATH_GUIDES.find(item => item.key === key)!, { code } = transformSync(guide.code(TARGET()), { loader: guide.language as "ts", format: "esm" });
    const module = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`${code}\n// ${key}`).toString("base64")}`), ask = (path: string, init?: RequestInit) => CALLS[key](module, new Request(`https://www.example.com${path}`, init), path.split("/").pop()!);
    const script = await ask(guide.src); expect(script.status).toBe(200); expect(await script.text()).toBe("script()"); expect(script.headers.get("content-type")).toMatch(/javascript/); expect(script.headers.get("set-cookie")).toBeNull();
    expect((await ask(guide.api, VISIT)).status).toBe(202); expect((await ask(guide.api.replace(/e$/, "other"))).status).toBe(404); expect(arrived).toHaveLength(2);
    expect(Object.fromEntries(arrived[1].headers)).toMatchObject({ "user-agent": UA, "x-frondsight-address": "203.0.113.9" }); for (const name of ["cookie", "authorization"]) expect(arrived[1].headers.get(name)).toBeNull();
    expect(passed("s1")).toMatchObject({ hidden: false }); expect(await sql("select path from frondsight.events")).toEqual([{ path: "/pricing" }]);
  });

  it("have a text for every other server as well, with the tag that belongs to it", () => {
    for (const guide of PATH_GUIDES) {
      const code = guide.code(TARGET()), tag = pathTag(guide, "s1"); expect(code, guide.key).toContain(TARGET().split("/p/")[1]); expect(code.toLowerCase(), guide.key).toContain("x-frondsight-address"); expect(code, guide.key).not.toMatch(/\$\{|\[object|"undefined"/);
      expect(tag).toContain(`src="${guide.src}"`); expect(tag).toContain(`data-api="${guide.api}"`); expect(tag).toContain('data-site="s1"');
    }
    expect(new Set(PATH_GUIDES.map(guide => guide.key)).size).toBe(PATH_GUIDES.length);
    const express = PATH_GUIDES.find(guide => guide.key === "node")!; expect(() => new Function("app", "express", express.code(TARGET()))).not.toThrow();
  });
});

const php = await promisify(execFile)("php", ["-m"]).then(({ stdout }) => /^curl$/m.test(stdout), () => false);
describe.runIf(php)("the text for PHP, in PHP", () => {
  let target: Server | undefined, child: ChildProcess | undefined;
  afterAll(() => { target?.close(); child?.kill(); });
  it("passes on the script and a visit", async () => {
    const seen: { url: string; headers: Record<string, unknown>; text: string }[] = [];
    target = createServer(async (request, response) => { let text = ""; for await (const part of request) text += part; seen.push({ url: request.url!, headers: request.headers, text }); response.writeHead(request.method === "POST" ? 202 : 200).end(request.method === "POST" ? "" : "script()"); });
    await new Promise<void>(done => target!.listen(0, "127.0.0.1", done)); const { port } = target.address() as { port: number }, at = port > 40_000 ? port - 7_919 : port + 7_919;
    const folder = await mkdtemp(join(tmpdir(), "through-")); await writeFile(join(folder, "stats.php"), PATH_GUIDES.find(guide => guide.key === "php")!.code(`http://127.0.0.1:${port}/p/${pathKey("s1")}`));
    child = spawn("php", ["-S", `127.0.0.1:${at}`, "-t", folder], { stdio: "ignore", env: { ...process.env, PHP_CLI_SERVER_WORKERS: "1" } }); const url = `http://127.0.0.1:${at}/stats.php`;
    let script: Response | undefined; for (let i = 0; i < 50 && !script; i++) script = await fetch(url).catch(() => new Promise<undefined>(wait => setTimeout(wait, 100, undefined)));
    expect(script!.status).toBe(200); expect(script!.headers.get("content-type")).toMatch(/javascript/); expect(await script!.text()).toBe("script()");
    expect((await fetch(url, VISIT)).status).toBe(202); expect(seen.at(-1)).toMatchObject({ url: `/p/${pathKey("s1")}/e`, text: VISIT.body, headers: { "user-agent": UA, "x-frondsight-address": "127.0.0.1" } }); expect(seen.at(-1)!.headers).not.toHaveProperty("cookie"); expect(seen.at(-1)!.headers).not.toHaveProperty("authorization");
  });
});
