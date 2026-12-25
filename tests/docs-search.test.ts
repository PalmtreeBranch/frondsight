import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import PublicLayout from "../app/(public)/layout.tsx";
import DocsLayout from "../app/(public)/docs/layout.tsx";
import SearchPage, { metadata } from "../app/(public)/docs/search/page.tsx";
import * as answers from "../app/(public)/docs/search.json/route.ts";
import { findFor } from "../components/public/docs/search.tsx";
import { library } from "../lib/docs/read.ts";
import { near, search } from "../lib/docs/search.ts";
import { WORDS } from "../lib/docs/words.ts";
import { createElement } from "react";
import { hostedOn, makeMember, reset, stop } from "./helpers.ts";

afterAll(stop);
let off = () => {}; afterEach(() => { off(); off = () => {}; vi.useRealTimers(); });
const first = (question: string) => search(question)[0]?.to, places = (question: string) => search(question).map(({ to }) => to), lineOf = (question: string, at = 0) => search(question)[at].line.map(([text]) => text).join("");

describe("looking something up", () => {
  it("finds what people ask for, also with a wrong letter or in their own words", () => {
    for (const [question, to] of Object.entries({
      atribution: "/docs/attribution", "webhok": "/docs/server#a-webhook-to-know-at-once", mrr: "/docs/attribution#recurring-revenue", MRR: "/docs/attribution#recurring-revenue", "cookie banner": "/docs/tracking#returning-visitors", "data-payments": "/docs/tracking#script-settings",
      "how do I leave out my own visits?": "/docs/tracking#leave-your-own-visits-out", "delete a user": "/docs/privacy#delete-someone", gdpr: "/docs/privacy", wordpress: "/docs/install/wordpress", "nothing arrives": "/docs/tracking#when-nothing-arrives", "import google analytics": "/docs/history", utm: "/docs/tracking#campaign-tags",
      "who is there right now": "/docs/live", "public link": "/docs/sharing", "back up": "/docs/hosting#back-up", "how do you sell": "/docs/selling", slack: "/docs/messages",
      // What a table or a bold word explains is found there, and not where it is only mentioned.
      "bounce rate": "/docs/figures#visits", "why is my revenue wrong": "/docs/figures#when-a-number-looks-wrong", retention: "/docs/retention", journeys: "/docs/retention", csv: "/docs/reports#downloads", "compare with last year": "/docs/reports#periods", "leave out an account": "/docs/accounts#leave-one-out",
      segment: "/docs/filters#segments", "save a filter": "/docs/filters#segments", audience: "/docs/filters#segments", wildcard: "/docs/filters", "regular expression": "/docs/filters", "filter does not contain": "/docs/filters", "filter is not": "/docs/filters",
      "filter by url": "/docs/filters#what-you-can-filter-by", "filter by path": "/docs/filters#what-you-can-filter-by", "keyboard shortcuts": "/docs/filters", shortcut: "/docs/filters", hotkey: "/docs/filters", "who visited more than twice": "/docs/filters#what-a-filter-asks", "repeat visitors": "/docs/filters#what-a-filter-asks",
    })) expect(first(question), question).toBe(to);
    expect(places("ad blocker")).toContain("/docs/tracking#through-your-own-site"); expect(places("refunded")).toContain("/docs/figures#accounts-and-money"); expect(places("Réfund")).toEqual(places("refund"));
  });
  it("finds what a customer of a service asks about their plan, their people and themselves", () => {
    for (const [to, ...questions] of [
      ["/docs/settings#plan-and-invoices", "invoice", "price", "free trial", "change my plan", "how do I cancel?", "cancel my subscription", "too many events", "credit card"], ["/docs/people#let-somebody-in", "invite a colleague", "add a team member"], ["/docs/people#change-or-remove-somebody", "remove a user", "make somebody an admin", "what happens to keys when somebody leaves"], ["/docs/people#three-roles", "roles", "viewer role", "editor", "who can see my site", "read only access"], ["/docs/people#the-owner", "transfer ownership", "hand over"],
      ["/docs/people#all-sites-or-some-of-them", "only one site", "freelancer", "client access"], ["/docs/people#your-own-order-of-sites", "sort sites", "favicon"], ["/docs/reports#several-sites", "switch site"], ["/docs/messages#your-own-program", "webhook", "zapier"], ["/docs/tracking#campaign-tags", "gclid"], ["/docs/ads#which-clicks-became-customers", "click id"], ["/docs/tracking#returning-visitors", "cookie"], ["/docs/sharing#a-figure-on-your-own-website", "badge", "embed", "counter"], ["/docs/install/builder", "lovable"],
      ["/docs/own-domain", "ad blockers"], ["/docs/alerts#make-an-alert", "spike"], ["/docs/figures#when-a-number-looks-wrong", "why does Stripe show something else?", "fewer visitors than Google Analytics", "revenue is missing"],
      ["/docs/privacy#keep-less", "how long is my data kept?", "data retention"], ["/docs/attribution#which-visit-gets-the-credit", "last click", "attribution model"], ["/docs/revenue#the-way-to-a-first-payment", "customer journey"], ["/docs/attribution#channels", "ChatGPT traffic", "referrer"],
      ["/docs/buyers", "what makes people pay", "revenue insights", "when do people buy", "time to purchase"], ["/docs/score", "likely to buy", "lead scoring"], ["/docs/retention#journeys", "ending at"], ["/docs/accounts#the-list", "customer list"], ["/docs/visits#all-visits-of-one-person", "visits of one person"],
      ["/docs/server", "server side tracking"], ["/docs/server#any-other-language", "send events from Python"], ["/docs/tracking#in-an-app-on-a-phone", "track a mobile app", "iOS", "React Native"], ["/docs/events#one-event", "custom properties"], ["/docs/tracking#say-who-is-signed-in", "identify users"], ["/docs/settings#your-account", "how do I log out"], ["/docs/tracking#try-it-out", "debug"], ["/docs/tracking#one-visitor-on-several-domains", "cross domain tracking"], ["/docs/server#accounts-and-users", "b2c", "users without accounts"], ["/docs/server#javascript", "npm package"],
      ["/docs/figures#visits", "what is a visitor?", "session length"], ["/docs/reports#lists", "visitors by country"], ["/docs/api#get-a-key", "api key"],
      ["/docs/settings#your-account", "change my password", "change my email", "delete my account"], ["/docs/settings#help", "support", "how do I contact you"], ["/docs/settings#site", "rename a site"], ["/docs/install#see-whether-it-works", "is the script working", "test the script"], ["/docs/tracking#when-nothing-arrives", "no visits", "I see no visits", "nothing shows up"],
      ["/docs/tracking#leave-your-own-visits-out", "leave out a country", "exclude a country", "block a country", "spam"], ["/docs/figures#visits", "are bots counted?", "bot traffic"], ["/docs/bots#what-is-counted", "hide a bot", "exclude GPTBot", "block a crawler"], ["/docs/events", "goal", "custom goals", "custom events"], ["/docs/figures#what-came-of-visits", "Conversion", "conversion rate"],
      ["/docs/settings#site", "add a second site", "multiple sites"], ["/docs/settings#your-account", "dark mode"], ["/docs/reports#periods", "last 24 hours", "last 30 minutes", "hourly"], ["/docs/install", "page speed", "does the script slow down my site"], ["/docs/figures#visits", "unique visitors"],
      ["/docs/server#stripe", "stripe", "how do I connect Stripe?", "Stripe API key"], ["/docs/server#a-webhook-to-know-at-once", "Stripe webhook"], ["/docs/selling#another-provider-or-invoices-of-your-own", "does it work with PayPal?", "Lemon Squeezy"], ["/docs/selling#see-whether-it-works", "test mode"], ["/docs/hosting", "is FrondSight open source?", "license"], ["/docs/hosting", "system requirements", "how much memory does it need"], ["/docs/privacy", "where is my data stored?", "where are your servers", "data processing agreement"], ["/docs/history#google-analytics", "Google Analytics"], ["/docs/people#all-sites-or-some-of-them", "for my clients"],
      ["/docs/settings#plan-and-invoices", "how much does it cost?", "is there a free plan", "what happens when I reach my limit"], ["/docs/tracking#leave-your-own-visits-out", "opt out", "opt-out"], ["/docs/attribution#channels", "why is direct traffic so high?"], ["/docs/figures#when-a-number-looks-wrong", "how accurate is it?"], ["/docs/figures#visits", "how long is a visit"], ["/docs/reports#downloads", "export everything"],
      ["/docs/settings#site", "timezone", "change the timezone"], ["/docs/tracking#returning-visitors", "cookieless", "cookie-free", "no cookies"], ["/docs/attribution#channels", "AI traffic", "visitors from AI"], ["/docs/api#when-something-goes-wrong", "limits", "rate limits", "API limits"], ["/docs/settings#plan-and-invoices", "how many events do I have left"], ["/docs/server#what-counts", "coupons", "discount codes"],
      // The names of others for our figures, and our own as they stand in the app.
      ["/docs/figures#subscriptions", "ltv", "churn", "value of a customer", "Late payments", "In a year, as it is now"], ["/docs/figures#leads", "cost per lead", "From lead to customer"], ["/docs/revenue#new-renewals-and-refunds", "refunds", "without renewals"],
    ]) for (const question of questions) expect(first(question), question).toBe(to);
  });
  it("knows a question for something that we support from a call for support", () => {
    for (const ask of ["Do you support Next.js?", "is Next.js supported", "support for next.js"]) expect(places(ask), ask).toEqual(places("next.js"));
    for (const ask of ["does it work with WordPress?", "works with WordPress", "is it compatible with WordPress"]) expect(first(ask), ask).toBe("/docs/install/wordpress"); expect(first("how does it work")).toBe("/docs/install#see-whether-it-works");
    for (const ask of ["support", "contact support", "supported"]) expect(places(ask).length, ask).toBeGreaterThan(0); expect(first("support")).toBe("/docs/settings#help");
  });
  it("takes words with and without a hyphen for the same, and a number only for itself", () => {
    for (const ask of ["single page app", "single-page app", "Does it work with single-page apps?", "client-side routing"]) expect(first(ask), ask).toBe("/docs/tracking"); expect(places("e-mail report")).toEqual(places("email report"));
    expect(search("30 days").every(({ to }) => library().all.get(to.slice("/docs/".length).split("#")[0]))).toBe(true); expect(search("20").flatMap(({ line }) => line.filter(([, hit]) => hit).map(([text]) => text)).filter(text => !/(^|\D)20(\D|$)/.test(text))).toEqual([]);
  });
  it("finds the page of all versions, which stands beside the docs", () => {
    for (const ask of ["what is new?", "What's new", "changelog", "release notes", "news"]) expect(search(ask)[0], ask).toEqual({ to: "/news", page: "What is new", line: [["Every version of FrondSight with what it brought.", false]] });
    expect(places("new accounts")).not.toContain("/news"); expect(existsSync(new URL("../app/(public)/news/page.tsx", import.meta.url))).toBe(true);
    for (const ask of ["list of bots", "which bots are there", "keep out a bot", "block bots with robots.txt"]) expect(places(ask), ask).toContain("/bots");
  });
  it("leads only to places that exist, up to ten of them and three on one page", () => {
    for (const [says] of WORDS) for (const say of says.split(", ")) {
      const found = search(say); expect(found.length, say).toBeGreaterThan(0); expect(found.length).toBeLessThanOrEqual(10); expect(new Set(found.map(({ to }) => to)).size).toBe(found.length);
      for (const { to, page, heading, line } of found.filter(({ to }) => to.startsWith("/docs/"))) {
        const [path, id] = to.slice("/docs/".length).split("#"), sheet = library().all.get(path); expect(sheet?.title, to).toBe(page);
        if (id) expect(sheet!.blocks.some(block => block.kind === "heading" && block.id === id), to).toBe(true); else expect(heading).toBeUndefined();
        expect(line.map(([text]) => text).join("").trim(), to).not.toBe(""); expect(line.map(([text]) => text).join("").length, to).toBeLessThan(170);
      }
      for (const path of found.map(({ to }) => to.split("#")[0])) expect(found.filter(({ to }) => to.split("#")[0] === path).length).toBeLessThanOrEqual(3);
    }
  });
  it("marks the words that were looked for", () => {
    const line = search("consent")[0].line; expect(line.filter(([, hit]) => hit).map(([text]) => text.toLowerCase())).toContain("consent"); expect(line.filter(([, hit]) => !hit).map(([text]) => text).join("")).not.toMatch(/\bconsent\b/i);
    expect(lineOf("nothing arrives")).toMatch(/nothing/i);
  });
  it("shows the line with all of what was meant, and not the first with one word of it", () => {
    for (const [question, line] of [["arr", "In a year, as it is now: "], ["rename my site", "Name: "], ["cancel my plan", "An admin chooses, changes or cancels the plan there."], ["delete my account", "Deleting the account "]]) expect(lineOf(question), question).toContain(line);
  });
  it("reads a row of a table as a sentence, and shows code only where no sentence has the word", () => {
     expect(search("limits").map((_, i) => lineOf("limits", i))).not.toContain("Limits.");
    const at = (question: string, place: string) => search(question, 20).find(({ to }) => to === place)?.line.map(([text]) => text).join("");
    expect(at("refunds", "/docs/figures#accounts-and-money")).toMatch(/^Refunds: What /); expect(at("revenue", "/docs/database#write-the-mapping-yourself")).toMatch(/^revenue: The column /); expect(at("delete a user", "/docs/privacy#delete-someone")).not.toMatch(/delete from/); expect(at("/api/v1/events", "/docs/api#send-data")).toMatch(/^curl /);
  });
  it("says nothing rather than something else, and never breaks", () => {
    for (const question of ["", " ", "a", "?", "—", "x".repeat(200), "x".repeat(100_000), "qqqqzzzz", "\0", "(((((", "\\", "🌿"]) expect(search(question), question.slice(0, 20)).toEqual([]);
    for (const question of ["constructor", "__proto__", "toString", "<script>alert(1)</script>"]) expect(Array.isArray(search(question)), question).toBe(true); expect(() => search(Array.from({ length: 5_000 }, (_, i) => `wort${i}`).join(" "))).not.toThrow();
  });
  it("takes no longer than somebody notices", () => {
    search("warm"); const asked = ["how do I leave out my own visits when I am signed in", "atribution of revenu", "x".repeat(200), Array(24).fill("revenue").join(" "), "why is my revenue wrong"], from = process.cpuUsage(); for (let i = 0; i < 5; i++) for (const question of asked) search(question);
    // How long it works, and not how much time passes: the machine may be busy with something else.
    const { user, system } = process.cpuUsage(from); expect((user + system) / 25_000, "2 to 5 ms for each question").toBeLessThan(100);
    const cost = (question: string) => { const from = process.cpuUsage(); for (let i = 0; i < 10; i++) search(question); const { user, system } = process.cpuUsage(from); return user + system; };
    expect(cost(Array(24).fill("visits").join(" ")), "a word that stands there twice is asked for once").toBeLessThan(cost("visits") * 4); expect(places("visits visits visits")).toEqual(places("visits"));
  });
  it("knows how far one word is from another", () => {
    expect(near("atribution", "attribution", 1)).toBe(true); expect(near("webhok", "webhooks", 1)).toBe(true); expect(near("trakcing", "tracking", 1)).toBe(true); expect(near("funnel", "tunnel", 1)).toBe(true); expect(near("script", "stripe", 1)).toBe(false); expect(near("identfy", "identify", 1)).toBe(true); expect(near("revenue", "rev", 1)).toBe(false);
  });
});

