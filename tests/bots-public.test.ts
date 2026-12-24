import { NextRequest } from "next/server";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { signedIn } from "./signed-in.ts";
import { hostedOn, insert, makeMember, makeSite, reset, stop } from "./helpers.ts";
import BotsInApp from "../app/[site]/bots/page.tsx";
import PublicLayout from "../app/(public)/layout.tsx";
import BotsPage, { generateMetadata as listMetadata } from "../app/(public)/bots/page.tsx";
import Bot, { generateMetadata as botMetadata } from "../app/(public)/bots/[id]/page.tsx";
import sitemap from "../app/sitemap.ts";
import { fits, type Line } from "../components/public/bots/list.tsx";
import { TRAINING } from "../components/public/bots/pages.tsx";
import { isPublic } from "../components/public/pages.ts";
import { CLASSES, PUBLIC_BOTS, ROBOTS_ONLY, UNNAMED } from "../lib/bots/public.ts";
import { proxy } from "../proxy.ts";

let off = () => {};
beforeAll(reset);
afterEach(() => { off(); off = () => {}; });
afterAll(stop);

type Browser = Awaited<ReturnType<typeof signedIn>>;
const service = () => { off(); off = hostedOn(); };
/** A page as it leaves the server, with the frame around it, or where it leads to. */
async function open(path: string, browser: Browser): Promise<any> {
  browser.headers.set("x-path", path); const id = path.slice("/bots/".length);
  const html = await browser.show(() => createElement(PublicLayout, null, id ? createElement(Bot, { params: Promise.resolve({ id }) }) : createElement(BotsPage)));
  return typeof html === "string" ? html.replaceAll("<!-- -->", "") : html;
}
const plain = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").replace(/\s+/g, " ");
const hrefs = (html: string) => [...html.matchAll(/ href="([^"]*)"/g)].map(match => match[1].replaceAll("&amp;", "&"));
const line = (id: string): Line => { const bot = PUBLIC_BOTS.find(one => one.id === id)!; return { id, name: bot.name, company: bot.company, kind: bot.class, label: CLASSES[bot.class].label, does: bot.does, names: bot.names }; };

describe("the list of bots", () => {
  it("has every bot with its maker and its purpose, and a page for each", async () => {
    service(); const stranger = await signedIn(), html = await open("/bots", stranger), text = plain(html), links = hrefs(html);
    for (const { id, name, company, does } of PUBLIC_BOTS) { expect(links, id).toContain(`/bots/${id}`); expect(text, id).toContain(`${name} ${company}`); expect(text, id).toContain(does); }
    for (const { token } of ROBOTS_ONLY) expect(text).toContain(token); for (const { what } of UNNAMED) expect(text).toContain(what);
    expect(text).toContain(`${PUBLIC_BOTS.length} bots of`); expect(html.match(/<h1/g)).toHaveLength(1); expect(text).not.toMatch(/undefined|\bnull\b|NaN/);
  });
  it("finds a bot by its name, its maker, its purpose, or by a whole line of a log", () => {
    expect(fits(line("gptbot"), "")).toBe(true); expect(fits(line("gptbot"), " openai  train ")).toBe(true); expect(fits(line("gptbot"), "GPTBOT")).toBe(true); expect(fits(line("gptbot"), "google")).toBe(false); expect(fits(line("googlebot"), "openai")).toBe(false);
    expect(fits(line("google-read-aloud"), "ads google")).toBe(false); expect(fits(line("google-adsbot"), "ads google")).toBe(true); expect(fits(line("gptbot"), "bot")).toBe(true);
    const log = '66.249.66.1 - - [24/Dec/2026:08:00:00 +0000] "GET /pricing HTTP/1.1" 200 5124 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"'; expect(fits(line("googlebot"), log)).toBe(true); expect(fits(line("bingbot"), log)).toBe(false);
    for (const { id, agent } of PUBLIC_BOTS) if (agent) expect(fits(line(id), agent), id).toBe(true);
  });
  it("asks everything that collects for training to stay away, each once", () => {
    const lines = TRAINING.split("\n"), names = lines.slice(0, -1).map(one => /^User-agent: ([\w-]+)$/.exec(one)?.[1]);
    expect(lines.at(-1)).toBe("Disallow: /"); expect(names).not.toContain(undefined); expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "Applebot-Extended"]));
    for (const never of ["Googlebot", "Bingbot", "OAI-SearchBot", "ChatGPT-User", "Applebot", "Claude-User"]) expect(names).not.toContain(never);
  });
});

