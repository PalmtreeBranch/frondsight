import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

/** public/sw.js, as a browser runs it, with a browser that is made up around it. */
const ORIGIN = "https://stats.example.com", code = readFileSync("public/sw.js", "utf8");
type Handler = (event: Record<string, unknown>) => void;
let handlers: Record<string, Handler>, stores: Map<string, Map<string, Response>>, shown: { title: string; options: Record<string, any> }[], windows: { url: string; focused: number; focus(): Promise<void> }[], opened: string[], network: (request: { url: string }) => Promise<Response>;
beforeEach(() => {
  handlers = {}; stores = new Map(); shown = []; windows = []; opened = []; network = async () => new Response("from the server");
  const self = {
    location: new URL(ORIGIN), addEventListener: (name: string, handler: Handler) => { handlers[name] = handler; },
    registration: { showNotification: async (title: string, options: Record<string, any>) => { if (options.renotify && !options.tag) throw new TypeError("renotify needs a tag"); shown.push({ title, options }); } },
    clients: { matchAll: async () => windows, openWindow: async (url: string) => { opened.push(url); } },
  };
  const caches = {
    keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name),
    open: async (name: string) => { if (!stores.has(name)) stores.set(name, new Map()); const store = stores.get(name)!; return { match: async (key: string) => store.get(key)?.clone(), put: async (key: string, value: Response) => { store.set(key, value); } }; },
  };
  // No URL.parse: iPhones have it since iOS 18 only.
  class Plain extends URL { static override parse = undefined as never; }
  runInContext(code, createContext({ self, caches, fetch: (request: { url: string }) => network(request), Response, URL: Plain, Date, Number, console }));
});
async function happens(name: string, event: Record<string, unknown> = {}) {
  const work: Promise<unknown>[] = [];
  let answer: Promise<Response> | undefined;
  handlers[name]({ ...event, waitUntil: (promise: Promise<unknown>) => { work.push(promise); }, respondWith: (promise: Promise<Response>) => { answer = promise; } });
  const got = await answer;
  await Promise.all(work);
  return got;
}
const push = (notification: unknown) => happens("push", { data: { json: () => (typeof notification === "string" ? JSON.parse(notification) : { web_push: 8030, notification }) } });
const open = (path: string, { mode = "navigate", method = "GET" } = {}) => happens("fetch", { request: { url: new URL(path, ORIGIN).href, mode, method } });
const offline = () => { network = async () => { throw new TypeError("Failed to fetch"); }; };
const overview = { person: "p1", site: { id: "s1", name: "Shop" }, period: "Last 30 days", at: Date.parse("2026-12-23T12:00:00Z"), figures: [{ label: "Visitors", value: "1,204", change: "+4%" }, { label: "Revenue", value: "EUR 940" }] };
const keep = (over: object = {}) => happens("message", { data: { type: "keep", overview: { ...overview, ...over } } });
const page = async (path = "/s1") => (await open(path))!.text();

describe("a message that arrives", () => {
  it("is shown with where it leads", async () => {
    await push({ title: "A payment came in", body: "Growth, EUR 49.00", navigate: `${ORIGIN}/s1/payments`, tag: "alert-7", renotify: true });
    expect(shown).toEqual([{ title: "A payment came in", options: { body: "Growth, EUR 49.00", tag: "alert-7", renotify: true, icon: "/icon-192.png", badge: "/badge-96.png", data: { url: `${ORIGIN}/s1/payments` } } }]);
  });
  it("is shown whatever it is, or the browser would say something of its own", async () => {
    await happens("push", { data: null }); await push("not JSON"); await push("null"); await push({ renotify: true, navigate: "http://[" });
    expect(shown.map(one => [one.title, one.options.data.url, one.options.renotify])).toEqual(Array(4).fill(["FrondSight", `${ORIGIN}/`, false]));
  });
  it("opens a page of this install and no other", async () => {
    for (const navigate of ["https://evil.example/s1", "//evil.example", "javascript:alert(1)"]) await push({ title: "x", navigate });
    expect(shown.map(one => one.options.data.url)).toEqual(Array(3).fill(`${ORIGIN}/`));
    let closed = 0;
    const click = (url: unknown) => happens("notificationclick", { notification: { close: () => { closed++; }, data: { url } } });
    await click("https://evil.example/s1"); await click(`${ORIGIN}/s1/payments`); await click(undefined);
    expect([opened, closed]).toEqual([[`${ORIGIN}/`, `${ORIGIN}/s1/payments`, `${ORIGIN}/`], 3]);
  });
  it("brings a page forward that is open already", async () => {
    windows = [`${ORIGIN}/s1`, `${ORIGIN}/s1/payments`].map(url => ({ url, focused: 0, async focus() { this.focused++; } }));
    await happens("notificationclick", { notification: { close() {}, data: { url: `${ORIGIN}/s1/payments` } } });
    expect([windows.map(one => one.focused), opened]).toEqual([[0, 1], []]);
  });
});

