import { runInContext, runInNewContext } from "node:vm";
import { brotliCompressSync } from "node:zlib";
import { buildSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { AGAIN, CLICK_IDS, FIELDS } from "../lib/ingest/names.ts";
import { scrubPath } from "../lib/ingest/privacy.ts";
import { LEAD_TAGS, leadTrail } from "../lib/lead-tags.ts";
import { checkoutNumber } from "../lib/payments/checkouts.ts";
import { QUEUE } from "../lib/snippet.ts";
import config from "../next.config.ts";
import { ROOM, SCRIPTS } from "../tracker/files.ts";

const built = (name: keyof typeof SCRIPTS, options = {}) => buildSync({ ...SCRIPTS[name], ...options, write: false }).outputFiles![0].text;
/** The script as sites get it that pass it on by themselves: both files in one. Then the first one, which asks for the second, and that second one. */
const WHOLE = built("f-all.js"), FIRST = built("f.js").replace("import(", "bring("), SECOND = built("f-more.js", { format: "iife", globalName: "second" });
type Options = {
  referrer?: string; data?: Record<string, string>; storage?: Map<string, string>; gpc?: boolean; robot?: boolean; before?: string; old?: boolean; /** Loaded ahead of time. */ early?: boolean; /** The rest of the page is still on its way. */ arriving?: boolean; /** In a tab behind another one. */ hidden?: boolean; /** What is on the page. */ body?: any;
  /** In a frame of another site. */ frame?: boolean; /** The pages of this site before this one in the tab. A browser hides the address of a page that does not want to be named. */ trail?: (string | null)[]; /** What the server answers, as a status or as its two headers. */ answer?: (message: any) => number | [answer: string, why?: string] | undefined;
  /** In two files, as it comes from the server itself. "never": the second one does not arrive. */ split?: "yes" | "never";
};
const settle = () => new Promise(resolve => setImmediate(resolve));

/** As much of a browser as the script needs. `sent` holds every message, in the order it left. Time stands still until the test lets it `pass`. */
function open(url: string, { referrer = "", data = {}, storage = new Map(), gpc, robot, before = "", old, early, arriving, hidden = early, body, frame, trail, answer, split }: Options = {}) {
  const sent: any[] = [], requests: any[] = [], said: string[] = [], listeners: Record<string, ((event: any) => void)[]> = {}, waits: { at: number; run?: () => void }[] = [], brought: string[] = [], went: string[] = [];
  /** Each part of the script that looks at the page has an observer of its own, and hears only of what it asked for. */
  const sights: { run: (list: any[]) => void; of: Set<any> }[] = [], changes: (() => void)[] = [];
  let now = 0, arrive = () => {};
  // Whoever sends messages in another way takes the names from that list, so nothing may leave the page under one that is not in it.
  const took = (message: object) => { expect(Object.keys(message).filter(key => !(key in FIELDS))).toEqual([]); sent.push(message); return message; };
  const listen = (name: string, handler: (event: any) => void) => { (listeners[name] ??= []).push(handler); };
  const location = { href: url } as any, move = (to?: string) => { const next = new URL(to ?? location.href, location.href || url); for (const key of ["href", "origin", "pathname", "search", "hash", "hostname", "protocol"] as const) location[key] = next[key]; };
  move(url); location.replace = (to: string) => { went.push(to); move(to); window.history.state = null; };
  const turn = (state: unknown, _: string, to?: string) => { window.history.state = state; move(to); };
  const post = async (address: string, init: any) => {
    requests.push({ address, ...init }); const message = took(JSON.parse(init.body)), given = answer?.(message) ?? ["ok"]; if (given === 0) throw new Error("blocked");
    const [word, why] = typeof given === "number" ? [] : given, status = typeof given === "number" ? given : 202, headers: Record<string, string | undefined> = { "x-frondsight": word, "x-frondsight-why": why && encodeURIComponent(why) };
    return { status, ok: status < 300, headers: { get: (name: string) => headers[name] ?? null } };
  };
  const window: any = {
    location, innerWidth: 1200, innerHeight: 800, URL, URLSearchParams, Intl, crypto, JSON, Date, addEventListener: listen, bring: (file: string) => { brought.push(file); return new Promise<any>((done, failed) => { arrive = () => { if (split === "never") failed(new Error("no such file")); else { runInNewContext(SECOND, window); done(window.second); } }; }); },
    setTimeout: (run: () => void, after = 0) => { if (!after) { run(); return 0; } return waits.push({ at: now + after, run }); }, clearTimeout: (wait?: number) => { if (wait) waits[wait - 1].run = undefined; },
    console: { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) }, fetch: post, Request: old ? class {} : class { get keepalive() { return true; } },
    history: { state: null, pushState: turn, replaceState: turn }, navigation: trail && { currentEntry: { index: trail.length }, entries: () => [...trail, url].map(url => ({ url })) },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    navigator: { globalPrivacyControl: gpc, webdriver: robot, sendBeacon: (address: string, text: string) => { requests.push({ address, beacon: true }); took(JSON.parse(text)); return true; } },
    document: { createElement: (tag: string) => el(tag), referrer, readyState: arriving ? "loading" : "interactive", prerendering: early, hidden, currentScript: { src: "https://stats.example.com/f.js", dataset: { site: "s1", ...data } }, addEventListener: listen, querySelectorAll: (what: string) => body?.querySelectorAll(what) ?? [], querySelector: (what: string) => (what === ":target" ? null : body?.querySelectorAll(what)[0] ?? null), getElementById: (id: string) => body?.querySelectorAll("").find((one: any) => one.getAttribute("id") === id) ?? null },
    IntersectionObserver: class { of = new Set<any>(); constructor(run: (list: any[]) => void) { sights.push({ run, of: this.of }); } observe(what: any) { this.of.add(what); } unobserve(what: any) { this.of.delete(what); } disconnect() { this.of.clear(); } }, MutationObserver: class { constructor(run: () => void) { changes.push(run); } observe() {} },
  };
  window.window = window; window.top = frame ? { get location() { throw new Error("another site"); } } : window;
  const fire = (name: string, event: any = {}) => { for (const handler of listeners[name] ?? []) handler({ type: name, ...event }); };
  window.PopStateEvent = window.HashChangeEvent = class { constructor(public type: string, more: object) { Object.assign(this, more); } }; window.dispatchEvent = (event: any) => fire(event.type, event);
  const page = {
    sent, requests, said, storage, window, brought, went, get watched() { return new Set(sights.flatMap(({ of }) => [...of])); }, names: () => sent.map(message => message.n), api: (...args: unknown[]) => window.frondsight(...args), go: (to: string) => window.history.pushState(null, "", to), fire,
    turn: (away: boolean) => { window.document.hidden = away; fire("visibilitychange"); }, hide: () => page.turn(true), arrive: async () => { arrive(); await settle(); }, change: () => { for (const run of changes) run(); },
    pass: (time: number) => { now += time; for (const wait of waits) if (wait.run && wait.at <= now) { const { run } = wait; wait.run = undefined; run(); } },
    /** So much of an element is in the window now, which is 1200 wide and 800 high. */
    show: (target: any, share: number, height = 100, width = 1000) => { for (const { run, of } of sights) if (of.has(target)) run([{ target, isIntersecting: share > 0, intersectionRect: { width, height: height * share }, boundingClientRect: { width, height } }]); },
  };
  // A file of its own, as in a browser, so what stands at its very beginning counts for it.
  runInNewContext(before, window); runInContext(split ? FIRST : WHOLE, window);
  return page;
}
/** As much of an element as the script looks at: its name, its attributes, and what is around and inside it. */
function el(tag: string, attributes: Record<string, string> = {}, ...children: any[]) {
  const camel = (name: string) => name.slice(5).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  const node: any = {
    tag, children, contentWindow: tag === "iframe" ? { frame: true } : undefined, dataset: Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith("data-")).map(([name, value]) => [camel(name), value])),
    attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })), hasAttribute: (name: string) => name in attributes, getAttribute: (name: string) => attributes[name] ?? null, setAttribute: (name: string, value: string) => { node[name] = attributes[name] = value; }, removeAttribute: (name: string) => { delete node[name]; delete attributes[name]; }, value: attributes.value,
    append: (child: any) => { child.parent = node; children.push(child); }, remove: () => { node.parent.children.splice(node.parent.children.indexOf(node), 1); },
    matches: (what: string) => what.split(",").some(one => { const [, name, mark, attribute, value, not] = /^([\w-]*)(?:\.(\w+))?(?:\[([\w-]+)(?:=([\w-]+))?\])?(?::not\(\[([\w-]+)\]\))?$/.exec(one)!; return (!name || name === tag) && (!mark || (attributes.class ?? "").split(" ").includes(mark)) && !(not in attributes) && (!attribute || (attribute in attributes && (value === undefined || attributes[attribute] === value))); }),
    closest: (what: string) => { for (let at = node; at; at = at.parent) if (at.matches(what)) return at; return null; },
    querySelectorAll: (what: string) => children.flatMap(child => [...(child.matches(what) ? [child] : []), ...child.querySelectorAll(what)]),
    querySelector: (what: string) => node.querySelectorAll(what)[0] ?? null,
  };
  if (attributes.href) { node.href = attributes.href; for (const key of ["hostname", "protocol", "pathname"] as const) Object.defineProperty(node, key, { get: () => new URL(node.href)[key] }); }
  for (const child of children) child.parent = node;
  return node;
}
/** The elements of a piece of HTML, for code that is given to people to paste. */
function read(html: string) {
  const plain = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&quot;", '"').replaceAll("&amp;", "&"), tokens = [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)(\w+)((?:[^>"]|"[^"]*")*)>/g)];
  const inside = (): any[] => { const found: any[] = []; for (let token = tokens.shift(); token && !token[1]; token = tokens.shift()) found.push(el(token[2], Object.fromEntries([...token[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, plain(value ?? "")])), ...(token[2] === "input" ? [] : inside()))); return found; };
  return inside();
}
const click = (target: any, type = "click", button = 0) => ({ type, button, target });
const link = (href: string) => { const a = el("a", { href }); return { a, event: click(a) }; };

