import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const code = transformSync(readFileSync(new URL("../tracker/tracker.ts", import.meta.url), "utf8"), { loader: "ts" }).code;
type Options = { referrer?: string; data?: Record<string, string>; storage?: Map<string, string>; gpc?: boolean; robot?: boolean; before?: string; old?: boolean };

/** As much of a browser as the script needs. `sent` holds every message, in the order it left. */
function open(url: string, { referrer = "", data = {}, storage = new Map(), gpc, robot, before = "", old }: Options = {}) {
  const sent: any[] = [], requests: any[] = [], said: string[] = [], listeners: Record<string, ((event: any) => void)[]> = {};
  const listen = (name: string, handler: (event: any) => void) => { (listeners[name] ??= []).push(handler); };
  const location = { href: url } as any, move = (to: string) => { const next = new URL(to, location.href || url); for (const key of ["href", "origin", "pathname", "search", "hash", "hostname", "protocol"] as const) location[key] = next[key]; };
  move(url);
  const post = (address: string, init: any) => { requests.push({ address, ...init }); if (typeof init.body === "string") sent.push(JSON.parse(init.body)); return Promise.resolve(); };
  const window: any = {
    location, innerWidth: 1200, URL, URLSearchParams, Intl, crypto, JSON, setTimeout: (run: () => void) => run(), addEventListener: listen, Blob: class { constructor(public parts: string[]) {} },
    console: { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) }, fetch: post, Request: old ? class {} : class { get keepalive() { return true; } },
    history: { pushState: (_: unknown, __: string, to: string) => move(to), replaceState: (_: unknown, __: string, to: string) => move(to) },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    navigator: { globalPrivacyControl: gpc, webdriver: robot, sendBeacon: (address: string, blob: any) => { requests.push({ address, beacon: true }); sent.push(JSON.parse(blob.parts[0])); return true; } },
    document: { referrer, visibilityState: "visible", currentScript: { src: "https://stats.example.com/f.js", dataset: { site: "s1", ...data } }, addEventListener: listen },
  };
  window.window = window;
  runInNewContext(`${before}\n${code}`, window);
  const fire = (name: string, event: any = {}) => { for (const handler of listeners[name] ?? []) handler(event); };
  return { sent, requests, said, storage, window, api: (...args: unknown[]) => window.frondsight(...args), go: (to: string) => window.history.pushState(null, "", to), fire, hide: () => { window.document.visibilityState = "hidden"; fire("visibilitychange"); } };
}
const link = (href: string, dataset = {}) => { const a = { href, dataset, get hostname() { return new URL(this.href).hostname; }, get protocol() { return new URL(this.href).protocol; }, get pathname() { return new URL(this.href).pathname; } }; return { a, event: { type: "click", button: 0, target: { closest: (what: string) => (what.startsWith("a[") ? a : null) } } }; };