describe("without a network", () => {
  it("the last overview is there, with its time, and says that it is not up to date", async () => {
    await keep(); offline();
    const answer = (await open("/s1"))!, text = await answer.text();
    for (const part of ["Shop", "<h2>Last 30 days</h2>", "These numbers are from 23 December at ", ", and not up to date.", "Visitors", "1,204", "+4%", "EUR 940", 'href=""']) expect(text).toContain(part);
    expect([answer.status, answer.headers.get("cache-control")]).toEqual([503, "no-store"]);
    expect(answer.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(text).not.toContain("<script");
    await keep({ period: "" }); expect(await (await open("/s1"))!.text()).not.toContain("<h2>");
  });
  it("there is a page also when nothing was kept", async () => {
    offline();
    expect(await page("/account")).toContain("There is no connection");
  });
  it("names stay names", async () => {
    await keep({ site: { id: "s1", name: '<img src=x onerror="alert(1)">' }, period: "'\"&", figures: [{ label: "<b>", value: "<i>", change: "<u>" }] }); offline();
    const text = await page();
    expect(text).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    for (const tag of ["<img", "<b>", "<i>", "<u>"]) expect(text).not.toContain(tag);
  });
  it("only short texts are kept, and only sums", async () => {
    await keep({ accounts: ["acct_1"], figures: [...Array(40).fill({ label: "x".repeat(500), value: { deep: 1 }, account: "acct_1" }), null] });
    const kept = await stores.get("frondsight-overview")!.get("/kept-overview")!.clone().json();
    expect(kept.figures).toHaveLength(12);
    expect(kept.figures[0]).toEqual({ label: "x".repeat(80), value: "", change: "" });
    expect(JSON.stringify(kept)).not.toContain("acct_1");
    for (const wrong of [undefined, null, {}, { ...overview, at: "x" }, { ...overview, person: "" }, { ...overview, site: null }]) { stores.clear(); await happens("message", { data: { type: "keep", overview: wrong ?? undefined } }); expect(stores.get("frondsight-overview")?.size ?? 0).toBe(0); }
  });
});

describe("what is kept on the device", () => {
  const has = () => Boolean(stores.get("frondsight-overview")?.size);
  it("goes with signing out, and when somebody has to sign in again", async () => {
    await keep(); await happens("message", { data: { type: "forget" } }); expect(has()).toBe(false);
    await keep(); expect(await open("/login?next=/s1")).toBeUndefined(); expect(has()).toBe(false);
    await keep(); await open("/login", { mode: "cors" }); expect(has()).toBe(false);
  });
  it("goes when somebody else is there, or the site is no longer theirs", async () => {
    const check = (person: string, sites?: string[]) => happens("message", { data: { type: "check", person, sites } });
    await check("p1", ["s1"]); expect(has()).toBe(false);
    await keep(); await check("p1", ["s0", "s1"]); expect(has()).toBe(true);
    await check("p2", ["s1"]); expect(has()).toBe(false);
    await keep(); await check("p1", ["s0"]); expect(has()).toBe(false);
    await keep(); await check("p1"); expect(has()).toBe(false);
    network = async () => new Response("no", { status: 404 });
    await keep(); await open("/s2"); expect(has()).toBe(true);
    await open("/s1/sources"); expect(has()).toBe(false);
  });
  it("is one overview and never a page", async () => {
    await keep(); await keep({ site: { id: "s2", name: "Blog" } });
    expect(await (await open("/s2"))!.text()).toBe("from the server");
    expect([...stores.keys()]).toEqual(["frondsight-overview"]);
    expect([...stores.get("frondsight-overview")!.keys()]).toEqual(["/kept-overview"]);
    offline();
    expect(await page("/s1")).toContain("Blog");
    stores.set("frondsight-pages-old", new Map()); stores.set("of-somebody-else", new Map());
    await happens("activate");
    expect([...stores.keys()]).toEqual(["frondsight-overview", "of-somebody-else"]);
  });
});

describe("the worker stays out", () => {
  it("of doors for programs, of what strangers see, and of every page where somebody proves who they are", async () => {
    offline();
    for (const path of ["/api", "/api/e", "/f.js", "/sdk/x.js", "/share/abc", "/widget/abc", "/pricing", "/terms", "/privacy/text", "/dpa", "/login", "/signup", "/welcome?token=1", "/confirm?token=1", "/forgot", "/reset?t=1", "/join?t=1", "/oauth/authorize", "/connect/code", "/setup", "/p/key/f.js", "/.well-known/x", "/_next/static/x.js"]) expect(await open(path), path).toBeUndefined();
    for (const path of ["/", "/s1", "/apiary", "/shared", "/confirmed", "/account", "/workspace/1", "/new"]) expect(await open(path), path).toBeInstanceOf(Response);
  });
  it("of everything but pages that somebody opens", async () => {
    offline();
    for (const over of [{ mode: "cors" }, { mode: "no-cors" }, { method: "POST" }]) expect(await open("/s1", over)).toBeUndefined();
    expect(await happens("fetch", { request: { url: "https://other.example/s1", mode: "navigate", method: "GET" } })).toBeUndefined();
  });
});
