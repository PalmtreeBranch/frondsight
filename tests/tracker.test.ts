import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAD_TAGS, leadTrail } from "../lib/lead-tags.ts";
import { QUEUE } from "../lib/snippet.ts";

const code = transformSync(readFileSync(new URL("../tracker/tracker.ts", import.meta.url), "utf8"), { loader: "ts" }).code;
type Options = { referrer?: string; data?: Record<string, string>; storage?: Map<string, string>; session?: Map<string, string>; gpc?: boolean; robot?: boolean; before?: string; old?: boolean; /** Loaded ahead of time. */ early?: boolean; /** What is on the page. */ body?: any };

/** As much of a browser as the script needs. `sent` holds every message, in the order it left. */
function open(url: string, { referrer = "", data = {}, storage = new Map(), session = new Map(), gpc, robot, before = "", old, early, body }: Options = {}) {
  const sent: any[] = [], requests: any[] = [], said: string[] = [], listeners: Record<string, ((event: any) => void)[]> = {};
  const listen = (name: string, handler: (event: any) => void) => { (listeners[name] ??= []).push(handler); };
  const location = { href: url } as any, move = (to: string) => { const next = new URL(to, location.href || url); for (const key of ["href", "origin", "pathname", "search", "hash", "hostname", "protocol"] as const) location[key] = next[key]; };
  move(url);
  const post = (address: string, init: any) => { requests.push({ address, ...init }); if (typeof init.body === "string") sent.push(JSON.parse(init.body)); return Promise.resolve(); };
  const window: any = {
    location, innerWidth: 1200, URL, URLSearchParams, Intl, crypto, JSON, setTimeout: (run: () => void) => run(), addEventListener: listen, Blob: class { constructor(public parts: string[]) {} },
    console: { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) }, fetch: post, Request: old ? class {} : class { get keepalive() { return true; } },
    history: { state: null, pushState: (_: unknown, __: string, to: string) => move(to), replaceState: (_: unknown, __: string, to: string) => move(to) },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    sessionStorage: { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => session.set(key, value), removeItem: (key: string) => session.delete(key) },
    navigator: { globalPrivacyControl: gpc, webdriver: robot, sendBeacon: (address: string, blob: any) => { requests.push({ address, beacon: true }); sent.push(JSON.parse(blob.parts[0])); return true; } },
    document: { referrer, prerendering: early, visibilityState: "visible", currentScript: { src: "https://stats.example.com/f.js", dataset: { site: "s1", ...data } }, addEventListener: listen, querySelectorAll: (what: string) => body?.querySelectorAll(what) ?? [] },
  };
  window.window = window;
  runInNewContext(`${before}\n${code}`, window);
  const fire = (name: string, event: any = {}) => { for (const handler of listeners[name] ?? []) handler(event); };
  return { sent, requests, said, storage, session, window, api: (...args: unknown[]) => window.frondsight(...args), go: (to: string) => window.history.pushState(null, "", to), fire, hide: () => { window.document.visibilityState = "hidden"; fire("visibilitychange"); } };
}
/** As much of an element as the script looks at: its name, its attributes, and what is around and inside it. */
function el(tag: string, attributes: Record<string, string> = {}, ...children: any[]) {
  const camel = (name: string) => name.slice(5).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  const node: any = {
    tag, children, contentWindow: tag === "iframe" ? { frame: true } : undefined, dataset: Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith("data-")).map(([name, value]) => [camel(name), value])),
    getAttribute: (name: string) => attributes[name] ?? null, value: attributes.value,
    matches: (what: string) => what.split(",").some(one => { const [, name, attribute, value] = /^(\w*)(?:\[([\w-]+)(?:=([\w-]+))?\])?$/.exec(one)!; return (!name || name === tag) && (!attribute || (attribute in attributes && (value === undefined || attributes[attribute] === value))); }),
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
  it("waits with a page that the browser loads ahead of time until somebody looks at it", () => {
    for (const auto of ["true", "false"]) {
      const page = open("https://shop.example/", { early: true, data: { auto }, before: `${QUEUE};${auto === "false" ? "frondsight('page');" : ""}` }); expect(page.sent).toEqual([]);
      page.window.document.prerendering = false; page.fire("prerenderingchange"); expect(page.sent.map(message => message.n)).toEqual(["$pageview"]);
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
    const polar = link("https://buy.polar.sh/polar_cl_x?discount_code=X"); page.fire("click", polar.event); expect(polar.a.href).toBe(`https://buy.polar.sh/polar_cl_x?discount_code=X&reference_id=${page.window.frondsight.visit}`);
    const near = link("https://buy.polar.sh.example/x"); page.fire("click", near.event); expect(near.a.href).toBe("https://buy.polar.sh.example/x");
    const plain = link("https://buy.stripe.com/abc"); open("https://shop.example/").fire("click", plain.event); expect(plain.a.href).toBe("https://buy.stripe.com/abc");
  });
  it("counts clicks only of the kinds that were named", () => {
    const page = open("https://shop.example/", { data: { track: "outbound downloads" } });
    page.fire("click", link("https://other.example/x?secret=1").event); page.fire("click", link("https://shop.example/files/price-list.pdf").event); page.fire("click", link("https://shop.example/about").event);
    expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["outbound_link_clicked", { to: "other.example" }], ["file_downloaded", { file: "price-list.pdf", type: "pdf" }]]);
    const quiet = open("https://shop.example/"); quiet.fire("click", link("https://other.example/").event); expect(quiet.sent).toHaveLength(1);
  });
  it("counts a click on what is marked, with its details", () => {
    const icon = el("svg"), button = el("button", { "data-frondsight-event": "demo_opened", "data-frondsight-prop-place": "top", "data-frondsight-prop-room-size": "5", "data-frondsight-prop-empty": "" }, icon), page = open("https://shop.example/", { body: button });
    page.fire("click", click(icon)); page.fire("auxclick", click(icon, "auxclick", 1));
    expect(page.sent.slice(1).map(message => [message.n, message.p])).toEqual([["demo_opened", { place: "top", roomSize: "5" }]]);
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
  // A clock and a window that the test moves. The script only gets told what is in sight.
  const before = "var waits=[],watched=new Set(),told,changed;setTimeout=(run,ms)=>ms?waits.push(run):(run(),0);clearTimeout=n=>{waits[n-1]=null};innerHeight=800;IntersectionObserver=class{constructor(f){told=f}observe(x){watched.add(x)}unobserve(x){watched.delete(x)}disconnect(){watched.clear()}};MutationObserver=class{constructor(f){changed=f}observe(){}};";
  const show = (page: any, target: any, ratio: number, height = 100) => page.window.told([{ target, intersectionRatio: ratio, intersectionRect: { height } }]), pass = (page: any) => { for (const run of page.window.waits.splice(0)) run?.(); };
  const names = (page: any) => page.sent.map((message: any) => message.n).filter((name: string) => name !== "$pageview");

  it("counts once in a page view, after a second in sight, with its properties", () => {
    const part = el("section", { "data-frondsight-seen": "pricing_seen", "data-frondsight-prop-place": "home" }), page = open("https://shop.example/", { before, body: el("body", {}, part) }); expect(page.window.watched.size).toBe(1);
    show(page, part, 0.4); pass(page); expect(names(page)).toEqual([]); show(page, part, 0.5); show(page, part, 0.3); pass(page); expect(names(page)).toEqual([]);
    show(page, part, 0.5); show(page, part, 0.9); pass(page); expect(names(page)).toEqual(["pricing_seen"]); expect(page.sent.at(-1).p).toEqual({ place: "home" }); expect(page.window.watched.size).toBe(0);
    page.window.changed(); pass(page); expect(page.window.watched.size).toBe(0); page.go("/other"); expect(page.window.watched.size).toBe(1); show(page, part, 1); pass(page); expect(names(page)).toEqual(["pricing_seen", "pricing_seen"]); expect(page.sent.at(-1).u).toBe("https://shop.example/other");
  });
  it("finds parts that arrive later, takes a tall one for seen when it fills the window, and forgets it on the next page", () => {
    const parts: any[] = [], body = { querySelectorAll: () => parts }, page = open("https://shop.example/", { before, body }); expect(page.window.watched.size).toBe(0);
    const tall = el("article", { "data-frondsight-seen": "article_read" }); parts.push(tall); page.window.changed(); page.window.changed(); expect(page.window.waits).toHaveLength(1); pass(page); expect(page.window.watched.size).toBe(1);
    show(page, tall, 0.05, 300); pass(page); expect(names(page)).toEqual([]); show(page, tall, 0.1, 400); page.go("/next"); pass(page); expect(names(page)).toEqual([]); show(page, tall, 0.1, 400); pass(page); expect(names(page)).toEqual(["article_read"]);
  });
  it("does nothing in a browser that cannot tell", () => { expect(names(open("https://shop.example/", { body: el("body", {}, el("p", { "data-frondsight-seen": "x" })) }))).toEqual([]); });
});