describe("the script on a website", () => {
  it("counts a page with where the visit came from, and nothing that could name anybody", () => {
    const page = open("https://shop.example/invite/3f2b8c1e-1111-4222-8333-abcdefabcdef?utm_source=news&utm_medium=email&token=secret&gclid=abc123#me", { referrer: "https://mail.example/inbox?user=anna" });
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toMatchObject({ s: "s1", n: "$pageview", u: "https://shop.example/invite/:id", r: "https://mail.example", us: "news", um: "email", ci: "gclid" });
    expect(JSON.stringify(page.sent)).not.toMatch(/secret|abc123|anna|3f2b8c1e/);
    expect(page.storage.size).toBe(0);
    for (const address of ["anna@example.com", "anna%40example.com"]) expect(open(`https://shop.example/people/${address}/orders`).sent[0].u).toBe("https://shop.example/people/:redacted/orders");
  });
  it("keeps the year in the address of a post, like the server, and no longer number", () => {
    for (const [path, stands] of [["/2026/12/24/care-for-ropes", "/2026/12/24/care-for-ropes"], ["/archive/1999", "/archive/1999"], ["/orders/20261224", "/orders/:id"], ["/orders/2126", "/orders/:id"], ["/orders/12026", "/orders/:id"], ["/activate/3f2b8c1e0123456789abcdef01234567-1735040000", "/activate/:id"]]) {
      expect(open(`https://shop.example${path}`).sent[0].u).toBe(`https://shop.example${stands}`); expect(scrubPath(path)).toBe(stands);
    }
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
    // Any header or another kind of body would make the browser ask first, and so would cost a second request.
    expect(open("https://shop.example/").requests).toEqual([{ address: "https://stats.example.com/api/e", method: "POST", keepalive: true, credentials: "omit", body: expect.any(String) }]);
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
  it("waits with a page that the browser loads ahead of time until somebody looks at it", () => {
    for (const auto of ["true", "false"]) {
      const page = open("https://shop.example/", { early: true, data: { auto }, before: `${QUEUE};${auto === "false" ? "frondsight('page');" : ""}` }); expect(page.sent).toEqual([]);
      page.window.document.prerendering = false; page.fire("prerenderingchange"); expect(page.sent.map(message => message.n)).toEqual(["$pageview"]);
    }
  });
  it("runs while the page still arrives, and hears what stands further down before it sends anything", async () => {
    const there = (page: ReturnType<typeof open>) => { page.window.document.readyState = "interactive"; page.fire("readystatechange"); page.window.document.readyState = "complete"; page.fire("readystatechange"); };
    for (const split of [undefined, "yes"] as const) {
      const page = open("https://shop.example/t/qf7zk2lmn9xb?utm_source=news", { arriving: true, split, before: QUEUE }); page.fire("click", click(el("a", { href: "https://else.example/" }))); page.pass(2_000);
      expect(page.sent).toEqual([]); expect(page.watched.size).toBe(0);
      page.api("identify", { userId: "u1" }); there(page); await settle(); expect(page.sent).toMatchObject([{ n: "$identify", uid: "u1", us: "news" }, { n: "$pageview", uid: "u1" }]); page.go("/next"); expect(page.sent).toHaveLength(3);
      // An address that opens something for whoever knows it is not told to anybody.
      const secret = open("https://shop.example/t/qf7zk2lmn9xb", { arriving: true, split, before: QUEUE }); secret.api("page", null); there(secret); secret.hide(); await settle(); expect(secret.sent).toEqual([]);
      const given = open("https://shop.example/t/qf7zk2lmn9xb", { arriving: true, split, before: QUEUE }); given.api("page", "/t"); there(given); expect(given.sent.map(message => message.u)).toEqual(["https://shop.example/t"]);
    }
  });
  it("knows the campaign also when an app has moved on before the script was there", async () => {
    const came = (address: string) => `${QUEUE};performance = { getEntriesByType: () => [{ name: ${JSON.stringify(address)} }] };`, told = (page: ReturnType<typeof open>) => page.sent.map(({ u, us, uc, ci }) => [new URL(u).pathname, us, uc, ci]);
    const from = "https://shop.example/start?utm_source=news&utm_campaign=spring&gclid=1";
    const page = open("https://shop.example/home?via=menu", { before: came(from) }); page.go("/next?ref=menu"); expect(told(page)).toEqual([["/home", "news", "spring", "gclid"], ["/next", undefined, undefined, undefined]]);
    // What the app wrote into the address by itself is no campaign.
    expect(told(open("https://shop.example/home?via=menu", { before: came("https://shop.example/") }))).toEqual([["/home", undefined, undefined, undefined]]);
    // An address that the page gives stands in place of all others, and an old browser knows only the one it shows.
    expect(told(open("https://shop.example/home", { before: `${came(from)}frondsight("page", "/t?utm_source=own");` }))).toEqual([["/t", "own", undefined, undefined]]);
    for (const none of ["", "performance = { getEntriesByType: () => [] };"]) expect(told(open(from, { before: none }))).toEqual([["/start", "news", "spring", "gclid"]]);
  });
  it("goes on where a page lets nobody change what it holds", () => {
    const locked = `for (const name of ["pushState", "replaceState"]) Object.defineProperty(history, name, { writable: false });`;
    for (const split of [undefined, "yes"] as const) expect(open("https://shop.example/", { before: locked, split }).names()).toEqual(["$pageview"]);
  });
  it("leaves every name of the page alone, however short", () => {
    const letters = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_$"], names = [...letters, ...letters.flatMap(first => [...letters, ..."0123456789"].map(second => first + second))].filter(name => !["as", "do", "if", "in", "is", "of"].includes(name));
    for (const name of ["f.js", "f-all.js", "f-moved.js"] as const) {
      const { window } = open("https://shop.example/"), own = new Set(Object.getOwnPropertyNames(window)); runInNewContext(`let ${names.map(name => `${name} = "theirs"`)};`, window); delete window.frondsight;
      runInContext(built(name).replace("import(", "bring("), window); expect(runInContext(`[${names}].every(value => value === "theirs")`, window), name).toBe(true);
      expect(Object.getOwnPropertyNames(window).filter(key => !own.has(key)), name).toEqual(name === "f-moved.js" ? ["datafast"] : []);
    }
  });
  it("counts the address that the page gives, and sends nothing of the one in the address bar", () => {
    const page = open("https://shop.example/t/qf7zk2lmn9xb?utm_source=sms&ref=anna&gclid=abc#qf7", { referrer: "https://news.example/a", data: { auto: "false" }, before: `${QUEUE};frondsight("page","/t?utm_source=spring");` });
    page.api("lead", "Demo request"); page.go("/t/another-one"); page.api("track", "exported"); page.hide();
    expect(page.sent.map(message => [message.n, message.u, message.us, message.r])).toEqual(["$pageview", "lead", "exported", "$ping"].map(name => [name, "https://shop.example/t", "spring", "https://news.example"]));
    page.api("page", "https://shop.example/prices?utm_source=other"); expect(page.sent[4]).toMatchObject({ n: "$pageview", u: "https://shop.example/prices" }); expect(page.sent[4].us).toBeUndefined();
    expect(JSON.stringify(page.sent)).not.toMatch(/qf7|another|anna|gclid|sms/);
    // Without an address it is the address bar again.
    page.api("page"); expect(page.sent[5].u).toBe("https://shop.example/t/another-one");
  });
  it("sends nothing at all from a page that has no address to give", () => {
    for (const none of [null, undefined, "", "https://"]) {
      const page = open("https://shop.example/t/qf7zk2lmn9xb?utm_source=sms", { data: { auto: "false" }, before: `${QUEUE};` });
      page.api("page", none); page.api("lead", "Demo request"); page.api("identify", { userId: "u1" }); page.hide(); expect(page.sent, String(none)).toEqual([]);
      // The campaign is credited to the first page that is counted, and who signed in on the way is known.
      page.api("page", "/prices?utm_source=spring"); page.api("page", none); page.api("lead", "Callback"); page.hide();
      expect(page.sent.map(message => [message.n, message.u, message.us, message.uid])).toEqual([["$pageview", "https://shop.example/prices", "spring", "u1"]]);
    }
  });
  it("says who is signed in, once, and forgets it on sign-out", () => {
    const page = open("https://shop.example/", { before: "window.frondsight=function(){(frondsight.q=frondsight.q||[]).push(arguments)}; frondsight('identify', { accountId: 7, userId: 'u1' });" });
    expect(page.sent.map(message => [message.n, message.aid, message.uid])).toEqual([["$identify", "7", "u1"], ["$pageview", "7", "u1"]]);
    page.api("identify", { accountId: 7, userId: "u1" }); expect(page.sent).toHaveLength(2);
    page.api("track", "exported", { format: "pdf" }); expect(page.sent[2]).toMatchObject({ n: "exported", p: { format: "pdf" }, aid: "7" });
    page.api("reset"); page.api("track", "left"); expect(page.sent[3]).toMatchObject({ n: "$reset", aid: "7", uid: "u1" }); expect(page.sent[4].aid).toBeUndefined();
  });
  it("keeps an id on the device only after consent, and never against Global Privacy Control", () => {
    const page = open("https://shop.example/"); page.api("consent", true);
    const kept = page.storage.get("frondsight_id"); expect(kept).toBeTruthy(); expect(page.sent.at(-1)).toMatchObject({ n: "$ping", vid: kept, vn: 1 });
    expect(open("https://shop.example/", { storage: page.storage }).sent[0].vid).toBe(kept);
    page.api("consent", false); expect(page.storage.size).toBe(0);
    const careful = open("https://shop.example/", { gpc: true }); careful.api("consent", true); expect(careful.storage.size).toBe(0); expect(careful.sent).toHaveLength(1);
    // Switched on after a yes, it takes the id away at the next page.
    const later = open("https://shop.example/", { gpc: true, storage: new Map([["frondsight_id", kept!]]) }); expect(later.storage.size).toBe(0); expect(later.sent[0].vid).toBeUndefined();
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
  describe("on the way to a checkout", () => {
    const shop = (data: Record<string, string> = { payments: "true" }, more: Options = {}) => { const page = open("https://shop.example/", { data, ...more }); return { page, visit: page.window.frondsight.visit as string, press: (target: any, type = "click", button = 0) => { page.fire(type, click(target, type, button)); return target; } }; };
    const after = (to: string, sign?: object, data?: Record<string, string>, own: Record<string, string> = {}) => { const { page, press } = shop(data); if (sign) page.api("identify", sign); return press(el("a", { href: to, ...own })).href.replace(page.window.frondsight.visit, "VISIT"); };
    it("ties a payment link of Stripe and of Polar to the visit, and only when asked to", () => {
      const { page, visit, press } = shop(); expect(visit).toBe(`fs_visit_${page.sent[0].k}`);
      expect(press(el("a", { href: "https://buy.stripe.com/abc?prefilled_promo_code=X" })).href).toBe(`https://buy.stripe.com/abc?prefilled_promo_code=X&client_reference_id=${visit}`);
      expect(press(el("a", { href: "https://buy.polar.sh/polar_cl_x?discount_code=X" })).href).toBe(`https://buy.polar.sh/polar_cl_x?discount_code=X&reference_id=${visit}`);
      expect(after("https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_x/redirect")).toBe("https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_x/redirect?reference_id=VISIT");
      for (const other of ["https://other.example/pay", "https://buy.polar.sh.example/x", "https://notpolar.sh/x", "https://buy.stripe.com.example/x", "https://dashboard.stripe.com/x"]) expect(after(other)).toBe(other);
      for (const data of [{}, { payments: "false" }] as Record<string, string>[]) expect(after("https://buy.stripe.com/abc", undefined, data)).toBe("https://buy.stripe.com/abc");
      // A button of the mouse that opens a new tab, and one that opens a menu.
      expect(press(el("a", { href: "https://buy.stripe.com/abc" }), "auxclick", 1).href).toMatch(/fs_visit_/); expect(press(el("a", { href: "https://buy.stripe.com/abc" }), "auxclick", 2).href).toBe("https://buy.stripe.com/abc");
    });
    it("takes the account along that is signed in, as long as Stripe would keep its id", () => {
      expect(after("https://buy.stripe.com/abc", { accountId: "org_42" })).toBe("https://buy.stripe.com/abc?client_reference_id=org_42");
      // Stripe drops these without a word, and an address of a person never goes into a link.
      for (const accountId of ["org:42", "anna@example.com", "a b", "x".repeat(201)]) expect(after("https://buy.stripe.com/abc", { accountId })).toBe("https://buy.stripe.com/abc?client_reference_id=VISIT");
      expect(after("https://buy.stripe.com/abc", { userId: "u1" })).toBe("https://buy.stripe.com/abc?client_reference_id=VISIT");
      for (const own of ["org7", "fs_visitor", "x-fs_visit_1"]) expect(after(`https://buy.stripe.com/abc?client_reference_id=${own}`, { accountId: "a" })).toBe(`https://buy.stripe.com/abc?client_reference_id=${own}`);
      expect(after("https://buy.stripe.com/abc?client_reference_id=fs_visit_1&x=2", { accountId: "a" })).toBe("https://buy.stripe.com/abc?client_reference_id=a&x=2"); expect(after("https://buy.stripe.com/abc?client_reference_id=")).toBe("https://buy.stripe.com/abc?client_reference_id=VISIT");
    });
    it("does not put the payment of one account on another that was here before", () => {
      const { page, press } = shop(), upgrade = el("a", { href: "https://buy.stripe.com/abc" }), whose = () => new URL(press(upgrade).href).searchParams.get("client_reference_id");
      expect(whose()).toBe(page.window.frondsight.visit); page.go("/pricing"); page.pass(0); expect(whose()).toBe(page.window.frondsight.visit);
      for (const accountId of ["one", "two", "one"]) { page.api("identify", { accountId }); expect(whose()).toBe(accountId); }
      page.api("reset"); expect(whose()).toBe(page.window.frondsight.visit);
    });
    it("knows a checkout on a domain of the shop's own by its mark", () => {
      for (const mark of ["", "stripe"]) expect(after("https://pay.shop.example/abc", undefined, undefined, { "data-frondsight-pay": mark })).toBe("https://pay.shop.example/abc?client_reference_id=VISIT");
      expect(after("https://pay.shop.example/abc", { accountId: "org_1" }, undefined, { "data-frondsight-pay": "polar" })).toBe("https://pay.shop.example/abc?reference_id=org_1");
      expect(after("https://pay.shop.example/abc", undefined, {}, { "data-frondsight-pay": "" })).toBe("https://pay.shop.example/abc");
    });
    it("gives a script the address with everything in it", () => {
      const { page, visit } = shop({}); expect(page.api("pay", "https://buy.stripe.com/abc?a=1")).toBe(`https://buy.stripe.com/abc?a=1&client_reference_id=${visit}`); expect(page.api("pay", "https://buy.polar.sh/x")).toBe(`https://buy.polar.sh/x?reference_id=${visit}`);
      expect(page.api("pay", "https://pay.shop.example/x")).toBe(`https://pay.shop.example/x?client_reference_id=${visit}`); expect(page.api("pay", "https://pay.shop.example/x", "polar")).toBe(`https://pay.shop.example/x?reference_id=${visit}`);
      for (const odd of ["/checkout", "https://", "", undefined, null]) expect(page.api("pay", odd)).toBe(odd);
      // Before the script is there, or where a blocker stops it, the line in the guide goes on with the address as it is.
      const way = (window: any) => { window.to = "https://buy.stripe.com/abc"; return runInNewContext('window.frondsight?.("pay", to) ?? to', window); }; expect(way({ window: {} })).toBe("https://buy.stripe.com/abc"); const early: any = {}; early.window = early; runInNewContext(QUEUE, early); expect(way(early)).toBe("https://buy.stripe.com/abc"); expect(way(page.window)).toContain(visit);
      // Nobody is there yet.
      expect(open("https://shop.example/", { data: { auto: "false" } }).api("pay", "https://buy.stripe.com/abc")).toBe("https://buy.stripe.com/abc");
    });
    it("adds it to a button of Polar when it is pressed, and takes it out again", () => {
      const button = el("button", { "data-polar-checkout": "https://buy.polar.sh/polar_cl_x?theme=dark" }, el("span")), own = el("a", { href: "https://pay.shop.example/x", "data-polar-checkout": "" }), { page, visit, press } = shop(undefined, { body: el("body", {}, button, own) });
      press(button.children[0]); press(button); expect(button.getAttribute("data-polar-checkout")).toBe(`https://buy.polar.sh/polar_cl_x?theme=dark&reference_id=${visit}`); press(own); expect(own.href).toBe(`https://pay.shop.example/x?reference_id=${visit}`);
      page.pass(1_000); expect(button.getAttribute("data-polar-checkout")).toBe("https://buy.polar.sh/polar_cl_x?theme=dark"); expect(own.href).toBe("https://pay.shop.example/x");
      const kept = el("button", { "data-polar-checkout": "https://buy.polar.sh/x?reference_id=org7" }), empty = el("button", { "data-polar-checkout": "" }); press(kept); press(empty); expect(kept.getAttribute("data-polar-checkout")).toMatch(/=org7$/); expect(empty.getAttribute("data-polar-checkout")).toBe("");
    });
    it("adds it to a button of Paddle beside what the shop says there", () => {
      const button = (said?: string) => el("a", { class: "btn paddle_button", ...(said === undefined ? {} : { "data-custom-data": said }) }), { page, visit, press } = shop(), says = (target: any) => target.getAttribute("data-custom-data");
      const own = press(button('{"plan":"pro"}')), none = press(button()); expect(JSON.parse(says(own))).toEqual({ plan: "pro", frondsight_visit: visit }); expect(JSON.parse(says(none))).toEqual({ frondsight_visit: visit });
      page.pass(1_000); expect(says(own)).toBe('{"plan":"pro"}'); expect(says(none)).toBeNull();
      for (const said of ['{"frondsight_visit":"other"}', "[1]", "{broken", "pro"]) expect(says(press(button(said)))).toBe(said);
      const { press: quiet } = shop({}); expect(says(quiet(button()))).toBeNull();
    });
    it("gives it to Stripe's button and table, also when they come later or somebody signs in", async () => {
      const mark = (element: any) => element.getAttribute("client-reference-id"), button = el("stripe-buy-button", { "publishable-key": "pk" }), table = el("stripe-pricing-table", { "publishable-key": "pk" }), own = el("stripe-buy-button", { "publishable-key": "pk", "client-reference-id": "org7" }), body = el("body", {}, button, own);
      const { page, visit } = shop(undefined, { body }), told = () => new Promise(done => setTimeout(done)); expect([mark(button), mark(own)]).toEqual([visit, "org7"]);
      body.append(table); page.change(); page.pass(500); expect(mark(table)).toBe(visit);
      page.go("/pricing"); page.pass(0); expect(mark(button)).toBe(page.window.frondsight.visit); expect(mark(button)).not.toBe(visit);
      for (const [accountId, is] of [["one", "one"], ["two", "two"], ["org:3", ""]]) { page.api("identify", { accountId }); await told(); expect([mark(button), mark(table), mark(own)]).toEqual([is || page.window.frondsight.visit, is || page.window.frondsight.visit, "org7"]); }
      page.api("identify", { accountId: "one" }); page.api("reset"); await told(); expect(mark(button)).toBe(page.window.frondsight.visit);
    });
    it("puts it into a form that leads to a checkout, where the browser drops what stands in the address", () => {
      const { page, visit } = shop(), send = (form: any, submitter?: any) => { page.fire("submit", { target: form, submitter }); return form.children.map((field: any) => [field.name ?? field.getAttribute("name"), field.value]); };
      const form = el("form", { action: "https://buy.stripe.com/abc?locale=de" }); expect(send(form)).toEqual([["client_reference_id", visit]]); page.pass(1_000); expect(form.children).toEqual([]);
      expect(send(el("form", { action: "https://buy.polar.sh/x" }))).toEqual([["reference_id", visit]]); expect(send(el("form", { action: "https://pay.shop.example/x", "data-frondsight-pay": "" }))).toEqual([["client_reference_id", visit]]);
      expect(send(el("form", { action: "/buy" }), el("button", { formaction: "https://buy.stripe.com/abc" }))).toEqual([["client_reference_id", visit]]);
      expect(send(el("form", { action: "https://buy.stripe.com/abc" }, el("input", { name: "client_reference_id", value: "org7" })))).toEqual([["client_reference_id", "org7"]]); expect(send(el("form", { action: "https://buy.stripe.com/abc" }, el("input", { name: "client_reference_id", value: "" })))).toEqual([["client_reference_id", visit]]);
      for (const other of [{ action: "https://shop.example/buy" }, { action: "/buy" }, {}] as Record<string, string>[]) expect(send(el("form", other))).toEqual([]);
    });
    it("asks for the second file only where something other than a link opens a checkout, and works without it", async () => {
      const button = () => el("body", {}, el("button", { "data-polar-checkout": "https://buy.polar.sh/x" })), asks = (body?: any, data: Record<string, string> = { payments: "true" }) => open("https://shop.example/", { split: "yes", data, body }).brought.length;
      expect(asks()).toBe(0); expect(asks(el("body", {}, el("a", { href: "https://buy.stripe.com/abc" })))).toBe(0); expect(asks(button(), {})).toBe(0); expect(asks(el("body", {}, el("form")), {})).toBe(0);
      for (const body of [button(), el("body", {}, el("a", { class: "paddle_button" })), el("body", {}, el("stripe-pricing-table", { "publishable-key": "pk" })), el("body", {}, el("form"))]) expect(asks(body)).toBe(1);
      const late = el("body"), page = open("https://shop.example/", { split: "yes", data: { payments: "true" }, body: late }), buy = el("stripe-buy-button", { "publishable-key": "pk" }); late.append(buy); page.change(); page.pass(500); expect(page.brought).toHaveLength(1);
      const link = el("a", { href: "https://buy.stripe.com/abc" }); page.fire("click", click(link)); expect(link.href).toContain(page.window.frondsight.visit); await page.arrive(); expect(buy.getAttribute("client-reference-id")).toBe(page.window.frondsight.visit);
      const never = open("https://shop.example/", { split: "never", data: { payments: "true" }, body: button() }); await never.arrive(); never.fire("click", click(link)); expect(link.href).toContain(never.window.frondsight.visit);
    });
  });
  it("says which checkout somebody comes back from, and nothing else that stands in the address", () => {
    const LIVE = `cs_live_${"a1B2".repeat(12)}`, TEST = `cs_test_${"c3D4".repeat(12)}`, UUID = "3f2b8c1e-1111-4222-8333-abcdefabcdef", TXN = `txn_${"01h8bxryvn6x".repeat(2)}ab`, back = (address: string) => open(`https://shop.example${address}`).sent[0].co;
    const said = [back(`/thanks?session_id=${LIVE}`), back(`/thanks?plan=pro&session_id=${TEST}#top`), back(`/thanks?checkout_session=${LIVE}`), back(`/thanks?checkout_id=${UUID}&customer_session_token=x`), back(`/pay?_ptxn=${TXN}`)];
    // Some of the name in the address comes along, and the server knows that.
    expect(said).toEqual([`=${LIVE}`, `=${TEST}`, `=${LIVE}`, `checkout_id=${UUID}`, `_ptxn=${TXN}`]); expect(said.map(checkoutNumber)).toEqual([LIVE, TEST, LIVE, UUID, TXN]);
    // An app that has its pages behind #.
    expect(back(`/#/thanks?session_id=${LIVE}`)).toBe(`=${LIVE}`); expect(back(`/?session_id=${LIVE}#/thanks`)).toBe(`=${LIVE}`);
    const SECRET = `cs_${"9f8e7d6c".repeat(5)}`;
    for (const address of ["/thanks?session_id=abc", "/thanks?checkout_id=123", `/?session_id=${UUID}`, "/?lang=cs_CZ", `/?consumer_secret=${SECRET}`, "/?id=txn_1", `/?payment=${TXN}`, "/?session_id={CHECKOUT_SESSION_ID}", "/?checkout_id=", `/${LIVE}`, "/"]) { const { sent } = open(`https://shop.example${address}`); expect(sent[0].co, address).toBeUndefined(); expect(JSON.stringify({ ...sent[0], k: "" }), address).not.toMatch(/abc"|123"|cs_|txn_|3f2b8c1e/); expect(sent).toHaveLength(1); }
    // With the page view, and with nothing that comes after it.
    const page = open(`https://shop.example/thanks?session_id=${LIVE}`); page.api("track", "asked"); page.go("/thanks?tab=2"); page.go("/orders"); page.pass(0); expect(page.sent.map(message => [message.n, message.co])).toEqual([["$pageview", `=${LIVE}`], ["asked", undefined], ["$pageview", undefined]]);
    const app = open("https://shop.example/"); app.go(`/done?checkout_id=${UUID}`); app.pass(0); expect(app.sent.map(message => message.co)).toEqual([undefined, `checkout_id=${UUID}`]);
    // An app that took it out of its address before the script was there. It is told once.
    const came = (address: string) => `performance = { getEntriesByType: () => [{ name: "https://shop.example${address}" }] };`, tidy = open("https://shop.example/thanks", { before: came(`/thanks?session_id=${LIVE}`) }); tidy.go("/orders"); expect(tidy.sent.map(message => [message.u, message.co])).toEqual([["https://shop.example/thanks", `=${LIVE}`], ["https://shop.example/orders", undefined]]);
    for (const address of [`/?checkout_id=${UUID}#/thanks`, `/#/thanks?checkout_id=${UUID}`]) expect(open("https://shop.example/#/thanks", { before: came(address) }).sent[0].co).toBe(`checkout_id=${UUID}`);
    expect(JSON.stringify(open("https://shop.example/thanks", { before: `${came(`/thanks?session_id=${LIVE}`)}${QUEUE};frondsight("page", "/thanks")` }).sent)).not.toContain("cs_live_");
    // Nothing leaves a page that said so, and a page that gave another address is counted without it.
    expect(open(`https://shop.example/thanks?session_id=${LIVE}`, { before: `${QUEUE};frondsight("page", null)` }).sent).toEqual([]); expect(JSON.stringify(open(`https://shop.example/thanks?session_id=${LIVE}`, { before: `${QUEUE};frondsight("page", "/thanks")` }).sent)).not.toContain("cs_live_");
  });
  it("counts clicks only of the kinds that were named", () => {
    const page = open("https://shop.example/", { data: { track: "outbound downloads" } });
    page.fire("click", link("https://other.example/x?secret=1").event); page.fire("click", link("https://shop.example/files/price-list.pdf").event); page.fire("click", link("https://shop.example/about").event);
    expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["outbound_link_clicked", { to: "other.example", path: "/x" }], ["file_downloaded", { file: "price-list.pdf", type: "pdf" }]]);
    const quiet = open("https://shop.example/"); quiet.fire("click", link("https://other.example/").event); expect(quiet.sent).toHaveLength(1);
  });
  it("counts a click on what is marked, with its details", () => {
    const icon = el("svg"), button = el("button", { "data-frondsight-event": "demo_opened", "data-frondsight-prop-place": "top", "data-frondsight-prop-room-size": "5", "data-frondsight-prop-empty": "" }, icon), page = open("https://shop.example/", { body: button });
    page.fire("click", click(icon)); page.fire("auxclick", click(icon, "auxclick", 1));
    expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["demo_opened", { place: "top", roomSize: "5" }]]);
  });
});

