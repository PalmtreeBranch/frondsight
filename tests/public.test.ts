import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeMember, reset, sql, stop } from "./helpers.ts";
import { TITLE, PUBLIC_PAGES } from "../components/public/pages.ts";
import { alert, link, monday, pictures } from "../components/public/pictures.ts";
import { startSession } from "../lib/auth/session.ts";
import { LARGER, plans, sizes, TRIAL_DAYS } from "../lib/billing/plans.ts";
import { pool } from "../lib/core/db.ts";
import { opening } from "../lib/docs/read.ts";
import { facts, NO_BACKUPS } from "../lib/legal/facts.ts";
import config from "../next.config.ts";
import { proxy } from "../proxy.ts";
import { SCRIPTS } from "../tracker/files.ts";

const asked = vi.hoisted(() => ({ headers: {} as Record<string, string>, cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(asked.headers), cookies: async () => ({ get: (name: string) => (asked.cookies.has(name) ? { name, value: asked.cookies.get(name) } : undefined), set: (name: string, value: string) => { asked.cookies.set(name, value); } }) }));
const { FrontPage, frontMetadata } = await import("../components/public/front-page.tsx");
const { default: Pricing, generateMetadata } = await import("../app/(public)/pricing/page.tsx"), { default: PublicLayout } = await import("../app/(public)/layout.tsx");
const { LegalPage, legalMetadata } = await import("../components/public/legal.tsx");
const { default: robots } = await import("../app/robots.ts"), { default: sitemap } = await import("../app/sitemap.ts");

let off = () => {};
afterEach(() => { off(); off = () => {}; asked.cookies.clear(); vi.restoreAllMocks(); });
afterAll(stop);
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };

const PAGES = ["/", "/pricing"] as const, LEGAL = ["/terms", "/privacy", "/dpa"] as const, TEXTS = ["terms", "privacy", "dpa"] as const;
/** A page as it leaves the server. */
async function show(path: (typeof PAGES | typeof LEGAL)[number]) {
  asked.headers = { "x-path": `${path}?utm_source=news`, "x-nonce": "a-nonce" };
  const inside = path === "/terms" || path === "/privacy" || path === "/dpa" ? createElement(LegalPage, { name: path.slice(1) as "terms" | "privacy" | "dpa" }) : createElement(Pricing);
  const page = path === "/" ? createElement(FrontPage) : createElement(PublicLayout, { children: inside });
  return (await new Response((await prerender(page)).prelude).text()).replaceAll("<!-- -->", "");
}
/** What somebody reads on it. */
const words = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<\/?(?:strong|span|a|b)\b[^>]*>/g, "").replace(/<[^>]+>/g, "\n").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const attributes = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(match => match[1].replaceAll("&amp;", "&"));

const NO_BILLING = { BILLING_STRIPE_KEY: "none", BILLING_STRIPE_WEBHOOK_SECRET: undefined };
/** The ways in which a service can be set up, finished or not. */
const SERVICES: Record<string, Record<string, string | undefined>> = {
  "with everything": {}, "with tax added by the operator": { BILLING_TAX: "automatic" }, "without tax": { BILLING_TAX: "off" }, "that counts its own visits": { OWN_SITE: "own-site" }, "without billing": NO_BILLING,
  "with none wherever it can stand": { ...NO_BILLING, OPERATOR_NUMBER: "none", OPERATOR_VAT: "none", DATA_REGION: "none", SUBPROCESSORS: "none", OUTGOING_IP: "none", OWN_SITE: "none", BACKUP_DAYS: "0" },
  "that does not know who sells it": { OPERATOR_NAME: undefined, BILLING_TAX: "automatic" }, "that nobody can write to": { SUPPORT_EMAIL: undefined }, "that does not know its address": { PUBLIC_URL: undefined },
  "that was only just switched on": Object.fromEntries(["PUBLIC_URL", "SMTP_URL", "MAIL_FROM", "OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BACKUP_DAYS", "BILLING_STRIPE_KEY", "BILLING_STRIPE_WEBHOOK_SECRET"].map(name => [name, undefined])),
};