describe("the page of a bot", () => {
  it("says for all of them what is known, each thing once, and leads only to pages that exist", async () => {
    service(); const stranger = await signedIn(), titles = new Set<string>(), about = new Set<string>();
    for (const bot of PUBLIC_BOTS) {
      const html = await open(`/bots/${bot.id}`, stranger), text = plain(html), ids = [...html.matchAll(/ id="([^"]*)"/g)].map(match => match[1]);
      expect(html.match(/<h1/g), bot.id).toHaveLength(1); expect(new Set(ids).size, bot.id).toBe(ids.length); expect(text, bot.id).not.toMatch(/undefined|\bnull\b|NaN|\[object/);
      for (const said of [bot.does, bot.company, ...(bot.agent ? [bot.agent] : []), ...bot.proofs.map(proof => proof.text), bot.keepOut.robotsText, bot.keepOut.nginxText]) expect(text, `${bot.id}: ${said}`).toContain(said);
      for (const note of bot.notes) expect(text.split(note).length - 1, `${bot.id}: ${note}`).toBe(1);
      // Nobody reads that it can be proven and that it cannot.
      expect(text.includes("prove who it is") || text.includes("proves who it is"), bot.id).toBe(bot.proofs.length > 0); if (!bot.proofs.length) expect(text, bot.id).toMatch(/There is no way to prove it/);
      for (const href of hrefs(html).filter(to => to.startsWith("/bots/"))) expect(PUBLIC_BOTS.some(one => `/bots/${one.id}` === href), `${bot.id}: ${href}`).toBe(true);
      const { title, description } = await botMetadata({ params: Promise.resolve({ id: bot.id }) }) as { title: { absolute: string }; description: string };
      titles.add(title.absolute); about.add(description); expect(description.length, bot.id).toBeLessThanOrEqual(160); expect(description.length, bot.id).toBeGreaterThan(20);
    }
    expect(titles.size).toBe(PUBLIC_BOTS.length); expect(about.size).toBe(PUBLIC_BOTS.length);
  }, 120_000);
  it("is not there for a bot that nobody knows", async () => {
    service(); const stranger = await signedIn();
    for (const id of ["nobody", "GPTBot", "constructor", "__proto__"]) expect(await open(`/bots/${id}`, stranger), id).toBe(404);
  });
});

describe("who reads them", () => {
  it("everybody on a service, and search engines find each of them", async () => {
    service(); const listed = (await sitemap()).map(({ url }) => new URL(url).pathname);
    for (const path of ["/bots", ...PUBLIC_BOTS.map(({ id }) => `/bots/${id}`)]) { expect(listed, path).toContain(path); expect(isPublic(path), path).toBe(true); expect(proxy(new NextRequest(`https://stats.example.com${path}`)).headers.get("x-robots-tag"), path).toBe("all"); }
    for (const path of ["/bots/", "/bots/a/b", "/s1/bots", "/botsy"]) expect(isPublic(path), path).toBe(false);
    expect(listMetadata()).toMatchObject({ title: "Bots that read websites", robots: { index: true }, alternates: { canonical: "/bots" } });
  });
  it("on an install of one's own whoever is signed in, and the page Bots leads there", async () => {
    const site = await makeSite("s1"), stranger = await signedIn(), member = await signedIn(await makeMember("viewer@example.com", "viewer", site.workspace_id));
    for (const path of ["/bots", "/bots/gptbot"]) { expect(await open(path, stranger)).toBe(`/login?next=${encodeURIComponent(path)}`); expect(await open(path, member)).toContain("Back to FrondSight"); }
    await insert("crawls", { site_id: "s1", hour: new Date(Math.floor(Date.now() / 3_600_000 - 1) * 3_600_000), bot: "gptbot", proof: "list", path: "/", status: 200, hits: 3 });
    const page = async (bot?: string) => hrefs(String(await member.show(BotsInApp, { site: "s1" }, bot ? { bot } : {})));
    expect(await page("gptbot")).toContain("/bots/gptbot"); for (const all of [undefined, "company:openai"]) expect((await page(all)).filter(to => to.startsWith("/bots"))).toEqual([]);
  });
});