describe("where a visit came from", () => {
  it("is the first of four names in the address, and somebody who passed the link on is a partner", () => {
    const tags = (query: string) => { const [{ us, um }] = open(`https://shop.example/?${query}`).sent; return [us, um]; };
    expect(tags("source=x&via=anna&ref=hn&utm_source=news")).toEqual(["news", undefined]); expect(tags("source=x&via=anna&ref=hn")).toEqual(["hn", undefined]); expect(tags("source=x&via=anna")).toEqual(["anna", "partner"]); expect(tags("source=x")).toEqual(["x", undefined]);
    expect(tags("via=anna&utm_medium=email")).toEqual(["anna", "email"]); expect(tags("via=")).toEqual([undefined, undefined]);
  });
  it("is the site itself after a tagged link of its own, also where no page says which one linked to it", () => {
    const from = (trail?: (string | null)[], referrer = "") => open("https://shop.example/sale?utm_source=banner", { referrer, trail }).sent[0].r;
    // The same after a reload and a step back, because the page before is still that one.
    expect(from([null])).toBe("https://shop.example"); expect(from(["https://shop.example/", null])).toBe("https://shop.example");
    // The first page in the tab, also when it only sent the visitor on with the tags of an ad. Then a page that says who it is: the address was typed, or a link does not want to be known. And a browser that cannot tell.
    expect(from([])).toBeUndefined(); expect(from(["https://shop.example/"])).toBeUndefined(); expect(from([null, "https://shop.example/"])).toBeUndefined(); expect(from()).toBeUndefined();
    expect(from([null], "https://news.example/a")).toBe("https://news.example");
  });
});