describe("split marketing and product portal routing", () => {
  it("routes same-domain SPA transitions dynamically and carries first-touch attribution cookie-free", () => {
    const session = new Map<string, string>();
    const page = open("https://voca.example/?utm_source=google&utm_medium=cpc&utm_campaign=launch", {
      referrer: "https://google.com/search",
      data: { productSite: "p1", productPaths: "/portal,/app" },
      session,
    });
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toMatchObject({ s: "s1", n: "$pageview", u: "https://voca.example/", us: "google", um: "cpc", uc: "launch" });
    const marketingVisit = page.window.frondsight.marketingVisit;
    expect(marketingVisit).toMatch(/^fs_visit_/);
    expect(page.window.frondsight.attribution).toMatchObject({ us: "google", um: "cpc", uc: "launch" });
    expect(page.storage.size).toBe(0); // zero localStorage writes

    // SPA navigation into portal routes to p1 and hands off marketing attribution once
    page.go("/portal/dashboard");
    expect(page.sent).toHaveLength(2);
    expect(page.sent[1]).toMatchObject({ s: "p1", n: "$pageview", u: "https://voca.example/portal/dashboard", us: "google", um: "cpc", uc: "launch" });
    expect(page.window.frondsight.marketingVisit).toBe(marketingVisit);

    // Subsequent portal pageview stays on p1 without duplicating UTM attribution
    page.go("/portal/settings");
    expect(page.sent[2]).toMatchObject({ s: "p1", n: "$pageview", u: "https://voca.example/portal/settings" });
    expect(page.sent[2].us).toBeUndefined();

    // Navigating back to marketing routes back to s1
    page.go("/pricing");
    expect(page.sent[3]).toMatchObject({ s: "s1", n: "$pageview", u: "https://voca.example/pricing" });

    // Full reload on portal recovers marketingVisit and attribution from sessionStorage
    const reload = open("https://voca.example/app/projects", {
      data: { productSite: "p1", productPaths: "/portal,/app" },
      session,
    });
    expect(reload.sent[0]).toMatchObject({ s: "p1", n: "$pageview", u: "https://voca.example/app/projects", us: "google", um: "cpc", uc: "launch" });
    expect(reload.window.frondsight.marketingVisit).toBe(marketingVisit);
  });

  it("bridges cross-subdomain links via data-bridge-hosts and strips _fsv on portal arrival", () => {
    const mkt = open("https://voca.example/?utm_source=newsletter&utm_campaign=q1", {
      data: { productSite: "p1", productHosts: "app.voca.example", bridgeHosts: "app.voca.example" },
    });
    const mktVisit = mkt.window.frondsight.marketingVisit;
    expect(mkt.sent[0].s).toBe("s1");

    const cta = link("https://app.voca.example/signup?plan=pro");
    mkt.fire("click", cta.event);
    const decorated = new URL(cta.a.href);
    expect(decorated.searchParams.get("_fsv")).toBe(mktVisit);
    expect(decorated.searchParams.get("utm_source")).toBe("newsletter");
    expect(decorated.searchParams.get("utm_campaign")).toBe("q1");
    expect(decorated.searchParams.get("plan")).toBe("pro");

    // Portal page receives decorated URL, strips _fsv via replaceState, routes to p1, and exposes marketingVisit
    const portal = open(cta.a.href, {
      data: { productSite: "p1", productHosts: "app.voca.example", bridgeHosts: "app.voca.example" },
    });
    expect(portal.sent).toHaveLength(1);
    expect(portal.sent[0]).toMatchObject({ s: "p1", n: "$pageview", u: "https://app.voca.example/signup", us: "newsletter", uc: "q1" });
    expect(portal.window.location.search).not.toContain("_fsv");
    expect(portal.window.location.search).toContain("plan=pro");
    expect(portal.window.frondsight.marketingVisit).toBe(mktVisit);
    expect(portal.window.frondsight.attribution).toMatchObject({ us: "newsletter", uc: "q1" });
  });
});