describe("the script on a website", () => {
  it("counts a page with where the visit came from, and nothing that could name anybody", () => {
    const page = open("https://shop.example/invite/3f2b8c1e-1111-4222-8333-abcdefabcdef?utm_source=news&utm_medium=email&token=secret&gclid=abc123#me", { referrer: "https://mail.example/inbox?user=anna" });
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toMatchObject({ s: "s1", n: "$pageview", u: "https://shop.example/invite/:id", r: "https://mail.example", us: "news", um: "email", ci: "gclid" });
    expect(JSON.stringify(page.sent)).not.toMatch(/secret|abc123|anna|3f2b8c1e/);
    expect(page.storage.size).toBe(0);
  });
  it("names the mark of an ad, never its value, and the number of the campaign", () => {
    const sent = (query: string) => { const [{ ci, ui, uc }] = open(`https://shop.example/?${query}`).sent; return [ci, ui, uc]; };
    expect(sent("gad_source=1&gad_campaignid=21837465910&gbraid=0AAAA")).toEqual(["gbraid", "21837465910", undefined]);
    expect(sent("gclid=abc&gad_campaignid=21837465910&utm_id=777&utm_campaign=spring")).toEqual(["gclid", "777", "spring"]);
    expect(sent("ScCid=8f1")).toEqual(["ScCid", undefined, undefined]);
    // A link copied from an ad and posted on Facebook. Who added a mark last sent the visitor.
    expect(sent("gclid=abc&gad_campaignid=21837465910&fbclid=xyz")).toEqual(["fbclid", undefined, undefined]);
    expect(sent("gad_campaignid=21837465910&constructor=1")).toEqual([undefined, undefined, undefined]);
  });
  it("sends a plain request that outlives the page, without cookies, and a beacon only from old browsers", () => {
    expect(open("https://shop.example/").requests).toMatchObject([{ address: "https://stats.example.com/api/e", method: "POST", keepalive: true, mode: "no-cors", credentials: "omit" }]);
    expect(open("https://shop.example/", { old: true }).requests).toEqual([{ address: "https://stats.example.com/api/e", beacon: true }]);
    expect(open("https://shop.example/", { data: { api: "/numbers" } }).requests[0].address).toBe("/numbers");
  });
  it("follows an app that changes pages by itself, and credits the campaign once", () => {
    const page = open("https://shop.example/?utm_source=news");
    page.go("/pricing?plan=pro"); page.go("/pricing?plan=free"); page.go("/orders/123456"); page.hide();
    expect(page.sent.map(message => [message.n, message.u.slice(20), message.us])).toEqual([["$pageview", "/", "news"], ["$pageview", "/pricing", undefined], ["$pageview", "/orders/:id", undefined], ["$ping", "/orders/:id", undefined]]);
    expect(new Set(page.sent.map(message => message.k)).size).toBe(4);
    page.fire("pageshow", { persisted: true }); page.fire("pageshow", { persisted: false });
    expect(page.sent).toHaveLength(5);
  });
  it("says who is signed in, once, and forgets it on sign-out", () => {
    const page = open("https://shop.example/", { before: "window.frondsight=function(){(frondsight.q=frondsight.q||[]).push(arguments)}; frondsight('identify', { accountId: 7, userId: 'u1' });" });
    expect(page.sent.map(message => [message.n, message.aid, message.uid])).toEqual([["$identify", "7", "u1"], ["$pageview", "7", "u1"]]);
    page.api("identify", { accountId: 7, userId: "u1" }); expect(page.sent).toHaveLength(2);
    page.api("track", "exported", { format: "pdf" }); expect(page.sent[2]).toMatchObject({ n: "exported", p: { format: "pdf" }, aid: "7" });
    page.api("reset"); page.api("track", "left"); expect(page.sent[3].aid).toBeUndefined();
  });
  it("keeps an id on the device only after consent, and never against Global Privacy Control", () => {
    const page = open("https://shop.example/"); page.api("consent", true);
    const kept = page.storage.get("frondsight_id"); expect(kept).toBeTruthy(); expect(page.sent.at(-1)).toMatchObject({ n: "$ping", vid: kept, vn: 1 });
    expect(open("https://shop.example/", { storage: page.storage }).sent[0].vid).toBe(kept);
    page.api("consent", false); expect(page.storage.size).toBe(0);
    const careful = open("https://shop.example/", { gpc: true }); careful.api("consent", true); expect(careful.storage.size).toBe(0); expect(careful.sent).toHaveLength(1);
  });
  it("leaves out localhost, robots and a browser that asked for it, and says so", () => {
    expect(open("http://localhost:3000/").sent).toEqual([]);
    expect(open("http://localhost:3000/").said[0]).toMatch(/data-local/);
    expect(open("http://localhost:3000/", { data: { local: "true" } }).sent).toHaveLength(1);
    expect(open("https://shop.example/", { robot: true }).sent).toEqual([]);
    const mine = open("https://shop.example/?frondsight=ignore"); expect(mine.sent).toEqual([]); expect(mine.said[0]).toMatch(/left out/);
    expect(open("https://shop.example/pricing", { storage: mine.storage }).sent).toEqual([]);
    expect(open("https://shop.example/?frondsight=count", { storage: mine.storage }).sent).toHaveLength(1);
  });
  it("ties a Stripe payment link to the visit, and only when asked to", () => {
    const page = open("https://shop.example/", { data: { payments: "true" } }), buy = link("https://buy.stripe.com/abc?prefilled_promo_code=X"), other = link("https://other.example/pay");
    page.fire("click", buy.event); page.fire("click", other.event);
    expect(buy.a.href).toBe(`https://buy.stripe.com/abc?prefilled_promo_code=X&client_reference_id=${page.window.frondsight.visit}`);
    expect(page.window.frondsight.visit).toBe(`fs_visit_${page.sent[0].k}`); expect(other.a.href).toBe("https://other.example/pay");
    const own = link("https://buy.stripe.com/abc?client_reference_id=org7"); page.fire("click", own.event); expect(own.a.href).toMatch(/=org7$/);
    const plain = link("https://buy.stripe.com/abc"); open("https://shop.example/").fire("click", plain.event); expect(plain.a.href).toBe("https://buy.stripe.com/abc");
  });
  it("counts clicks only of the kinds that were named", () => {
    const page = open("https://shop.example/", { data: { track: "outbound downloads" } });
    page.fire("click", link("https://other.example/x?secret=1").event); page.fire("click", link("https://shop.example/files/price-list.pdf").event); page.fire("click", link("https://shop.example/about").event);
    expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["outbound_link_clicked", { to: "other.example" }], ["file_downloaded", { file: "price-list.pdf", type: "pdf" }]]);
    const quiet = open("https://shop.example/"); quiet.fire("click", link("https://other.example/").event); expect(quiet.sent).toHaveLength(1);
  });
});