describe("a link that leads away", () => {
  const all = { track: "outbound", hosts: "example.com example.org" }, clicks = (page: ReturnType<typeof open>) => page.sent.filter(message => message.n === "outbound_link_clicked").map(message => message.p);
  it("says where to, without what stands behind the question mark and what looks like a key", () => {
    const page = open("https://shop.example/", { data: { track: "outbound" } }); for (const to of ["https://partner.example/deals/spring?token=secret#me", "https://partner.example/invite/3f2b8c1e-1111-4222-8333-abcdefabcdef", "https://partner.example"]) page.fire("click", link(to).event);
    expect(clicks(page)).toEqual([{ to: "partner.example", path: "/deals/spring" }, { to: "partner.example", path: "/invite/:id" }, { to: "partner.example", path: "/" }]);
  });
  it("says only the host once somebody is signed in", () => {
    const page = open("https://app.example/", { data: { track: "outbound" } }), to = "https://meet.example/our-weekly-room"; page.api("identify", { userId: "u1" }); page.fire("click", link(to).event); expect(clicks(page)).toEqual([{ to: "meet.example" }]);
    page.api("reset"); page.fire("click", link(to).event); expect(clicks(page)[1]).toEqual({ to: "meet.example", path: "/our-weekly-room" });
  });
  it("is none between the hosts of the site", () => {
    const page = open("https://www.example.com/", { data: all }); for (const to of ["https://app.example.com/", "https://example.org/a", "https://badexample.com/", "https://example.com.evil.example/"]) page.fire("click", link(to).event);
    expect(clicks(page).map(({ to }) => to)).toEqual(["badexample.com", "example.com.evil.example"]);
  });
});

describe("signing in and out", () => {
  const known = `${QUEUE};frondsight("identify",{userId:"u1"});`;
  it("reads both ways to write an id, and what is known about a user goes by itself", () => {
    const page = open("https://app.example/"); page.api("identify", { user_id: 7, account_id: "org1", userProps: { role: "admin" }, accountProps: { plan: "pro" } }); expect(page.sent[1]).toMatchObject({ n: "$identify", uid: "7", aid: "org1", up: { role: "admin" }, p: { plan: "pro" } });
    page.api("identify", { userId: 7, accountId: "org1" }); expect(page.sent).toHaveLength(2);
    for (const nobody of [undefined, null, {}, { userId: 0 }, { userId: "" }, { userId: null, accountId: undefined }]) { const other = open("https://app.example/"); other.api("identify", nobody); expect(other.sent, JSON.stringify(nobody)).toHaveLength(1); }
  });
  it("ends the visit, at once and once more with the next page in case that got lost", () => {
    const page = open("https://app.example/", { before: known }); page.api("reset"); expect(page.sent.at(-1)).toMatchObject({ n: "$reset", uid: "u1" });
    page.go("/login"); expect(page.sent.at(-1)).toMatchObject({ n: "$pageview", end: 1 }); expect(page.sent.at(-1).uid).toBeUndefined(); page.go("/prices"); expect(page.sent.at(-1).end).toBeUndefined();
  });
  it("goes with the first page when that was not counted yet", () => {
    const page = open("https://app.example/", { before: `${QUEUE};frondsight("reset");` }); expect(page.sent).toHaveLength(1); expect(page.sent[0]).toMatchObject({ n: "$pageview", end: 1 }); page.go("/b"); expect(page.sent[1].end).toBeUndefined();
    // A page that is counted by hand and left before that tells it on the way out.
    const own = open("https://app.example/", { data: { auto: "false" }, before: `${QUEUE};frondsight("reset");` }); expect(own.sent).toEqual([]); own.hide(); expect(own.sent).toMatchObject([{ n: "$ping", end: 1 }]);
  });
  it("is told once for strangers, however often a page says it, and leaves nothing on the device", () => {
    const page = open("https://app.example/"); for (let i = 0; i < 5; i++) page.api("reset"); expect(page.names()).toEqual(["$pageview", "$reset"]); expect(page.storage.size).toBe(0);
    // Who agreed and never signed in stays recognised, and who signs out does not.
    const storage = new Map([["frondsight_id", "p1234567890123456"]]); open("https://app.example/", { storage }).api("reset"); expect(storage.size).toBe(1); open("https://app.example/", { storage, before: known }).api("reset"); expect(storage.size).toBe(0);
  });
});

describe("what a visitor agreed to", () => {
  it("is known from the tag where a banner loads the script only after a yes", () => {
    const page = open("https://shop.example/", { data: { consent: "given" } }), kept = page.storage.get("frondsight_id"); expect(page.sent).toMatchObject([{ n: "$pageview", vid: kept, vn: 1 }]);
    const next = open("https://shop.example/b", { data: { consent: "given" }, storage: page.storage }); expect(next.sent).toMatchObject([{ n: "$pageview", vid: kept }]); expect(next.sent[0].vn).toBeUndefined();
    for (const data of [{ consent: "" }, { consent: "asked" }]) expect(open("https://shop.example/", { data }).storage.size).toBe(0);
    const careful = open("https://shop.example/", { gpc: true, storage: page.storage, data: { consent: "given" } }); expect(careful.storage.size).toBe(0); expect(careful.sent[0].vid).toBeUndefined();
  });
  it("does not change when a page says it again", () => { const page = open("https://shop.example/"); page.api("consent", true); page.api("consent", true); expect(page.names()).toEqual(["$pageview", "$ping"]); });
  it("can be that nothing is counted, with a switch on a page of the site", () => {
    const page = open("https://shop.example/", { storage: new Map([["frondsight_id", "p1234567890123456"]]) }); expect(page.api("ignored")).toBe(false); page.api("ignore"); expect(page.api("ignored")).toBe(true); page.go("/b"); page.api("track", "x"); page.api("consent", true); page.hide(); expect(page.sent).toHaveLength(1);
    expect([...page.storage]).toEqual([["frondsight_ignore", "1"]]); expect(open("https://shop.example/", { storage: page.storage }).sent).toEqual([]);
    page.turn(false); page.api("count"); expect(page.api("ignored")).toBe(false); page.go("/c"); expect(page.sent.at(-1).u).toBe("https://shop.example/c"); expect(page.storage.size).toBe(0);
  });
});