describe("the page and the list below the field", () => {
  const ask = (person: Browser, question: string, headers: Record<string, string> = {}) => person.run(() => answers.GET(new Request(`https://stats.example.com/docs/search.json?q=${encodeURIComponent(question)}`, { headers })));
  const open = (person: Browser, question: string, site = "") => { const path = `/docs/search?q=${encodeURIComponent(question)}${site && `&site=${site}`}`; person.headers.set("x-path", path); return person.show(() => createElement(PublicLayout, null, createElement(DocsLayout as any, null, createElement(SearchPage as any)))); };
  const words = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  beforeAll(reset);

  it("answer everybody on a service, and only who is signed in on an install of one's own", async () => {
    const stranger = await signedIn(), member = await signedIn(await makeMember("viewer@example.com", "viewer"));
    expect((await ask(stranger, "mrr")).status).toBe(401); expect(await open(stranger, "mrr")).toBe(`/login?next=${encodeURIComponent("/docs/search?q=mrr")}`);
    expect((await ask(member, "mrr")).status).toBe(200); expect(words(await open(member, "mrr"))).toContain("Found for “mrr”");
    off = hostedOn(); const answer = await ask(stranger, "mrr"); expect(answer.status).toBe(200); expect((await answer.json()).found).toEqual(search("mrr")); expect(words(await open(stranger, "mrr"))).toContain("Recurring revenue");
  });
  it("show what was asked as text, whatever it is", async () => {
    off = hostedOn({ SUPPORT_EMAIL: "help@example.com" }); const stranger = await signedIn();
    const html = await open(stranger, "<img src=x onerror=alert(1)>zzqq"); expect(html).not.toContain("<img src=x"); expect(words(html)).toContain("Nothing about “<img src=x onerror=alert(1)>zzqq” Try another word, or write to us ."); expect(html).toContain("mailto:help@example.com?subject=Docs%3A%20search");
    expect(words(await open(stranger, ""))).toContain("Write a word or a question in the field."); expect(metadata.robots).toEqual({ index: false, follow: true });
  });
  it("turn one address away that asks all the time, and nobody else", async () => {
    off = hostedOn({ TRUSTED_PROXY_HOPS: "1" }); const stranger = await signedIn(), from = (ip: string) => ({ "x-forwarded-for": ip }); let last = 200;
    // All in one moment: a machine with a lot to do would take so long that some are allowed again.
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 61; i++) last = (await ask(stranger, "mrr", from("203.0.113.9"))).status;
    expect(last).toBe(429); expect((await ask(stranger, "mrr", from("203.0.113.10"))).status).toBe(200);
    stranger.headers.set("x-forwarded-for", "203.0.113.9"); expect(words(await open(stranger, "mrr"))).toContain("That was a lot of searches in a short time.");
  });
  it("take only what a search answers, whatever else comes back", async () => {
    // While a new version starts, something in between can answer for it, with a page, with nothing or with other JSON.
    const all = [{ to: "/docs/live", page: "Who is there now", line: [["Live", true]] }], asked: string[] = []; off = () => vi.unstubAllGlobals();
    const from = async (answer: () => Response | Promise<Response>) => { vi.stubGlobal("fetch", async (to: string) => { asked.push(to); return answer(); }); return findFor("a&b=%_ é"); };
    expect(await from(() => Response.json({ found: all }))).toEqual(all); expect(asked).toEqual(["/docs/search.json?q=a%26b%3D%25_%20%C3%A9"]); expect(await from(() => Response.json({ found: [] }))).toEqual([]);
    for (const odd of [{}, null, 7, "found", [], { found: null }, { found: "all" }, { found: { length: 3 } }]) expect(await from(() => Response.json(odd)), JSON.stringify(odd)).toBeUndefined();
    expect(await from(() => new Response("<html>"))).toBeUndefined(); expect(await from(() => new Response(null, { status: 204 }))).toBeUndefined(); expect(await from(() => Response.json({ found: all }, { status: 429 }))).toBeUndefined(); expect(await from(() => Promise.reject(new TypeError("offline")))).toBeUndefined();
  });
});
