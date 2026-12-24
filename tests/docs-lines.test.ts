/** Whoever copies a request from a page of the API gets an answer. Every line for a terminal and every one in JavaScript is run here, against the real addresses. */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { noteFor, odd } from "./docs-fits.ts";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { createKey } from "../lib/auth/keys.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { CHANGES } from "../lib/docs/changing.ts";
import { PLACE_CHANGES, PLACES } from "../lib/docs/workspace.ts";
import examples from "../lib/docs/examples.json" with { type: "json" };
import { parse } from "../lib/docs/markdown.ts";
import { openapi } from "../lib/docs/openapi.ts";
import { library } from "../lib/docs/read.ts";
import { referenceSheets } from "../lib/docs/reference.ts";
import { TAKES } from "../lib/docs/sending.ts";
import { settle } from "../lib/reports/args.ts";
import { askedIn } from "../lib/reports/asked.ts";
import { everyChange, everyReport } from "../lib/reports/all.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { siteChanges } from "../lib/reports/sites.ts";
import { ids, prepared } from "../scripts/api-docs.ts";
import { GET as describeAll } from "../app/api/v1/openapi.json/route.ts";
import { POST as change } from "../app/api/v1/changes/[name]/route.ts";
import { GET as ask } from "../app/api/v1/reports/[name]/route.ts";

vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "stats.example.com" }) }));
const sheets = referenceSheets(), ADDRESS = "https://analytics.example.com", env: Record<string, string> = {};
/** The ids in the examples are from the day they were made. */
let known: [string, string][];
beforeAll(async () => {
  await reset(); await prepared(); await makeSite("other", { currency: "EUR", hostnames: ["example.com"] });
  env.FRONDSIGHT_READ_KEY = await createKey("demo", "Program", "read"); env.FRONDSIGHT_WRITE_KEY = await createKey("other", "Server", "write");
  const now = await ids(); known = Object.entries(ANSWERS).flatMap(([name, { ask }]) => Object.entries(ask).flatMap(([key, value]) => (value.startsWith(":") ? [[(examples as any)[name].ask[key], now[value.slice(1) as keyof typeof now]] as [string, string]] : [])));
}, 60_000);
afterAll(stop);

/** The real route behind an address. */
async function call(to: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = String(to), { pathname } = new URL(url), name = pathname.split("/").at(-1)!, request = new Request(url, init); expect(url.startsWith(`${ADDRESS}/api/v1/`), url).toBe(true);
  return pathname.startsWith("/api/v1/reports/") ? ask(request, { params: Promise.resolve({ name }) }) : pathname.startsWith("/api/v1/changes/") ? change(request, { params: Promise.resolve({ name }) }) : (await import(`../app/api/v1/${name}/route.ts`)).POST(request);
}
/** What a terminal makes of a line: bash reads it, and something in the place of `curl` says what it was given. */
async function curl(line: string): Promise<{ status: number; answer: unknown }> {
  const given = execFileSync("bash", ["-c", `curl() { printf '%s\\0' "$@"; }\n${line}`], { env: { ...process.env, ...env } }).toString().split("\0").slice(0, -1), headers = new Headers(); let url = "", get = false; const data: string[] = [];
  for (let i = 0; i < given.length; i++) {
    if (given[i] === "-G") get = true; else if (given[i] === "-H") { const [, name, value] = /^([\w-]+): (.*)$/.exec(given[++i])!; headers.set(name, value); } else if (given[i] === "-d") data.push(given[++i]);
    else if (given[i] === "--data-urlencode") { const [name, ...rest] = given[++i].split("="); data.push(`${name}=${encodeURIComponent(rest.join("="))}`); } else { expect(given[i]).toMatch(/^https:/); url = given[i]; }
  }
  const response = await call(get ? `${url}?${data.join("&")}` : url, { headers, ...(!get && data.length && { method: "POST", body: data.join("&") }) }); return { status: response.status, answer: await response.json() };
}
/** The same for a program. */
const run = (code: string): Promise<{ status: number; answer: unknown }> => Object.getPrototypeOf(async () => {}).constructor("fetch", "process", "console", `${code}\nreturn { status: response.status, answer };`)(call, { env }, { log: (...words: unknown[]) => { expect(words.every(word => word !== undefined)).toBe(true); } });