describe("one person on two hosts", () => {
  const hosts = { hosts: "example.com example.org" }, id = "49232860897379240012899640373301210841", agreed = () => new Map([["frondsight_id", id]]), stamp = (site = "s1", who = id, ago = 0) => `#frondsight_id_${site}_${who}_${(Date.now() - ago).toString(36)}`;
  const arrive = (hash: string, more: Options = {}) => open(`https://app.example.com/signup${hash}`, { data: hosts, referrer: "https://www.example.com/", ...more });
  it("takes the id along at the click, and never before", () => {
    const page = open("https://www.example.com/", { data: hosts, storage: agreed() }), app = link("https://app.example.com/signup?plan=pro#top"); expect(app.a.href).toBe("https://app.example.com/signup?plan=pro#top"); page.fire("click", app.event);
    expect(app.a.href).toMatch(new RegExp(`^https://app\\.example\\.com/signup\\?plan=pro#top#frondsight_id_s1_${id}_[0-9a-z]+$`)); page.pass(1_000); expect(app.a.href).toBe("https://app.example.com/signup?plan=pro#top");
    // Pressed twice, it is put back as it was before the first time.
    page.fire("click", app.event); page.pass(300); page.fire("click", app.event); page.pass(1_000); expect(app.a.href).toBe("https://app.example.com/signup?plan=pro#top");
    for (const to of ["https://example.org/", "https://blog.example.org/a"]) { const other = link(to); page.fire("auxclick", { ...other.event, button: 1 }); expect(other.a.href).toMatch(/#frondsight_id_s1_/); }
    for (const to of ["https://www.example.com/b", "https://badexample.com/", "https://example.com.evil.example/", "mailto:a@example.com"]) { const other = link(to); page.fire("click", other.event); expect(other.a.href).toBe(to); }
  });
  it("goes along with a form that leads to the other host, and with no other form", () => {
    const page = open("https://www.example.com/", { data: hosts, storage: agreed() }), sends = (action?: string) => { const form = el("form", action === undefined ? {} : { action }); page.fire("submit", { target: form }); return form; };
    const form = sends("https://app.example.com/signup?plan=pro"); expect(form.getAttribute("action")).toMatch(new RegExp(`^https://app\\.example\\.com/signup\\?plan=pro#frondsight_id_s1_${id}_[0-9a-z]+$`)); page.pass(1_000); expect(form.getAttribute("action")).toBe("https://app.example.com/signup?plan=pro");
    for (const to of [undefined, "", "/search", "https://www.example.com/search", "https://lists.example.net/join"]) expect(sends(to).getAttribute("action")).toBe(to ?? null);
  });
  it("knows the domains however somebody writes them into the tag, and no name that is less than a domain", () => {
    const page = open("https://www.example.com/", { data: { hosts: " https://Example.com/shop, .example.org *.example.net åre.example com localhost" }, storage: agreed() }), goes = (to: string) => page.api("link", to) !== to;
    for (const to of ["https://app.example.com/", "https://example.org/", "https://a.example.net/", "https://xn--re-xia.example/", "https://blog.åre.example/"]) expect(goes(to), to).toBe(true); for (const to of ["https://other.com/", "http://localhost/", "https://example/"]) expect(goes(to), to).toBe(false);
  });
  it("leaves every address as it is without a yes", () => {
    const page = open("https://www.example.com/", { data: hosts }), app = link("https://app.example.com/signup"); page.fire("click", app.event); expect(app.a.href).toBe("https://app.example.com/signup"); expect(page.api("link", "https://app.example.com/signup")).toBe("https://app.example.com/signup");
    const other = open("https://www.example.com/", { storage: agreed() }); expect(other.api("link", "https://app.example.com/")).toBe("https://app.example.com/");
  });
  it("gives an address with it to code that opens the page by itself", () => {
    const page = open("https://www.example.com/a/", { data: hosts, storage: agreed() }); expect(page.api("link", "https://app.example.com/")).toMatch(/^https:\/\/app\.example\.com\/#frondsight_id_s1_/); for (const same of ["/b", "https://elsewhere.example/", "not an address:", undefined]) expect(page.api("link", same)).toBe(same);
    // Twice is once.
    expect(page.api("link", page.api("link", "https://app.example.com/"))).toMatch(/^[^#]+#frondsight_id_[^#]+$/);
  });
  it("is taken in on arrival, and out of the address before anything is counted", () => {
    const page = arrive(stamp()); expect(page.storage.get("frondsight_id")).toBe(id); expect(page.sent).toMatchObject([{ n: "$pageview", vid: id, u: "https://app.example.com/signup" }]); expect(page.sent[0].vn).toBeUndefined(); expect(page.window.location.href).toBe("https://app.example.com/signup");
    const part = arrive(`#plans${stamp()}`); expect(part.window.location.href).toBe("https://app.example.com/signup#plans");
    const route = arrive(`#/orders${stamp()}`, { data: { ...hosts, hash: "true" } }); expect(route.sent[0].u).toBe("https://app.example.com/signup/orders"); expect(route.window.location.hash).toBe("#/orders");
  });
  it("counts for nothing when it is old, was written by somebody else or meets a no, and is taken out all the same", () => {
    const cases: [string, string, Options?][] = [
      ["a link that somebody copied", stamp(), { referrer: "" }], ["a link on another site", stamp(), { referrer: "https://news.example/" }], ["a host that only looks like one", stamp(), { referrer: "https://badexample.com/" }], ["from later on", stamp("s1", id, -121_000)], ["too old", stamp("s1", id, 121_000)], ["of another site", stamp("s2")], ["an id that no script made", stamp("s1", "short")],
      ["Global Privacy Control", stamp(), { gpc: true }], ["left out", stamp(), { storage: new Map([["frondsight_ignore", "1"]]) }], ["a no in the banner of this host", stamp(), { before: `${QUEUE};frondsight("consent",false);` }],
    ];
    for (const [why, hash, more] of cases) { const page = arrive(hash, more); expect(page.storage.has("frondsight_id"), why).toBe(false); expect(page.window.location.href, why).toBe("https://app.example.com/signup"); expect([page.sent[0]?.vid, page.sent[0]?.vn], why).toEqual([undefined, undefined]); }
    const own = arrive(stamp(), { storage: new Map([["frondsight_id", "p1234567890123456"]]) }); expect(own.sent[0]).toMatchObject({ vid: "p1234567890123456" }); expect(own.sent[0].vn).toBeUndefined();
    // The same goes for a tag that names no hosts.
    const alone = arrive(stamp(), { data: {} }); expect(alone.window.location.href).toBe("https://app.example.com/signup"); expect(alone.sent).toHaveLength(1); expect(alone.sent[0].vid).toBeUndefined(); expect(alone.storage.size).toBe(0);
  });
  it("leaves the address before the page's own scripts read it, and is a name that they can look up", () => {
    const page = arrive(`#plans${stamp()}`, { split: "yes" }); expect(page.window.location.href).toBe("https://app.example.com/signup#plans"); expect(page.sent).toEqual([]); expect(stamp()).toMatch(/^#[a-z][\w-]*$/);
    // A part of the page with a similar name stays.
    for (const hash of ["#frondsight", "#frondsight_visit", "#plans"]) expect(arrive(hash).window.location.hash).toBe(hash);
  });
  it("does not come back with a router that read the address before", async () => {
    const clean = "https://app.example.com/signup", notes = (page: { window: any }) => JSON.parse(JSON.stringify(page.window.history.state));
    // Next.js: it writes the address that it knows with every page, and hears of another one only when its own mark is not on the state.
    const next = `var known = location.href, own = history.replaceState; history.state = { __NA: true, tree: [1] }; history.replaceState = (state, _, to) => { if (state && state.__NA) return own(state, _, to); if (to) known = to; own({ ...state, __NA: history.state && history.state.__NA, tree: [1] }, _, to); };`;
    for (const split of [undefined, "yes"] as const) for (const part of ["", "#plans"]) { const page = arrive(part + stamp(), { before: next, split }); if (split) await page.arrive(); expect(page.window.known).toBe(clean + part); expect(page.window.location.href).toBe(clean + part); expect(notes(page)).toEqual({ __NA: true, tree: [1] }); }
    // A Next.js that does not listen yet keeps its mark, or it would load the page anew when somebody comes back to it.
    expect(notes(arrive(stamp(), { before: "history.state = { __NA: true, tree: [1] }" }))).toEqual({ __NA: true, tree: [1] });
    // Vue and the older router of Next.js keep the address among their notes.
    expect(notes(arrive(`#plans${stamp()}`, { before: `history.state = { back: null, current: "/signup" + location.hash, position: 3, scroll: { top: 1 } }` }))).toEqual({ back: null, current: "/signup#plans", position: 3, scroll: { top: 1 } });
    // Whoever writes it back all the same meets the script once more, and nothing counts twice. That has an end, so nobody quarrels for ever.
    const old = arrive(stamp(), { before: "var known = location.href" }), again = () => { old.window.history.replaceState(null, "", old.window.known); return old.window.location.href; };
    for (let time = 0; time < 20; time++) expect(again()).toBe(clean); expect(again()).toBe(old.window.known); expect(old.names()).toEqual(["$pageview"]);
  });
  it("touches nothing where nobody keeps the address", async () => {
    const calls = `var calls = []; { const own = history.replaceState; history.replaceState = (...args) => { calls.push(args[2]); own(...args); }; }`, page = arrive(stamp(), { before: calls }); expect(page.window.calls).toEqual(["https://app.example.com/signup"]);
    // An address that the page gave holds, although this one was looked at a second later.
    const slow = arrive(stamp(), { split: "yes", before: `${QUEUE};frondsight("page","/booking");` }); slow.pass(1_000); await slow.arrive(); expect(slow.sent.map(message => message.u)).toEqual(["https://app.example.com/booking", "https://app.example.com/booking"]);
  });
  it("sends the browser to the part of the page that it did not find, and the router keeps its notes", () => {
    const body = el("body", {}, el("h2", { id: "plans" })), page = arrive(`#plans${stamp()}`, { body, before: `history.state = { key: "a" }` }); expect(page.went).toEqual(["https://app.example.com/signup#plans"]); expect(page.window.history.state).toEqual({ key: "a" });
    for (const hash of [stamp(), `#prices${stamp()}`, `#/plans${stamp()}`, "#plans"]) expect(arrive(hash, { body }).went, hash).toEqual([]);
  });
  it("is no page of an app that has its pages behind #, also where its router makes one of it", () => {
    const made = stamp().replace("#", "#/"), page = arrive(made, { data: { ...hosts, hash: "true" }, before: `var heard = 0; history.state = { current: location.hash.slice(1), position: 1 }; addEventListener("hashchange", () => heard++);` }), told = () => JSON.stringify(page.sent);
    expect(page.storage.get("frondsight_id")).toBe(id); expect(page.window.location.href).toBe("https://app.example.com/signup"); expect(page.window.history.state).toEqual({ current: "/", position: 1 }); expect(page.window.heard).toBe(1);
    // It is slow, and writes it back when it is done. The app looks once more, and the id never stands in the name of a page.
    page.window.history.replaceState(null, "", `/signup${made}`); expect(page.window.location.href).toBe("https://app.example.com/signup"); expect(page.window.heard).toBe(2); expect(page.names()).toEqual(["$pageview"]); expect(told()).not.toContain("frondsight_id_");
    page.go(`/signup#/orders${stamp()}`); expect(page.sent.at(-1).u).toBe("https://app.example.com/signup/orders"); expect(page.window.location.hash).toBe("#/orders"); expect(told()).not.toContain("frondsight_id_");
  });
  it("lets an app that has its pages behind # look again, because it may have been faster", () => {
    const listens = `var heard = []; for (const name of ["popstate", "hashchange"]) addEventListener(name, () => heard.push(name + " " + location.hash));`, heard = (hash: string, data = {}) => arrive(hash, { before: listens, data: { ...hosts, ...data } }).window.heard;
    expect([...heard(`#/orders${stamp()}`)]).toEqual(["popstate #/orders", "hashchange #/orders"]); expect([...heard(stamp(), { hash: "true" })]).toEqual(["popstate ", "hashchange "]);
    for (const hash of [stamp(), `#plans${stamp()}`, "#/orders"]) expect([...heard(hash)], hash).toEqual([]);
  });
});

describe("what stands behind #", () => {
  it("is a page where it names a part, and never when it can hold something else", () => {
    const of = (hash: string, kind = "all") => open(`https://shop.example/${hash}`, { data: { hash: kind } }).sent[0].u.slice(20); expect(of("#pricing")).toBe("/%23pricing"); expect(of("#faq/refunds_2")).toBe("/%23faq/refunds_2"); expect(of("#!/orders/open?x=1")).toBe("/orders/open"); expect(of("#/orders")).toBe("/orders");
    for (const secret of ["#gsc.q=anna", "#access_token=abc", "#a&b", "#anna@example.com", "#a%20b", "#", `#${"x".repeat(61)}`, "#:~:text=hello"]) expect(of(secret), secret).toBe("/"); expect(of("#9f8e7d6c5b4a39281706")).toBe("/%23:id"); expect(of("#pricing", "true")).toBe("/"); expect(of("#pricing", "false")).toBe("/");
  });
  it("is the same page as before where a router only adds #/ to the address", () => { const page = open("https://shop.example/app", { data: { hash: "true" } }); for (const to of ["/app#/", "/app#!/", "/app#/orders", "/app#/"]) page.go(to); expect(page.sent.map(message => message.u.slice(20))).toEqual(["/app", "/app/orders", "/app"]); });
  it("counts again when it changes, and not when it stays", () => { const page = open("https://shop.example/", { data: { hash: "all" } }); page.go("/#pricing"); page.go("/#pricing"); page.go("/#gsc.q=x"); page.go("/#gsc.q=y"); page.go("/about"); expect(page.sent.map(message => message.u.slice(20))).toEqual(["/", "/%23pricing", "/", "/about"]); });
});

describe("a page that nobody visits", () => {
  it("is one in a frame of another site, unless the tag says so", () => { expect(open("https://shop.example/", { frame: true }).sent).toEqual([]); expect(open("https://shop.example/", { frame: true, data: { frames: "true" } }).sent).toHaveLength(1); expect(open("https://shop.example/", { frame: true, data: { frames: "false" } }).sent).toEqual([]); });
  it("is a file that somebody opens from their disk", () => { expect(open("file:///home/anna/shop.html").sent).toEqual([]); });
});

describe("a form with the name of an event", () => {
  it("counts when it is sent, and not at every click in it", () => {
    const button = el("button"), form = el("form", { "data-frondsight-event": "newsletter_joined", "data-frondsight-prop-place": "footer" }, el("input", { name: "email", value: "anna@example.com" }), button), page = open("https://shop.example/", { body: form });
    page.fire("click", click(form.children[0])); page.fire("click", click(button)); expect(page.sent).toHaveLength(1); page.fire("submit", { target: form }); expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["newsletter_joined", { place: "footer" }]]);
    // A button in it with a name of its own is a click.
    const inner = el("button", { "data-frondsight-event": "plan_compared" }), other = open("https://shop.example/", { body: el("form", { "data-frondsight-event": "sent" }, inner) }); other.fire("click", click(inner)); expect(other.names()).toEqual(["$pageview", "plan_compared"]);
  });
});

describe("whether somebody looks at the page", () => {
  it("is said from the first second in view or the first touch on, and not before", () => {
    const page = open("https://shop.example/"); page.api("track", "early"); page.pass(999); page.api("track", "still"); page.pass(1); page.api("track", "late"); expect(page.sent.map(message => message.g)).toEqual([undefined, undefined, undefined, 2]);
    for (const touch of ["pointerdown", "keydown"]) { const other = open("https://shop.example/"); other.fire(touch); other.api("track", "x"); expect(other.sent[1].g).toBe(2); }
    // Time in a tab behind others is none.
    const behind = open("https://shop.example/", { hidden: true }); behind.pass(60_000); behind.api("track", "x"); expect(behind.sent[1].g).toBeUndefined(); behind.turn(false); behind.pass(500); behind.hide(); behind.pass(5_000); behind.api("track", "x"); expect(behind.sent.at(-1).g).toBeUndefined();
  });
  it("sends once more what the server wants to hear from somebody, under the same name", async () => {
    const answer = (message: any) => (message.g ? undefined : AGAIN), page = open("https://shop.example/?utm_source=news", { answer }); await settle(); expect(page.sent).toHaveLength(1); page.pass(1_000); await settle(); expect(page.sent[1]).toEqual({ ...page.sent[0], g: 1 }); page.pass(9_000); await settle(); expect(page.sent).toHaveLength(2);
    // Also when the answer comes after the first touch, ten at most, and never from a page that nobody looked at.
    const quick = open("https://shop.example/", { answer }); quick.fire("pointerdown"); await settle(); expect(quick.sent.map(message => message.g)).toEqual([undefined, 1]);
    const many = open("https://shop.example/", { answer }); for (let i = 0; i < 20; i++) many.api("track", "x"); await settle(); many.pass(1_000); await settle(); expect(many.sent.filter(message => message.g === 1)).toHaveLength(10);
    const behind = open("https://shop.example/", { answer, hidden: true }); behind.pass(60_000); await settle(); expect(behind.sent).toHaveLength(1);
  });
});

describe("ids of clicks on ads", () => {
  const url = "https://shop.example/?gclid=Cj0KCQiA&WBRAID=CkgKCQ&fbclid=IwAR0&msclkid=", kept = () => new Map([["frondsight_id", "p1234567890123456"]]);
  it("leave the browser only when the tag asks for them and the visitor agreed, and once", () => {
    const data = { "clickIds": "true" }; expect(open(url, { data }).sent[0].ids).toBeUndefined(); expect(open(url, { storage: kept() }).sent[0].ids).toBeUndefined();
    const page = open(url, { data, storage: kept() }); expect(page.sent[0].ids).toEqual({ gclid: "Cj0KCQiA", wbraid: "CkgKCQ" }); page.go("/b"); expect(page.sent[1].ids).toBeUndefined(); expect(CLICK_IDS).not.toContain("fbclid");
  });
  it("come along when the yes comes later on the page they arrived on, and not any more after that", () => {
    const page = open(url, { data: { clickIds: "true" } }); page.api("consent", true); expect(page.sent[1]).toMatchObject({ n: "$ping", vn: 1, ids: { gclid: "Cj0KCQiA" } });
    const later = open(url, { data: { clickIds: "true" }, gpc: true }); later.api("consent", true); expect(JSON.stringify(later.sent)).not.toContain("Cj0KCQiA");
  });
});

describe("trying it out", () => {
  const data = { debug: "true" };
  it("says of each message what became of it, and why something was left out", async () => {
    const answers: Record<string, any> = { $pageview: ["ok"], a: ["ok", "The property email is left out: it can name a person. Größe"], b: ["host", "www.shop.example is not on the list."], c: ["invalid", "The name is missing."], d: 503, e: 0, f: AGAIN }, page = open("https://shop.example/", { data, answer: message => answers[message.n] });
    for (const name of ["a", "b", "c", "d", "e", "f"]) page.api("track", name); await settle(); expect(page.said).toEqual([
      "[frondsight] $pageview arrived.", "[frondsight] a arrived. The property email is left out: it can name a person. Größe", "[frondsight] b was left out. www.shop.example is not on the list.", "[frondsight] c was turned away. The name is missing.", "[frondsight] d was answered with 503.",
      "[frondsight] e did not arrive. A blocker in this browser or the network stopped it.", "[frondsight] f waits until somebody looks at this page for a second or touches it.",
    ]);
    expect(open("https://shop.example/").said).toEqual([]);
  });
  it("says that the name of an event needs a word before it, because other scripts take it right there", () => {
    const page = open("https://shop.example/", { data }); page.api("signup_completed", { plan: "pro" }); expect(page.said).toEqual(['[frondsight] frondsight("signup_completed") does nothing. An event is counted with frondsight("track", "signup_completed").']); expect(page.names()).toEqual(["$pageview"]);
    const quiet = open("https://shop.example/"); quiet.api("signup_completed"); quiet.api("reset"); quiet.api("link", "/x"); expect(quiet.said).toEqual([]);
  });
  it("says why nothing was sent", () => {
    expect(open("https://shop.example/", { data, robot: true }).said).toEqual(["[frondsight] $pageview was not sent. A program steers this browser."]); expect(open("https://shop.example/", { data, frame: true }).said[0]).toMatch(/data-frames/); expect(open("http://localhost:3000/", { data }).said.at(-1)).toMatch(/not sent.*data-local/);
    expect(open("https://shop.example/", { data, storage: new Map([["frondsight_ignore", "1"]]) }).said[0]).toMatch(/frondsight=count/); const page = open("https://shop.example/", { data }); page.api("page", null); page.api("track", "x"); expect(page.said.at(-1)).toMatch(/x was not sent.*frondsight\("page", null\)/);
    expect(open("https://shop.example/", { data: { site: "" } }).said[0]).toMatch(/data-site is missing/);
  });
  it("takes a page for a local one by its address alone, also when nothing may be sent from it", async () => {
    // The first file waits for the second one. A page can say in the meantime that it does not count.
    const quiet = async (data: Record<string, string>, url = "https://shop.example/", more: Options = {}) => { const page = open(url, { data, split: "yes", before: `${QUEUE}; frondsight("page", null)`, ...more }); page.api("track", "x"); await page.arrive(); page.api("track", "y"); expect(page.sent).toEqual([]); return page.said; };
    expect(await quiet({ track: "seen" })).toEqual([]); expect(await quiet({ debug: "true" })).toEqual(["x", "y"].map(name => `[frondsight] ${name} was not sent. The page said that nothing may be sent from it, with frondsight("page", null).`));
    const local = '[frondsight] Visits here are not counted. Add data-local="true" to the script tag to try it out.'; expect(await quiet({}, "http://localhost:3000/")).toEqual([local]);
    // In a frame of another site the frame is the first thing to say, and where the tag allows it the address.
    expect(open("http://localhost:3000/", { frame: true }).said).toEqual([]); expect(open("http://localhost:3000/", { frame: true, data: { frames: "true" } }).said).toEqual([local]);
    expect(open("http://localhost:3000/", { frame: true, data: { frames: "true", debug: "true" } }).said.at(-1)).toMatch(/^\[frondsight\] \$pageview was not sent\..*data-local/);
  });
  it("does not say that a message was lost when only its answer is kept from the page", async () => {
    const say = async (api: string | undefined, answer: Options["answer"]) => { const page = open("https://app.shop.example/", { data: { debug: "true", ...(api && { api }) }, answer }); await settle(); return page.said.join(); };
    const other = "https://www.shop.example/stats/e", lost = /did not arrive\. A blocker/, unsure = /got no answer\. .*data-api keeps its answers from other sites, and then it arrived all the same\.$/;
    for (const api of [undefined, "/stats/e", "https://app.shop.example/stats/e"]) expect(await say(api, () => 0), String(api)).toMatch(lost); expect(await say(other, () => 0)).toMatch(unsure);
    // A server that builds an answer of its own can leave out what we said. An empty word stands for that.
    for (const api of ["/stats/e", other]) expect(await say(api, () => ["" as string])).toMatch(/went out\. The server in data-api does not pass on what became of it\.$/); expect(await say(other, () => ["ok"])).toMatch(/arrived\.$/); expect(await say(other, () => ["a word of a newer server"])).toMatch(/arrived\.$/);
  });
  it("says what became of an id from another domain, because that hangs on many things", () => {
    const id = "49232860897379240012899640373301210841", came = (more: Options = {}, { site = "s1", ago = 0 } = {}) => {
      const page = open(`https://app.example.com/#frondsight_id_${site}_${id}_${(Date.now() - ago).toString(36)}`, { referrer: "https://www.example.com/", ...more, data: { ...data, hosts: "example.com", ...more.data } }); page.pass(1); return page.said.filter(line => /An id came along/.test(line)).join().replace("[frondsight] An id came along from another domain. ", "");
    };
    expect(came()).toBe("This visitor is the same on both."); expect(came({ storage: new Map([["frondsight_id", id]]) })).toBe("This visitor is the same on both."); expect(came({ data: { debug: "" } })).toBe("This visitor is the same on both."); expect(came({ data: { debug: "false" } })).toBe("");
    expect(came({}, { site: "s2" })).toBe("It was not taken. It comes from a page with another data-site."); expect(came({ referrer: "" })).toBe("It was not taken. The browser does not say which page linked here."); expect(came({ data: { hosts: "example.org" } })).toBe("It was not taken. data-hosts does not name www.example.com."); expect(came({}, { ago: 121_000 })).toBe("It was not taken. It is older than two minutes.");
    expect(came({ storage: new Map([["frondsight_id", "7654321076543210"]]) })).toBe("It was not taken. This browser has one of its own."); for (const no of [{ gpc: true }, { storage: new Map([["frondsight_ignore", "1"]]) }, { before: `${QUEUE};frondsight("consent", false)` }]) expect(came(no)).toBe("It was not taken. This visitor said no here.");
  });
});

describe("a page that was written for DataFast", () => {
  const MOVED = built("f-moved.js"), WAITS = "window.datafast = window.datafast || function () { window.datafast.q = window.datafast.q || []; window.datafast.q.push(arguments); };";
  /** What their script does with its name: it takes the calls that waited, puts itself there, takes the queue away and then says to itself what waited. */
  const THEIRS = "window.heard = []; (() => { const waits = window.datafast && window.datafast.q && Array.isArray(window.datafast.q) ? window.datafast.q.map(one => Array.from(one)) : []; const own = (...args) => { window.heard.push(args[0]); return 'theirs'; }; own.replay = { start() {} }; window.datafast = own; window.datafast.q && delete window.datafast.q; for (const one of waits) own.apply(null, one); })();";
  const goals = (page: ReturnType<typeof open>) => page.sent.filter(message => !message.n.startsWith("$")).map(message => message.n), later = (page: ReturnType<typeof open>, code: string) => runInNewContext(code, page.window);
  it("counts what its code says, also what it said before anything was there", () => {
    const page = open("https://shop.example/", { before: `${QUEUE};${WAITS} datafast("early", { plan: "pro" });${MOVED};datafast("signup")` }); page.window.datafast("checkout", { product_id: "prod_1" });
    expect(page.sent.map(({ n, p }) => [n, p])).toEqual([["early", { plan: "pro" }], ["signup", undefined], ["$pageview", undefined], ["checkout", { product_id: "prod_1" }]]);
    // Without the line for the calls that wait, without ours, and with this file after the script.
    const bare = open("https://shop.example/", { before: MOVED }); bare.window.datafast("signup"); expect(goals(bare)).toEqual(["signup"]); const after = open("https://shop.example/"); later(after, MOVED); later(after, MOVED); after.window.datafast("signup"); expect(goals(after)).toEqual(["signup"]);
    // A payment comes from whoever took it, and nonsense is nothing.
    for (const nothing of [["payment", { email: "x" }], [""], [undefined], [{}]]) after.window.datafast(...nothing); expect(goals(after)).toEqual(["signup"]);
  });
  it("lets both scripts hear every call once while theirs is still there, whichever comes first", () => {
    const first = open("https://shop.example/", { before: `${QUEUE};${WAITS} datafast("early");${MOVED}` }); first.window.datafast("between"); later(first, THEIRS); expect(first.window.datafast("late")).toBe("theirs"); later(first, WAITS); first.window.datafast("last");
    expect(goals(first)).toEqual(["early", "between", "late", "last"]); expect([...first.window.heard]).toEqual(["early", "between", "late", "last"]); expect(first.window.datafast.replay).toBeDefined(); expect(first.window.datafast.q).toBeUndefined();
    const second = open("https://shop.example/", { before: `${QUEUE};${WAITS} datafast("early");${THEIRS}${MOVED}` }); second.window.datafast("late"); expect(goals(second)).toEqual(["late"]); expect([...second.window.heard]).toEqual(["early", "late"]); expect(second.window.datafast.replay).toBeDefined();
    // What cannot be sent here still reaches them.
    const circle: any = {}; circle.self = circle; first.window.datafast("circle", circle); expect(first.window.heard.at(-1)).toBe("circle");
  });
  it("signs somebody in by the id, and keeps the name, the picture and the email address in the browser", () => {
    const page = open("https://shop.example/", { before: `${QUEUE};${MOVED}` }), who = { user_id: "u1", name: "Anna Berg", image: "https://pictures.example/anna.jpg", email: "anna@example.com", plan: "pro" };
    page.window.datafast("identify", who); expect(page.sent[1]).toMatchObject({ n: "$identify", uid: "u1", up: { plan: "pro" } }); expect(JSON.stringify(page.sent)).not.toMatch(/Anna|anna/);
    // Many say it at every load, and some before they know who it is.
    page.window.datafast("identify", { name: "Anna Berg" }); page.window.datafast("identify"); page.window.datafast("identify", { user_id: "u1", name: "Anna Berg" }); expect(page.sent).toHaveLength(2); page.window.datafast("signup"); expect(page.sent[2].uid).toBe("u1");
  });
  it("counts a click on what it marks, with the details under the names they have there", () => {
    const button = el("button", { "data-fast-goal": " initiate_checkout ", "data-fast-goal-plan-type": "pro", "data-fast-goal-price": "49" }, el("span")), both = el("button", { "data-fast-goal": "old", "data-frondsight-event": "new" }), page = open("https://shop.example/", { before: MOVED });
    page.fire("click", click(button.children[0])); page.fire("click", click(both)); page.fire("click", click(el("p"))); page.fire("click", { target: {} });
    expect(page.sent.slice(1).map(({ n, p }) => [n, p])).toEqual([["initiate_checkout", { plan_type: "pro", price: "49" }], ["new", {}]]);
  });
  it("counts what somebody has in sight, once in a page view", () => {
    const part = el("section", { "data-fast-scroll": "viewed_pricing", "data-fast-scroll-place": "home" }), slow = el("section", { "data-fast-scroll": "slow", "data-fast-scroll-threshold": "0.8", "data-fast-scroll-delay": "2000" }), edge = el("section", { "data-fast-scroll": "edge", "data-fast-scroll-threshold": "0" }), ours = el("section", { "data-fast-scroll": "old", "data-frondsight-seen": "new" });
    const page = open("https://shop.example/", { before: MOVED, body: el("body", {}, part, slow, edge, ours) }); expect(page.watched.size).toBe(4);
    page.show(part, 0.4); expect(goals(page)).toEqual([]); page.show(part, 0.5); page.show(part, 0); page.show(part, 1); expect(goals(page)).toEqual(["viewed_pricing"]); expect(page.sent[1].p).toEqual({ place: "home" });
    page.show(slow, 0.7); page.pass(2_000); page.show(slow, 0.8); page.pass(1_999); expect(goals(page)).toHaveLength(1); page.pass(1); expect(goals(page)[1]).toBe("slow"); page.show(edge, 0.01); expect(goals(page)[2]).toBe("edge"); page.show(ours, 1); page.pass(1_000); expect(goals(page)[3]).toBe("new");
    // An app that goes to another page and shows the same part again.
    page.change(); page.pass(500); page.show(part, 1); expect(goals(page)).toHaveLength(4); page.go("/other"); page.change(); page.pass(500); page.show(part, 1); expect(goals(page).slice(4)).toEqual(["viewed_pricing"]);
  });
  it("does not count a part twice when the script comes later than this file", () => {
    const part = el("section", { "data-fast-scroll": "viewed_pricing" }), body = el("body", {}, part), page = open("https://shop.example/", { early: true, hidden: false, before: `${QUEUE};${MOVED}`, body });
    page.show(part, 1); page.window.document.prerendering = false; page.fire("prerenderingchange"); page.change(); page.pass(500); page.show(part, 1); expect(goals(page)).toEqual(["viewed_pricing"]);
  });
});

describe("the two files", () => {
  const hosts = { hosts: "example.com" }, ID = "49232860897379240012899640373301210841", mark = `#frondsight_id_s1_${ID}_${Date.now().toString(36)}`;
  it("keeps the first small, and it asks for the second only where a page needs it", () => {
    const size = brotliCompressSync(built("f.js")).length; expect(size, "bytes of /f.js with brotli").toBeLessThan(ROOM);
    const asks = (more: Options = {}, url = "https://www.example.com/") => open(url, { split: "yes", ...more }).brought.length; expect(asks()).toBe(0);
    const plain: Record<string, string>[] = [{ track: "leads outbound" }, { payments: "true" }, { hash: "true" }, { auto: "false" }, { consent: "given" }, { frames: "true" }, { api: "/x" }], more: Record<string, string>[] = [hosts, { hash: "all" }, { clickIds: "true" }, { debug: "true" }, { track: "seen" }, { track: "downloads" }, { track: "leads forms" }, { site: "" }];
    for (const data of plain) expect(asks({ data }), JSON.stringify(data)).toBe(0); for (const data of more) expect(asks({ data }), JSON.stringify(data)).toBe(1);
    expect(asks({ body: el("body", {}, el("p", { "data-frondsight-seen": "x" })) })).toBe(1); expect(asks({}, "http://localhost:3000/")).toBe(1); expect(open("https://www.example.com/", { split: "yes", data: hosts }).brought).toEqual(["https://stats.example.com/f-more.js"]);
  });
  it("come packed to every browser that takes them so", async () => {
    const { beforeFiles } = await config.rewrites!() as { beforeFiles: { source: string; has?: { value?: string }[]; destination: string }[] }, [{ has, destination }] = beforeFiles, takes = (header: string) => new RegExp(`^${has![0].value}$`).test(header); expect(destination).toBe("/:file.js.br");
    for (const header of ["br", "gzip, deflate, br, zstd", "gzip,br", "br;q=1.0, gzip;q=0.8", "gzip, br;q=0.5", "br; q=0.5, gzip", "br ; q=1"]) expect(takes(header), header).toBe(true); for (const header of ["", "gzip, deflate", "br;q=0, gzip", "gzip, br;q=0.0", "br; q=0, gzip", "gzip, br ;  q=0.000", "x-br", "brx"]) expect(takes(header), header).toBe(false);
  });
  it("counts at once, and waits only where an address has to be looked at before", async () => {
    expect(open("https://app.example.com/", { split: "yes", data: hosts }).sent).toHaveLength(1);
    const page = open(`https://app.example.com/a${mark}`, { split: "yes", data: hosts, referrer: "https://www.example.com/" }); page.api("track", "early"); expect(page.sent).toEqual([]); page.pass(999); expect(page.sent).toEqual([]); await page.arrive(); expect(page.sent).toMatchObject([{ n: "early", vid: ID }, { n: "$pageview", vid: ID }]); expect(page.sent.map(message => message.vn)).toEqual([undefined, undefined]); page.pass(1); expect(page.sent).toHaveLength(2);
    const part = open("https://shop.example/#pricing", { split: "yes", data: { hash: "all" } }); expect(part.sent).toEqual([]); await part.arrive(); expect(part.sent[0].u).toBe("https://shop.example/%23pricing");
  });
  it("counts as usual when the second is late or never comes", async () => {
    for (const split of ["yes", "never"] as const) {
      const page = open(`https://app.example.com/a${mark}`, { split, data: hosts, referrer: "https://www.example.com/" }); page.pass(1_000); expect(page.sent).toHaveLength(1); expect(page.sent[0]).toMatchObject({ n: "$pageview", u: "https://app.example.com/a" }); expect(page.sent[0].vid).toBeUndefined();
      // What arrives after the page was counted moves the visit to the id, and counts nothing twice.
      await page.arrive(); expect(page.names()).toEqual(split === "yes" ? ["$pageview", "$ping"] : ["$pageview"]); if (split === "yes") { expect(page.sent[1]).toMatchObject({ vid: ID, vn: 2 }); page.api("track", "opened"); expect(page.sent[2]).toMatchObject({ vid: ID }); expect(page.sent[2].vn).toBeUndefined(); }
      // A no that the page said in the meantime holds.
      const no = open(`https://app.example.com/a${mark}`, { split, data: hosts, referrer: "https://www.example.com/", before: `${QUEUE};frondsight("consent",false);` }); no.pass(1_000); await no.arrive(); expect(no.names()).toEqual(["$pageview"]); expect(no.storage.size).toBe(0);
      const never = open(`https://app.example.com/a${mark}`, { split, data: hosts, referrer: "https://www.example.com/", gpc: true }); never.pass(1_000); await never.arrive(); expect(never.names()).toEqual(["$pageview"]); expect(never.storage.size).toBe(0);
      // Somebody who leaves before that is counted too.
      const left = open(`https://app.example.com/a${mark}`, { split, data: hosts }); left.hide(); expect(left.names()).toEqual(["$pageview", "$ping"]);
    }
    const part = open("https://shop.example/#pricing", { split: "yes", data: { hash: "all" } }); part.pass(1_000); await part.arrive(); part.window.history.replaceState(null, "", "/#pricing"); expect(part.sent.map(message => message.u)).toEqual(["https://shop.example/"]);
  });
});

describe("leads", () => {
  const lead = { "data-frondsight-lead": "Demo request", "data-frondsight-prop-plan": "pro" };
  const leads = (page: ReturnType<typeof open>) => page.sent.filter(message => message.n === "lead").map(message => message.p);

  it("count when the form is sent, also when the mark is around it, and the form hands on its visit", () => {
    const field = el("input", { name: "frondsight_visit", type: "hidden" }), form = el("form", {}, field, el("input", { name: "email", value: "anna@example.com" }), el("button")), around = el("div", lead, el("h2"), form), page = open("https://shop.example/demo", { body: around });
    page.fire("click", click(form.children[2])); page.fire("click", click(around.children[0])); expect(leads(page)).toEqual([]);
    page.fire("submit", { target: form }); expect(leads(page)).toEqual([{ kind: "Demo request", plan: "pro" }]);
    expect(field.value).toBe(page.window.frondsight.visit); expect(field.value).toBe(`fs_visit_${page.sent[0].k}`); expect(JSON.stringify(page.sent)).not.toContain("anna");
    const own = el("form", lead), other = open("https://shop.example/", { body: own }); other.fire("click", click(own)); other.fire("submit", { target: own }); expect(leads(other)).toHaveLength(1);
    // Every form with that field gets it, and only marked ones count.
    const plain = el("form", {}, el("input", { name: "frondsight_visit" })), quiet = open("https://shop.example/", { body: plain }); quiet.fire("submit", { target: plain }); expect(quiet.sent).toHaveLength(1); expect(plain.children[0].value).toMatch(/^fs_visit_/);
  });
  it("count when a marked link or button is clicked, once, and the text beside it does nothing", () => {
    const phone = el("a", { href: "tel:+46101234567", ...lead }), page = open("https://shop.example/", { body: phone, data: { track: "leads outbound" } });
    page.fire("click", click(phone)); page.fire("auxclick", click(phone, "auxclick", 1)); expect(leads(page)).toEqual([{ kind: "Demo request", plan: "pro" }]); expect(page.sent).toHaveLength(2);
    const text = el("p"), button = el("button", {}, el("span")), box = el("div", lead, text, button), other = open("https://shop.example/", { body: box });
    other.fire("click", click(text)); expect(leads(other)).toEqual([]); other.fire("click", click(button.children[0])); expect(leads(other)).toHaveLength(1);
  });
  it("count by themselves when asked to: phone and mail links with somebody at the other end", () => {
    const page = open("https://shop.example/", { data: { track: "leads" } });
    for (const href of ["tel:+46101234567", "mailto:hello@shop.example", "sms:+46101234567", "mailto:?subject=Look", "https://shop.example/about"]) page.fire("click", link(href).event);
    expect(leads(page)).toEqual([{ kind: "Phone" }, { kind: "Email" }, { kind: "Phone" }]); expect(JSON.stringify(page.sent)).not.toMatch(/4610|hello@/);
    const quiet = open("https://shop.example/"); quiet.fire("click", link("tel:+46101234567").event); expect(quiet.sent).toHaveLength(1);
  });
  it("count when a calendar or a form of another service says that somebody is done", () => {
    const said: [unknown, string | null][] = [
      [{ event: "calendly.event_scheduled", payload: {} }, "Booking"], [{ event: "calendly.date_and_time_selected" }, null], [{ originator: "CAL", type: "bookingSuccessfulV2", data: {} }, "Booking"], [{ originator: "CAL", type: "__iframeReady" }, null], [{ meetingBookSucceeded: true, meetingsPayload: {} }, "Booking"],
      [{ type: "hsFormCallback", eventName: "onFormSubmitted", id: "x" }, "Form"], [{ type: "hsFormCallback", eventName: "onFormReady" }, null], [{ type: "form-submit", embedId: "1", responseId: "2" }, "Form"], [{ type: "form-ready" }, null], [JSON.stringify({ event: "Tally.FormSubmitted", payload: {} }), "Form"], [JSON.stringify({ event: "Tally.FormLoaded" }), null],
      ["[iFrameSizer]message:0:0:false:true", null], ["true", null], [null, null], [7, null], [true, null], [["x", true], null],
    ];
    for (const [data, kind] of said) { const page = open("https://shop.example/", { data: { track: "leads" } }); page.fire("message", { data, source: null }); expect(leads(page), JSON.stringify(data)).toEqual(kind ? [{ kind }] : []); }
    const page = open("https://shop.example/", { data: { track: "leads" } }); page.fire("hs-form-event:on-submission:success", { detail: { formId: "1" } }); expect(leads(page)).toEqual([{ kind: "Form" }]);
  });
  it("go by the mark around the frame that said so, and need no other switch then", () => {
    const calendar = el("iframe"), other = el("iframe"), body = el("body", {}, el("div", { "data-frondsight-lead": "Newsletter" }, other), el("div", lead, calendar), el("div", { "data-frondsight-lead": "Callback" }, el("div", { "data-form-id": "1" })));
    const page = open("https://shop.example/", { body }); page.fire("message", { data: { event: "calendly.event_scheduled" }, source: calendar.contentWindow }); page.fire("message", { data: { event: "calendly.event_scheduled" }, source: { stranger: true } }); page.fire("hs-form-event:on-submission:success", {});
    expect(leads(page)).toEqual([{ kind: "Demo request", plan: "pro" }, { kind: "Callback" }]);
  });
  it("can be told by your own code, also before the script is there", () => {
    const page = open("https://shop.example/thanks", { before: "window.frondsight=function(){(frondsight.q=frondsight.q||[]).push(arguments)}; frondsight('lead', 'Demo request', { size: '5 rooms' });" });
    page.api("lead", "Callback"); expect(leads(page)).toEqual([{ kind: "Demo request", size: "5 rooms" }, { kind: "Callback" }]);
  });
  it("are counted by every piece of code that the page about leads gives, whatever they are called", () => {
    const origin = "https://stats.example.com", kind = 'Demo "now" & <b>later</b>', code = (key: string) => LEAD_TAGS.find(tag => tag.key === key)!.code(kind, origin, "s1"), told = (page: ReturnType<typeof open>) => page.sent.filter(message => message.n === "lead").map(message => message.p.kind);
    expect(LEAD_TAGS.map(tag => tag.key)).toEqual(["form", "phone", "embed", "page", "all"]);
    const [form] = read(code("form")), [phone] = read(code("phone")), [around] = read(code("embed")), frame = el("iframe"), page = open("https://shop.example/", { body: el("body", {}, form, phone, around) });
    page.fire("submit", { target: form }); page.fire("click", click(phone)); around.children.push(frame); frame.parent = around;
    page.fire("message", { data: { event: "calendly.event_scheduled" }, source: frame.contentWindow }); expect(told(page)).toEqual([kind, kind, kind]);
    const script = /^<script>([\s\S]*)<\/script>$/.exec(code("page"))![1]; expect(script).not.toContain("</"); expect(told(open("https://shop.example/thanks", { before: `${QUEUE};${script}` }))).toEqual([kind]);
    const [tag] = read(code("all")), plain = open("https://shop.example/", { data: tag.dataset, body: el("body", {}, frame) });
    plain.fire("click", link("tel:+4681234567").event); plain.fire("message", { data: "{\"event\":\"Tally.FormSubmitted\"}", source: frame.contentWindow }); expect(told(plain)).toEqual(["Phone", "Form"]);
    // The form also hands on the visit, so that the server can tell about the same lead.
    const [trail] = read(leadTrail(kind, "account").form); page.fire("submit", { target: trail }); expect(trail.children[0].value).toBe(page.window.frondsight.visit);
  });
});

describe("a part of a page that somebody sees", () => {
  const names = (page: ReturnType<typeof open>) => page.names().filter(name => name !== "$pageview");
  const part = (more = {}) => el("section", { "data-frondsight-seen": "pricing_seen", ...more }), shown = (...parts: any[]) => open("https://shop.example/", { body: el("body", {}, ...parts) });

  it("counts once in a page view, after a second in sight, with its properties", () => {
    const one = part({ "data-frondsight-prop-place": "home" }), page = shown(one); expect(page.watched.size).toBe(1);
    page.show(one, 0.4); page.pass(1_000); expect(names(page)).toEqual([]); page.show(one, 0.5); page.pass(999); page.show(one, 0.3); page.pass(1_000); expect(names(page)).toEqual([]);
    page.show(one, 0.5); page.pass(600); page.show(one, 0.9); page.pass(400); expect(names(page)).toEqual(["pricing_seen"]); expect(page.sent.at(-1).p).toEqual({ place: "home" }); expect(page.watched.size).toBe(0);
    page.change(); page.pass(500); expect(page.watched.size).toBe(0); page.go("/other"); expect(page.watched.size).toBe(1); page.show(one, 1); page.pass(1_000); expect(names(page)).toEqual(["pricing_seen", "pricing_seen"]); expect(page.sent.at(-1).u).toBe("https://shop.example/other");
  });
  it("finds parts that arrive later, and measures one that is larger than the window against the window", () => {
    const parts: any[] = [], page = open("https://shop.example/", { body: { querySelectorAll: () => parts } }); expect(page.watched.size).toBe(0);
    const tall = part(); parts.push(tall); page.change(); page.change(); expect(page.watched.size).toBe(0); page.pass(500); expect(page.watched.size).toBe(1);
    page.show(tall, 0.05, 6_000); page.pass(1_000); expect(names(page)).toEqual([]); page.show(tall, 0.07, 6_000); page.go("/next"); page.pass(1_000); expect(names(page)).toEqual([]); page.show(tall, 0.07, 6_000); page.pass(1_000); expect(names(page)).toEqual(["pricing_seen"]);
    // A wide table that scrolls to the side.
    const wide = part(), table = shown(wide); table.show(wide, 0.5, 100, 5_000); table.pass(1_000); expect(names(table)).toEqual(["pricing_seen"]);
  });
  it("takes how much and how long from the element", () => {
    const most = part({ "data-frondsight-seen-share": "0.8", "data-frondsight-seen-after": "3" }), page = shown(most); page.show(most, 0.79); page.pass(9_000); expect(names(page)).toEqual([]); page.show(most, 0.8); page.pass(2_999); expect(names(page)).toEqual([]); page.pass(1); expect(names(page)).toEqual(["pricing_seen"]);
    const percent = part({ "data-frondsight-seen-share": "25%", "data-frondsight-seen-after": "0" }), other = shown(percent); other.show(percent, 0.2); expect(names(other)).toEqual([]); other.show(percent, 0.25); expect(names(other)).toEqual(["pricing_seen"]);
    const odd = part({ "data-frondsight-seen-share": "all of it", "data-frondsight-seen-after": "soon" }), usual = shown(odd); usual.show(odd, 0.5); usual.pass(999); expect(names(usual)).toEqual([]); usual.pass(1); expect(names(usual)).toEqual(["pricing_seen"]);
  });
  it("counts 50 of them in a page view at most, and none in a tab that nobody looks at", () => {
    const many = Array.from({ length: 60 }, () => part()), page = shown(...many); for (const one of many) page.show(one, 1); page.pass(1_000); expect(names(page)).toHaveLength(50);
    const one = part(), behind = shown(one); behind.show(one, 1); behind.hide(); behind.pass(5_000); expect(names(behind)).toEqual(["$ping"]); behind.turn(false); expect(behind.watched.size).toBe(1); behind.show(one, 1); behind.pass(1_000); expect(names(behind)).toEqual(["$ping", "pricing_seen"]);
  });
  it("does nothing in a browser that cannot tell", () => { expect(names(open("https://shop.example/", { before: "delete window.IntersectionObserver;", body: el("body", {}, part()) }))).toEqual([]); });
});