describe("an install that somebody runs for themselves", () => {
  it("has no public page, whatever else is set", async () => {
    service({ HOSTED: undefined });
    const missing = /NEXT_HTTP_ERROR_FALLBACK;404/;
    expect(() => Pricing()).toThrow(missing); for (const name of TEXTS) await expect(show(`/${name}`), name).rejects.toThrow(missing);
    await expect(robots()).rejects.toThrow(missing); await expect(sitemap()).rejects.toThrow(missing);
    expect(generateMetadata()).toEqual({});
  });
  it("stays out of search engines", async () => {
    service({ HOSTED: undefined });
    for (const path of PUBLIC_PAGES) expect(proxy(new NextRequest(`https://stats.example.com${path}`)).headers.get("x-robots-tag"), path).toBeNull();
    const everywhere = (await config.headers!()).find(rule => rule.source === "/((?!widget/).*)")!;
    expect(everywhere.headers).toContainEqual({ key: "x-robots-tag", value: "noindex" });
  });
});

describe("what search engines see of a service", () => {
  it("is the public pages and nothing else", async () => {
    service();
    const said = (path: string) => proxy(new NextRequest(`https://stats.example.com${path}`)).headers.get("x-robots-tag");
    for (const path of PUBLIC_PAGES) { expect(said(path), path).toBe("all"); expect(said(`${path}?utm_source=news`), path).toBe("all"); }
    for (const path of ["/login", "/signup", "/account", "/demo-ab12", "/demo-ab12/pricing", "/pricing/", "/pricing/x", "/Pricing", "/terms.txt", "//pricing", "/robots.txt", "/docs/search", "/docs/tracking.md", "/docs/a/b/c", "/docs/", "/docs//x", "/news/feed.xml", "/news/next"]) expect(said(path), path).toBeNull();
    expect(await robots()).toEqual({ rules: { userAgent: "*", allow: "/" }, sitemap: "https://stats.example.com/sitemap.xml" });
    // The documentation and the versions stand in it one by one. Every page in the list may be listed, and none stands there twice.
    const listed = (await sitemap()).map(({ url }) => { expect(url).toMatch(/^https:\/\/stats\.example\.com\//); return url.slice("https://stats.example.com".length); });
    expect(listed.slice(0, PUBLIC_PAGES.length)).toEqual(PUBLIC_PAGES); expect(new Set(listed).size).toBe(listed.length); expect(listed).toEqual(expect.arrayContaining(["/docs/tracking", "/docs/install/next", "/news/0.2.0"])); for (const path of listed) expect(said(path), path).toBe("all");
  });
  it("is nothing at all while strangers cannot sign up", async () => {
    // Each of them leaves the pages whole, but not one that somebody should find.
    for (const missing of ["PUBLIC_URL", "SMTP_URL", "OPERATOR_NAME", "SUPPORT_EMAIL", "BILLING_STRIPE_KEY"]) {
      service({ [missing]: undefined });
      for (const path of PUBLIC_PAGES) expect(proxy(new NextRequest(`https://stats.example.com${path}`)).headers.get("x-robots-tag"), `${missing}: ${path}`).toBeNull();
      expect(await sitemap(), missing).toEqual([]);
      for (const data of [frontMetadata(), generateMetadata(), ...TEXTS.map(legalMetadata)]) expect(data, missing).not.toHaveProperty("robots");
    }
  });
  it("names every page that stands in the frame of the public ones", () => {
    const found = readdirSync(new URL("../app/(public)", import.meta.url), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => `/${entry.name}`);
    expect(found).toContain("/pricing"); expect(PUBLIC_PAGES).toEqual(expect.arrayContaining(found));
  });
  it("has a title, a description and a picture for a link, with addresses that work from anywhere", () => {
    service();
    for (const [path, data] of [["/", frontMetadata()], ["/pricing", generateMetadata()], ...TEXTS.map(name => [`/${name}`, legalMetadata(name)] as const)] as const) {
      expect(data).toMatchObject({ robots: { index: true, follow: true }, metadataBase: new URL("https://stats.example.com"), alternates: { canonical: path }, twitter: { card: "summary_large_image" } });
      expect(data.openGraph).toMatchObject({ url: path, title: expect.stringMatching(/\w/), description: data.description, images: [{ url: `/pictures/${link.file}`, width: 1200, height: 630, alt: expect.stringContaining(TITLE) }] });
      expect(data.description!.length, path).toBeGreaterThan(50); expect(data.description!.length, path).toBeLessThan(200);
    }
    // Half an address would send a chat to the wrong place, so without one there is none.
    service({ PUBLIC_URL: undefined });
    for (const data of [frontMetadata(), generateMetadata(), ...TEXTS.map(legalMetadata)]) { expect(data).toMatchObject({ title: expect.anything(), description: expect.any(String) }); expect(data).not.toHaveProperty("openGraph"); expect(data).not.toHaveProperty("alternates"); }
  });
  it("is told what is sold in the words of the page, and no setting can break out of them", async () => {
    const told = (html: string) => JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]);
    service();
    const html = await show("/"), data = told(html);
    expect(data).toMatchObject({ "@type": "SoftwareApplication", url: "https://stats.example.com", provider: { name: "Acme AB", email: "support@example.com" } });
    expect(data.offers.map((offer: any) => [offer.name, offer.price, offer.priceCurrency])).toEqual(plans.map(plan => [`${plan.events.toLocaleString("en")} events a month`, plan.month, "EUR"]));
    for (const text of [data.description, data.provider.name, data.provider.address, data.provider.vatID]) expect(words(html)).toContain(text);
    service({ ...NO_BILLING, OPERATOR_NAME: "Acme </script><script>alert(1)</script>" });
    const hostile = await show("/");
    expect(told(hostile).provider.name).toBe("Acme </script><script>alert(1)</script>"); expect(told(hostile)).not.toHaveProperty("offers");
    expect(hostile.match(/<script/g)).toHaveLength(html.match(/<script/g)!.length);
  });
});

describe.each(Object.keys(SERVICES))("the pages of a service %s", name => {
  it("are whole, whatever is missing", async () => {
    service(SERVICES[name]);
    const all = [...PAGES, ...LEGAL], ids = Object.fromEntries(await Promise.all(all.map(async path => [path, attributes(await show(path), "id")])));
    for (const path of all) {
      const html = await show(path), text = words(html);
      if (path === "/" || path === "/pricing") {
        expect(text, path).not.toMatch(/undefined|null|NaN|\[object|—|–|!| {2}| \.|[A-Z]+_[A-Z]+/);
        // The legal texts cannot keep what these words promise.
        expect(text.toLowerCase()).not.toMatch(/anonymous|gdpr compliant|no personal data|no consent|cookie banner|never stored|for good/);
      }
      expect(html, path).not.toMatch(/<(p|dd|dt|li|h[1-6]|figcaption|td|th|a|span|strong)\b[^>]*>\s*<\/\1>/);
      // One title, and no level is left out on the way down.
      const levels = [...html.matchAll(/<h([1-6])\b/g)].map(match => Number(match[1]));
      expect(levels.filter(level => level === 1), path).toHaveLength(1);
      expect(levels.every((level, i) => level <= (levels[i - 1] ?? 0) + 1), `${path}: ${levels}`).toBe(true);
      expect(new Set(ids[path]).size, path).toBe(ids[path].length);
      expect(ids[path]).toEqual(expect.arrayContaining(attributes(html, "aria-labelledby")));
      for (const href of attributes(html, "href")) {
        if (/^(mailto:|https:\/\/github\.com\/PalmtreeBranch\/frondsight$|https:\/\/stripe\.com\/privacy$)/.test(href)) continue;
        const [to] = href.split(/[?#]/), [, part] = href.split("#");
        if (to.startsWith("/docs/")) { expect(opening(href.slice("/docs/".length)), `${path}: ${href}`).toBeDefined(); continue; }
        expect([...PUBLIC_PAGES, "/login", "/signup", "", ...LEGAL.map(text => `${text}/text`)], `${path}: ${href}`).toContain(to);
        // A part of the prices can be left out, and then nothing leads there.
        if (part) expect(ids[to || path], `${path}: ${href}`).toContain(part);
      }
      // Nothing is loaded from anywhere else, and nothing jumps when a picture arrives.
      for (const source of [...attributes(html, "src"), ...attributes(html, "srcSet")]) expect(source).toMatch(/^\/(pictures\/[\w.-]+|f\.js)$/);
      for (const [picture] of html.matchAll(/<img\b[^>]*>/g)) expect(picture).toMatch(/(?=.* alt="[^"]{20,}")(?=.* width="\d+")(?=.* height="\d+")/);
      expect(html.includes("<script defer"), path).toBe(name === "that counts its own visits");
    }
  });
});

describe("the prices", () => {
  const table = (html: string) => [...html.matchAll(/<tr><th scope="row">(?:<span>)?([\d,]+)(<\/span> <a href="mailto:[^"]*">Write to us<\/a>)?<\/th><td>€([^<]*)<\/td><td>€([^<]*)<\/td><\/tr>/g)].map(([, events, write, ...prices]) => [events, !!write, ...prices]);
  it("are the ones that are charged, on both pages", async () => {
    service();
    // Whoever grows reads what the sizes will cost that nobody can buy yet, and whom to ask for them.
    const sold = sizes.map(plan => [plan.events.toLocaleString("en"), LARGER.includes(plan), String(plan.month), String(plan.year)]);
    for (const path of PAGES) { const html = await show(path); expect(table(html), path).toEqual(sold); expect(words(html)).toContain(`${TRIAL_DAYS} days`); }
    expect(words(await show("/pricing"))).toContain(`From €${Math.min(...plans.map(plan => plan.month))} a month`);
    // "A year costs as much as ten months" has to be true of every plan.
    for (const plan of sizes) expect(plan.year / plan.month, plan.id).toBe(plans[0].year / plans[0].month);
    // Without anybody to write to, only what can be bought stands there.
    service({ SUPPORT_EMAIL: undefined }); expect(table(await show("/pricing"))).toEqual(sold.slice(0, plans.length)); expect(await show("/pricing")).not.toContain("under full load");
  });
  it("come with an example that adds up", async () => {
    service();
    const rows = [...(await show("/pricing")).matchAll(/<th scope="row">([^<]*)<\/th><td>([\d,]+)<\/td><\/tr>/g)].map(([, what, events]) => [what, Number(events.replaceAll(",", ""))] as const), numbers = rows.map(([, events]) => events), together = rows.findIndex(([what]) => what === "Together");
    expect(together).toBeGreaterThan(1); expect(numbers.slice(0, together).reduce((a, b) => a + b)).toBe(numbers[together]);
    expect(rows[0]).toEqual(["10,000 visits with four pages each", 10_000 * 4]); expect(rows[1]).toEqual(["500 people who do 100 things that you track", 500 * 100]);
    const plan = plans.find(plan => rows[together + 1][0] === `The plan for €${plan.month} a month has room for`)!;
    expect(rows[together + 1][1]).toBe(plan.events); expect(plan.events).toBeGreaterThanOrEqual(numbers[together]);
  });
  it("say everything that happens with a plan", async () => {
    for (const tax of ["managed", "automatic", "off"]) {
      service({ BILLING_TAX: tax });
      const text = words(await show("/pricing")), fact = facts();
      for (const name of ["trial", "trialEnds", "trialOnce", "trialRoom", "trialPlan", "vat", "yearly", "seller", "renews", "cancel", "refund", "change", "failed", "counted", "free", "month", "size", "over", "slowed", "ceiling", "launch", "gaps", "past", "bots", "invoices", "alone", "history", "ended", "leave", "export", "room", "people", "business", "selfhost"] as const) { expect(fact[name], `${tax}: ${name}`).not.toBe(""); expect(text, `${tax}: ${name}`).toContain(fact[name]); }
    }
  });
  it("are none without billing, and the page says so", async () => {
    service(NO_BILLING);
    const [front, prices] = [await show("/"), await show("/pricing")];
    // Said once, as the heading, and not again below the button.
    expect(prices).toMatch(/<h1 id="title">There are no plans here, and nothing to pay<\/h1>/); expect(words(prices).match(/nothing to pay/g)).toHaveLength(1); expect(words(prices)).toContain(facts().over);
    expect(words(front)).toContain(facts().price);
    for (const html of [front, prices]) { expect(words(html)).not.toMatch(/€|\btrial\b|(your|a|larger|every) plan\b|checkout|VAT\b(?! number)/i); expect(html).toMatch(/<a href="\/signup"[^>]*>Create an account</); expect(words(html)).toContain(facts().selfhost); }
    expect(generateMetadata().description).toBe("There are no plans here, and nothing to pay. There is no monthly limit on events.");
    // Without a key it is not known yet whether there will be plans.
    service({ ...NO_BILLING, BILLING_STRIPE_KEY: undefined });
    expect(await show("/pricing")).toMatch(/<h1 id="title">Nothing can be bought here yet<\/h1>/); expect(generateMetadata().description).toBe("Nothing can be bought here yet.");
  });
});

it("leads to a live example when the operator shares one, and never away from here", async () => {
  service(); expect(await show("/")).not.toContain("live example");
  for (const link of ["https://analytics.example.com/share/abcDEF123456_-", " /share/abcDEF123456_-?range=30d "]) { service({ EXAMPLE_LINK: link }); expect(await show("/")).toContain('href="/share/abcDEF123456_-">See a live example</a>'); }
  for (const link of ["", "https://elsewhere.example/", "/share/", "/share/abc", "javascript:alert(1)//share/abcDEF123456/x"]) { service({ EXAMPLE_LINK: link }); expect(await show("/"), link).not.toContain("live example"); }
});
it("says before anybody signs up where the data is, and that there are no backups when there are none", async () => {
  service();
  expect(words(await show("/"))).toContain("Your data and its backups are kept in Germany."); expect(words(await show("/"))).not.toContain(NO_BACKUPS);
  // The companies have an annex of their own, and the words that name it lead there.
  expect(await show("/")).toContain('are listed in the <a href="/dpa#annex-4">data processing agreement</a>.</dd>');
  service({ BACKUP_DAYS: "0" });
  expect(words(await show("/"))).toContain(`Your data is kept in Germany. ${facts().companies} ${NO_BACKUPS}`);
  service({ BACKUP_DAYS: "0", DATA_REGION: "none", SUBPROCESSORS: "none" });
  expect(words(await show("/"))).toContain(`\n${facts().companies} ${NO_BACKUPS}\n`); expect(await show("/")).not.toContain("#annex-4");
});

describe("what the front page says about visitors and messages", () => {
  it("stands in the facts, next to the legal texts", async () => {
    service();
    const text = words(await show("/")), fact = facts();
    for (const name of ["visit", "ties", "cookies", "address", "mistakes", "history", "region", "companies", "leave", "alerts", "summary"] as const) { expect(fact[name], name).not.toBe(""); expect(text, name).toContain(fact[name]); }
  });
  it("shows the alert that it promises, and no list of everybody who went quiet long ago", async () => {
    service();
    const text = words(await show("/"));
    expect(alert.subject).toMatch(/: 1 account$/); expect(alert.lines).toHaveLength(1); expect(monday.lines.length).toBeGreaterThan(3);
    for (const line of [alert.subject, alert.intro, ...alert.lines, monday.intro, ...monday.lines]) expect(text).toContain(line);
    expect(text).not.toContain("right now"); expect(text.indexOf(alert.subject)).toBeLessThan(text.indexOf(monday.intro));
  });
});

describe("signing up", () => {
  it("is offered only when it works, and what is missing stays with the operator", async () => {
    service();
    for (const path of PAGES) expect(await show(path)).toMatch(/<a href="\/signup"[^>]*>Start a free trial</);
    for (const over of [{ OPERATOR_VAT: undefined }, { SMTP_URL: undefined }, { APP_SECRET: "short" }, { ...NO_BILLING, BILLING_STRIPE_KEY: undefined }]) {
      service(over);
      for (const path of PAGES) {
        const html = await show(path), text = words(html);
        expect(html).not.toContain('"/signup"'); expect(text).toContain("You cannot sign up here yet. Write to support@example.com, and you hear when you can.");
        // Nothing is promised for a service that is not ready, not even that it costs nothing.
        expect(text).not.toContain("nothing to pay"); expect(text).not.toMatch(/no monthly limit/);
      }
    }
    service({ SUPPORT_EMAIL: undefined });
    expect(words(await show("/"))).toMatch(/You cannot sign up here yet\.\n/);
  });
});

describe("somebody who is signed in", () => {
  const ALL = [...PAGES, ...LEGAL], signIn = async () => { await reset(); const member = await makeMember("jo@example.com", "admin", null); await startSession(member); return member; };
  /** The ways in that a page offers, by their words. */
  const ways = (html: string) => [...html.matchAll(/<a\b[^>]*href="(\/|\/login|\/signup)"[^>]*>([^<]*)<\/a>/g)].map(([, to, name]) => `${name} ${to}`);
  it("finds one way back into the app, and nobody asks them to sign up or in", async () => {
    service(); await signIn();
    for (const path of ALL) { const found = ways(await show(path)); expect(new Set(found), path).toEqual(new Set(["Open FrondSight /"])); expect(found.length, path).toBeGreaterThan(1); }
    expect(words(await show("/pricing"))).toContain(facts().vat);
    // They have an account, so it does not matter whether anybody else can have one.
    service({ SMTP_URL: undefined });
    expect(words(await show("/pricing"))).not.toContain("You cannot sign up here yet");
  });
  it("is a stranger again once the session is over, or when the database does not answer", async () => {
    service();
    const { id } = await signIn(), like = async (what: string) => { for (const path of ALL) expect(ways(await show(path)), `${path}: ${what}`).toEqual(stranger[path]); };
    const session = new Map(asked.cookies), stranger: Record<string, string[]> = {};
    asked.cookies.clear(); for (const path of ALL) stranger[path] = ways(await show(path));
    const door = "Sign in /login", start = "Start a free trial /signup";
    // On the front page at the top, under the one line that somebody has to write, and at the end.
    expect(stranger["/"]).toEqual([door, start, start, start, door]); expect(stranger["/pricing"]).toEqual([door, start, start, door]);
    for (const [name, value] of session) asked.cookies.set(name, `${value}0`);
    await like("a signature that is not ours");
    for (const [name, value] of session) asked.cookies.set(name, value);
    const query = vi.spyOn(pool(), "query").mockRejectedValue(new Error("the database is gone") as never);
    await like("no database"); expect(query).toHaveBeenCalled(); query.mockRestore();
    expect(ways(await show("/pricing"))).not.toEqual(stranger["/pricing"]);
    await sql("update frondsight.members set session_epoch = session_epoch + 1 where id = $1", [id]);
    await like("a new password");
  });
  it("is the only one for whom the database is asked", async () => {
    service();
    const query = vi.spyOn(pool(), "query"), connect = vi.spyOn(pool(), "connect");
    for (const path of ALL) await show(path);
    expect(query).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
  });
});

describe("the frame of the public pages", () => {
  it("names who runs the service, and leaves out what it does not have", async () => {
    service();
    const foot = async () => words((await show("/pricing")).split("<footer")[1]);
    for (const part of ["Acme AB", "Example Street 1, 111 22 Stockholm, Sweden", "Registration number 556000-0000, Swedish Companies Registration Office", "VAT number SE556000000001", "support@example.com"]) expect(await foot()).toContain(part);
    service({ OPERATOR_NUMBER: "none", OPERATOR_VAT: "none" });
    expect(await foot()).toContain("Acme AB"); expect(await foot()).not.toMatch(/number|none/i);
    // The address to write to is known all the same.
    service({ OPERATOR_LAW: undefined });
    expect(await foot()).toContain("support@example.com"); expect(await foot()).not.toContain("Acme");
  });
  it("marks the page that is open, also with campaign tags in its address", async () => {
    service();
    expect((await show("/pricing")).match(/<a href="\/pricing" aria-current="page"/g)).toHaveLength(2);
    expect(await show("/")).not.toContain("aria-current");
  });
  it("counts visits to these pages with the script of this install, when the operator says so", async () => {
    service({ OWN_SITE: "own-site" });
    for (const path of PAGES) expect(await show(path)).toMatch(/<script defer="" src="\/f\.js" data-site="own-site" nonce="a-nonce"><\/script>/);
    // Its links are loaded as pages of their own, so the script never goes along into the app.
    expect(readFileSync(new URL("../components/public/frame.tsx", import.meta.url), "utf8")).not.toContain("next/link");
  });
});

describe("the pictures of the app", () => {
  const folder = new URL("../public/pictures/", import.meta.url), read = (file: string) => readFileSync(new URL(file, folder));
  const files = Object.entries(pictures).flatMap(([name, picture]) => (["light", "dark"] as const).map(theme => ({ file: `${name}-${theme}.${picture[theme]}.webp`, hash: picture[theme], ...picture })));
  it("are all there, and no other", () => {
    expect(readdirSync(folder).sort()).toEqual([...files.map(({ file }) => file), link.file].sort());
  });
  it("are as large as the page says, small to load, and named after what is in them", () => {
    for (const { file, hash, width, height } of files) {
      const bytes = read(file);
      expect(size(bytes), file).toEqual({ width, height }); expect(createHash("sha256").update(bytes).digest("hex").slice(0, 8), file).toBe(hash);
      expect(bytes.length, file).toBeLessThan(100_000);
    }
    const picture = read(link.file);
    expect({ width: picture.readUInt32BE(16), height: picture.readUInt32BE(20) }).toEqual({ width: 1200, height: 630 }); expect(link).toMatchObject({ width: 1200, height: 630 });
    expect(link.file.split(".")[1]).toBe(createHash("sha256").update(picture).digest("hex").slice(0, 8)); expect(picture.length).toBeLessThan(300_000);
  });
  it("can be kept by a browser, because a new one has a new name, and nothing else next to them can", async () => {
    const rule = (await config.headers!()).find(rule => rule.source.startsWith("/pictures"))!, kept = new RegExp(`^${rule.source.replace(":file", "")}$`);
    expect(rule.headers).toEqual([{ key: "cache-control", value: "public, max-age=31536000, immutable" }]);
    for (const file of [...files.map(({ file }) => file), link.file]) expect(`/pictures/${file}`).toMatch(kept);
    for (const path of ["/pictures", "/pictures/", "/pictures/sources", "/pictures/a.webp", "/pictures/settings/a.12345678.webp"]) expect(path).not.toMatch(kept);
  });
  /** Width and height of a WebP file, from its first part. */
  function size(file: Buffer) {
    const kind = file.toString("latin1", 12, 16);
    if (kind === "VP8 ") return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8X") return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 };
    const bits = file.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
});

it("says how large the script really is", async () => {
  service();
  const { outputFiles: [script] } = await build({ ...SCRIPTS["f.js"], write: false }) as { outputFiles: { contents: Uint8Array }[] };
  expect(words(await show("/"))).toContain(`The script is about ${Math.round(gzipSync(script.contents).length / 1000)} kB.`);
});