describe("the page of", () => {
  // Sites, names and keys need a key of a workspace and a connection to Google, so tests/api-sites.test.ts asks for those.
  it.each(sheets.map(({ path }) => path.slice("api/".length)).filter(name => !(name in PLACES || name in PLACE_CHANGES || siteChanges.some(change => change.name === name) || ANSWERS[name]?.given)))("%s has requests that work", async name => {
    const sheet = sheets.find(({ path }) => path === `api/${name}`)!, text = known.reduce((text, [old, now]) => text.replaceAll(old, now), sheet.text), { blocks, strange } = parse(text); expect(strange).toEqual([]);
    const lines = blocks.flatMap(block => (block.kind === "code" && block.language !== "json" ? [block] : [])); expect(lines.map(({ language }) => language)).toEqual(name === "run_funnel" ? ["bash", "js", "bash"] : ["bash", "js"]);
    const fields = ANSWERS[name] ?? TAKES[name] ?? CHANGES[name];
    for (const { language, code } of lines) {
      await noteFor(name, "other", sql);
      // One of them deletes the alert that another one switches off. A segment is there to be deleted, and not when its name is wanted.
      if (name in CHANGES) for (const before of name === "save_segment" ? ["delete_segment"] : name === "delete_segment" ? ["save_segment"] : ["save_alert"]) await call(`${ADDRESS}/api/v1/changes/${before}`, { method: "POST", headers: { authorization: `Bearer ${env.FRONDSIGHT_WRITE_KEY}` }, body: JSON.stringify(CHANGES[before].send) });
      const { status, answer } = await (language === "bash" ? curl(code) : run(code)); expect(status, `${code}\n${JSON.stringify(answer).slice(0, 300)}`).toBe(200);
      for (const one of Array.isArray(answer) ? answer : [answer]) expect(odd(one, fields.answer, name, new Set())).toEqual([]);
    }
  });
  it.each([...everyReport(), ...everyChange()].map(({ name }) => name))("%s names every setting", name => {
    const rows = parse(sheets.find(({ path }) => path === `api/${name}`)!.text).blocks.flatMap(block => (block.kind === "table" ? block.rows : [])), { properties, required = [] } = [...everyReport(), ...everyChange()].find(one => one.name === name)!.input;
    const said = new Map(rows.map(([name, words]) => [(name[0] as { code: string }).code, words[0]])); expect([...said.keys()].toSorted()).toEqual([...Object.keys(properties).map(key => (key === "filters" ? "filter.<name>" : key)), ...(name in CHANGES || name in PLACE_CHANGES ? ["dry"] : [])].toSorted());
    expect([...said].filter(([, first]) => typeof first === "string" && first.startsWith("Needed.")).map(([key]) => key).toSorted()).toEqual([...required].toSorted());
  });
});

it("sets a name as code where the text of a report uses it, and leaves the same word alone elsewhere", () => {
  const lead = (name: string) => sheets.find(({ path }) => path === `api/${name}`)!.text.split("\n")[2];
  expect(lead("get_bots")).toMatch(/`answer` means that .*, `search` that it .*, `training` that it .*`unconfirmed` says .*`hiddenOnPage` names /); expect(lead("get_recurring")).toContain("what is known to come"); expect(lead("get_recurring")).toContain("are listed in `subscriptionDetails`.");
  expect(lead("get_overview")).toContain("returns on another day counts again");
});

it("has requests that work in the chapter as well", async () => {
  const lines = library().all.get("api")!.blocks.flatMap(block => (block.kind === "code" && block.language !== "json" && !block.code.includes("node:fs") ? [block] : [])); expect(lines.map(({ language }) => language)).toEqual(["bash", "bash", "js", "bash", "bash", "bash"]);
  // Sites are added with a key of a workspace, in tests/api-sites.test.ts.
  for (const { language, code } of lines) if (!code.includes("create_site")) expect((await (language === "bash" ? curl(code.replace("site=example.com", "site=demo")) : run(code))).status, code).toBe(200);
});

it("has messages of an app on a phone that are taken as they stand there", async () => {
  await makeSite("phone", { hostnames: ["com.example.shop"] }); const [{ code }] = library().all.get("tracking")!.blocks.flatMap(block => (block.kind === "code" && block.language === "http" ? [block] : []));
  const [head, body] = code.split("\n\n"), [to, ...lines] = head.split("\n"), headers = new Headers(lines.map(line => line.split(": ") as [string, string]));
  const answer = await (await import("../app/api/e/route.ts")).POST(new Request(to.replace("POST ", ""), { method: "POST", headers, body: body.replaceAll("your-site-id", "phone") }));
  expect([answer.status, await answer.json()]).toEqual([202, { answers: [{ answer: "ok" }, { answer: "ok" }] }]);
});

it("lists the reports and the addresses below their chapter, each under a heading", () => {
  const { below, group } = library().all.get("api")!; expect(below.map(({ path }) => path)).toEqual(sheets.map(({ path }) => path)); expect(below.length).toBe(everyReport().length + Object.keys(TAKES).length + everyChange().length);
  expect(new Set(below.map(one => one.name)).size).toBe(below.length); for (const one of below) { expect(one.part, one.path).toBeTruthy(); expect(one.group).toBe(group); }
});

describe("the description for programs", () => {
  const all = openapi(ADDRESS) as any;
  it("has every report and every address, once", () => {
    expect(Object.keys(all.paths)).toEqual([...everyReport().map(({ name }) => `/api/v1/reports/${name}`), ...Object.keys(TAKES).map(name => `/api/v1/${name}`), ...everyChange().map(({ name }) => `/api/v1/changes/${name}`), "/api/v1/export/{table}"]);
    const every = Object.values<any>(all.paths).map(one => one.get ?? one.post), operations = every.map(one => one.operationId); expect(new Set(operations).size).toBe(operations.length);
    for (const one of every) { expect(all.tags.map((tag: any) => tag.name)).toContain(one.tags[0]); expect(library().all.has(new URL(one.externalDocs.url).pathname.slice("/docs/".length)), one.externalDocs.url).toBe(true); }
  });
  it("leads nowhere else than to what it holds", () => {
    const leads = [...JSON.stringify(all).matchAll(/"\$ref":"#\/([^"]+)"/g)].map(match => match[1]); expect(leads.length).toBeGreaterThan(50);
    for (const lead of new Set(leads)) expect(lead.split("/").reduce((at: any, part) => at?.[part], all), lead).toBeTruthy();
  });
  it("needs no key, may be read by a page of another site, and says nothing about the install", async () => {
    const response = await describeAll(), text = await response.text(); expect(response.status).toBe(200); expect(response.headers.get("access-control-allow-origin")).toBe("*");
    // Where no address is set it says the one of the request, so nobody but the caller may keep it.
    expect(response.headers.get("cache-control")).toMatch(/^private/); expect(JSON.parse(text).servers).toEqual([{ url: "https://stats.example.com" }]); expect(JSON.parse(text).info.version).toBe("1");
  });
});

it("reads the settings of a report from an address", () => {
  const read = (query: string) => askedIn(new URLSearchParams(query));
  expect(settle(reportByName("get_bots")!.input, read("range=7d&unconfirmed=true"))).toEqual({ range: "7d", unconfirmed: true });
  expect(() => read("range=7d&range=30d")).toThrow("range is there twice."); expect(() => read(`filter.channel=Email&filters=${encodeURIComponent('{"country":"SE"}')}`)).toThrow("Not both.");
  expect(read("filter.channel=Email&filter.channel=Direct&filter.country.not=SE&limit=5")).toEqual({ filters: { channel: ["Email", "Direct"], "country.not": ["SE"] }, limit: "5" });
  // Names that every object has are settings like any other, which no report knows.
  expect(Object.keys(read("__proto__=x&constructor=y&filter.__proto__=z"))).toEqual(["__proto__", "constructor", "filters"]);
});
