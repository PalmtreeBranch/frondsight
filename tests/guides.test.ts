import { signedIn, type Browser } from "./signed-in.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, stop, workspaceIn } from "./helpers.ts";
import PublicLayout from "../app/(public)/layout.tsx";
import Comparisons, { generateMetadata as comparisonsMetadata } from "../app/(public)/compare/page.tsx";
import Comparison, { generateMetadata as comparisonMetadata } from "../app/(public)/compare/[name]/page.tsx";
import Guides from "../app/(public)/guides/page.tsx";
import Guide, { generateMetadata as guideMetadata } from "../app/(public)/guides/[name]/page.tsx";
import sitemap from "../app/sitemap.ts";
import { isPublic, PUBLIC_PAGES } from "../components/public/pages.ts";
import { demoChore } from "../lib/chores/demo.ts";
import { CEILING, HISTORY_MONTHS, planById } from "../lib/billing/plans.ts";
import { pool } from "../lib/core/db.ts";
import { plain, type Block } from "../lib/docs/markdown.ts";
import { opening } from "../lib/docs/read.ts";
import { search } from "../lib/docs/search.ts";
import { compares, isFresh, piece, shelf, type Piece, type Shelf } from "../lib/guides.ts";
import { REPOSITORY } from "../lib/repository.ts";
import config from "../next.config.ts";

/** Guides and comparisons say things that stop being true when the app, a price or a page of somebody else changes. Here is what has to be said again then. */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), app = fileURLToPath(new URL("../app", import.meta.url));
const SHELVES: readonly Shelf[] = ["guides", "compare"], today = () => new Date().toISOString().slice(0, 10);
const forget = () => { for (const name of ["__frondsightGuides", "__frondsightDemo", "__frondsightKept", "__frondsightLimits", "__frondsightGuests", "__frondsightDocsIndex"]) delete (globalThis as Record<string, unknown>)[name]; };
let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ DEMO: "on", ...over }); forget(); };
beforeAll(reset);
afterEach(() => { off(); off = () => {}; vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { off(); await stop(); });
const pieces = () => SHELVES.flatMap(name => shelf(name));

/** A page as it leaves the server, with everything around it, or 404. */
async function open(path: string, browser: Browser): Promise<any> {
  browser.headers.set("x-path", path);
  const [, kind, name] = path.split("?")[0].split("/"), guides = kind === "guides", params = Promise.resolve({ name });
  const html = await browser.show(() => createElement(PublicLayout, null, name ? createElement((guides ? Guide : Comparison) as any, { params }) : createElement((guides ? Guides : Comparisons) as any)));
  return typeof html === "string" ? html.replaceAll("<!-- -->", "") : html;
}
const attributes = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(match => match[1].replaceAll("&amp;", "&"));
const words = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").replace(/\s+/g, " ");
/** Between the header and the foot, which are the same on every page. */
const inside = (html: string) => /<article[\s\S]*<\/article>/.exec(html)?.[0] ?? "";
const heads = (one: Piece) => one.blocks.flatMap(block => (block.kind === "heading" ? [plain(block.words)] : []));
/** What stands below a heading, up to the next one of the same kind. */
const below = (one: Piece, heading: string): Block[] => { const from = one.blocks.findIndex(block => block.kind === "heading" && plain(block.words) === heading), rest = one.blocks.slice(from + 1), to = rest.findIndex(block => block.kind === "heading" && block.level <= 2); return from < 0 ? [] : to < 0 ? rest : rest.slice(0, to); };
const linksIn = (text: string) => [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]);

describe("the files", () => {
  it("are pages, each with a title, a description and a day", () => {
    service();
    for (const name of SHELVES) expect(shelf(name).map(one => `${one.name}.md`).sort()).toEqual(readdirSync(new URL(`../content/${name}`, import.meta.url)).sort());
    const all = pieces(); expect(all.length).toBeGreaterThanOrEqual(8);
    for (const { path, title, description, day } of all) {
      expect(title.length, path).toBeLessThanOrEqual(65); expect(description.length, path).toBeGreaterThanOrEqual(50); expect(description.length, `${path}: ${description}`).toBeLessThanOrEqual(165); expect(description, path).toMatch(/\.$/);
      expect(new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10), path).toBe(day); expect(day <= today(), `${path} was written on a day that is still to come`).toBe(true);
    }
    for (const one of ["title", "description"] as const) expect(new Set(all.map(entry => entry[one])).size).toBe(all.length);
    for (const name of SHELVES) { const orders = shelf(name).map(one => (one as Piece & { order: number }).order); expect(orders.every(Number.isInteger)).toBe(true); expect(new Set(orders).size).toBe(orders.length); }
  });

  it("say their prices, limits and times by name, so that they change along with ours", () => {
    const all = SHELVES.flatMap(name => readdirSync(new URL(`../content/${name}`, import.meta.url)).map(file => `content/${name}/${file}`));
    for (const file of all) { const text = read(file); expect(text, file).not.toMatch(/€|\b24 months\b|\bthree times the plan\b/); expect(text, file).not.toMatch(/[—–!]|\.\.\.(?!\))/); }
    service(); for (const { path, text, title, description, who } of pieces()) expect(`${text}${title}${description}${who}`, path).not.toMatch(/\{\w+(?::\w+)?\}|undefined|NaN/);
  });

  it("refuse to be read with something missing, so nobody publishes half a page", () => {
    const head = "---\ntitle: One or two?\ndescription: What it is.\nday: 2026-12-24\norder: 1\n---\n";
    expect(piece("guides", "one", `${head}Text for {price:starter}, {ceiling} times, {history}, {nothing}.`)).toMatchObject({ path: "/guides/one", text: `Text for €${planById("starter")!.month}, ${CEILING} times, ${HISTORY_MONTHS} months, {nothing}.`, tool: "", source: "content/guides/one.md" });
    expect(() => piece("guides", "one", "Only text.")).toThrow(/^content\/guides\/one\.md: title, description, day, order missing/);
    expect(() => piece("compare", "one", `${head}Text.`)).toThrow(/tool, who missing/);
  });

  it("name the region and the way around blockers as this service has them", () => {
    const cell = (what: string) => { const table = shelf("compare")[0].blocks.find(compares)!; return plain(table.rows.find(row => plain(row[0]) === what)![1]); };
    service({ DATA_REGION: "Finland" }); expect(cell("Where the data lies")).toBe("Finland"); expect(cell("When a browser blocks the script")).toContain("with one DNS record");
    service({ DATA_REGION: "Germany | Finland", OWN_DOMAIN_TARGET: "off" }); expect(cell("Where the data lies")).toBe("Germany   Finland"); expect(cell("When a browser blocks the script")).toContain("a few lines at your host");
    service({ DATA_REGION: "none" }); expect(cell("Where the data lies")).toBe("Named in the contract");
  });
});

describe("a guide", () => {
  it("answers its question at once, for users of any tool, and says what it cannot tell", () => {
    service();
    for (const one of shelf("guides")) {
      expect(one.title, one.path).toMatch(/^[A-Z].+\?$/);
      const first = one.blocks[0]; expect(first.kind, one.path).toBe("text"); expect(first.kind === "text" && plain(first.words), one.path).not.toContain("FrondSight");
      expect(heads(one), one.path).toEqual(["What you need", "Step by step", "How to read it", "What it cannot tell you"]);
      for (const heading of heads(one)) expect(below(one, heading).length, `${one.path}: ${heading}`).toBeGreaterThan(0);
      const steps = below(one, "Step by step").find(block => block.kind === "list"); expect(steps && steps.kind === "list" && steps.items.length, one.path).toSatisfy((many: number) => many >= 3 && many <= 6);
      const many = one.text.split(/\s+/).length; expect(many, one.path).toBeGreaterThanOrEqual(400); expect(many, one.path).toBeLessThanOrEqual(700);
      expect(linksIn(one.text).filter(to => to.startsWith("app:")).length, one.path).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("a comparison", () => {
  /** The pages on which each tool speaks for itself. What somebody else says about it is no source. */
  const HOSTS: Record<string, RegExp> = { DataFast: /^datafa\.st$/, Plausible: /^plausible\.io$/, PostHog: /^posthog\.com$/, Umami: /^(?:docs\.)?umami\.is$/ };
  const rows = (one: Piece) => one.blocks.find(compares)!.rows, cells = (one: Piece, at: number) => rows(one).map(row => plain(row[at]));

  it("says first who should stay with the other tool, and then what that tool does better", () => {
    service();
    for (const one of shelf("compare")) {
      expect(one.title).toBe(`FrondSight or ${one.tool}`); expect(one.who, one.path).toMatch(new RegExp(`^Stay with ${one.tool} if you .+\\.$`));
      expect(heads(one), one.path).toEqual([`Who should stay with ${one.tool}`, "Line by line", `What ${one.tool} does better`, "What we do better", "Moving over"]);
      const entries = (heading: string) => { const list = below(one, heading).find(block => block.kind === "list"); return list?.kind === "list" ? list.items : []; };
      expect(entries(`What ${one.tool} does better`).length, one.path).toBeGreaterThanOrEqual(3); expect(entries("What we do better").length, one.path).toBeLessThanOrEqual(5); expect(entries("What we do better").length, one.path).toBeLessThanOrEqual(entries(`What ${one.tool} does better`).length + 1);
      // What we claim for ourselves leads to where somebody can look at it.
      const ours = one.text.slice(one.text.indexOf("## What we do better"), one.text.indexOf("## Moving over")).split("\n").filter(line => line.startsWith("- ")); for (const line of ours) expect(linksIn(line).some(to => /^(?:app:)?\//.test(to)), `${one.path}: ${line}`).toBe(true);
      expect(one.text, one.path).toContain("We make FrondSight, so check what we say."); expect(one.text, one.path).not.toMatch(/\b(?:best|cheapest|only|unlike|leading|unique|outdated|bloated|expensive|merely|sadly)\b/i);
    }
  });

  it("has the same rows as every other one, with the same words about us", () => {
    service(); const [first, ...others] = shelf("compare"); expect(rows(first).length).toBeGreaterThanOrEqual(12); expect(new Set(cells(first, 0)).size).toBe(rows(first).length);
    for (const one of others) for (const at of [0, 1]) expect(cells(one, at), one.path).toEqual(cells(first, at));
    expect(cells(first, 1).slice(0, 3)).toEqual([`€${planById("starter")!.month}`, `€${planById("scale")!.month}`, `€${planById("m10")!.month}, and you write to us first`]);
  });

  it("names for each line the page where the other one says it, and the day somebody looked", () => {
    service();
    for (const one of shelf("compare")) {
      expect(HOSTS[one.tool], `Say in tests/guides.test.ts where ${one.tool} speaks for itself.`).toBeDefined(); expect(one.blocks.filter(block => block.kind === "table")).toHaveLength(1);
      for (const row of rows(one)) {
        const [what, we, they, where, looked] = row.map(cell => plain(cell)), line = `${one.path}: ${what}`; expect(row, line).toHaveLength(5); for (const cell of [what, we, they]) expect(cell.length, line).toBeGreaterThan(0);
        const url = new URL(where); expect(url.protocol, line).toBe("https:"); expect(url.host, line).toMatch(HOSTS[one.tool]);
        expect(looked, line).toMatch(/^\d{4}-\d\d-\d\d$/); expect(new Date(`${looked}T00:00:00Z`).toISOString().slice(0, 10), line).toBe(looked); expect(looked <= today(), `${line} was looked up on a day that is still to come`).toBe(true); expect(looked >= one.day, `${line} was looked up before the page was looked over`).toBe(true);
      }
      for (const to of linksIn(one.text).filter(to => /^\w+:\/\//.test(to))) { const url = new URL(to); expect(url.protocol).toBe("https:"); expect(url.host, `${one.path} leads to ${to}`).toMatch(HOSTS[one.tool]); }
    }
  });

  it("does not repeat a price of somebody else once it is half a year old", async () => {
    service(); const stranger = await signedIn(), one = shelf("compare")[0], prices = rows(one).filter(row => plain(row[0]).startsWith("Price")).map(row => plain(row[2])); expect(prices.length).toBeGreaterThanOrEqual(3);
    const fresh = words(await open(one.path, stranger)); for (const price of prices) expect(fresh).toContain(price); expect(fresh).not.toContain("too long ago");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(`${one.day}T12:00:00Z`) + 181 * 86_400_000 }); expect(isFresh(one.day)).toBe(false);
    const old = words(await open(one.path, stranger)); for (const price of prices) expect(old).not.toContain(price); expect(old.match(/That is too long ago to repeat them here\./g)).toHaveLength(prices.length); expect(old).toContain(`€${planById("starter")!.month}`); expect(old).toContain(plain(rows(one)[5][2]));
  });
});

describe("the pages", () => {
  const every = () => ["/guides", "/compare", ...pieces().map(one => one.path)];

  it("are whole for a stranger, lead somewhere, and ask the database nothing", async () => {
    service(); const stranger = await signedIn(), asked = vi.spyOn(pool(), "query"), connected = vi.spyOn(pool(), "connect");
    const known = new Set([...PUBLIC_PAGES, "/login", "/signup", "/demo", ...pieces().map(one => one.path)]);
    for (const path of every()) {
      expect(isPublic(path), path).toBe(true); const html = await open(path, stranger), text = inside(html); expect(text.length, path).toBeGreaterThan(500);
      expect(html.match(/<h1[ >]/g), path).toHaveLength(1); expect(text, path).not.toMatch(/<(p|td|th|li|h\d|a)\b[^>]*><\/\1>/); expect(words(text), path).not.toMatch(/undefined|\bnull\b|NaN|app:|\[object/);
      const ids = attributes(html, "id"); expect(new Set(ids).size, path).toBe(ids.length);
      for (const to of attributes(text, "href")) {
        const [address, part] = to.split("#");
        if (address.startsWith("/docs/")) expect(opening(to.slice(6)), `${path} leads to ${to}`).toBeDefined();
        else if (to.startsWith("#")) expect(ids, `${path} leads to ${to}`).toContain(part);
        else if (address.startsWith("/")) expect(known.has(address) || address.startsWith("/demo/"), `${path} leads to ${to}`).toBe(true);
        else expect(to.startsWith("mailto:") || to.startsWith(`${REPOSITORY}/edit/main/content/`) || /^https:\/\/(?:datafa\.st|plausible\.io|posthog\.com|(?:docs\.)?umami\.is)\//.test(to), `${path} leads to ${to}`).toBe(true);
      }
    }
    expect(asked).not.toHaveBeenCalled(); expect(connected).not.toHaveBeenCalled();
    for (const one of pieces()) expect(existsSync(new URL(`../${one.source}`, import.meta.url))).toBe(true);
  });

  it("list every one with a line that says for whom it is", async () => {
    service(); const stranger = await signedIn();
    for (const name of SHELVES) { const text = inside(await open(`/${name}`, stranger)), said = words(text); for (const one of shelf(name)) { expect(attributes(text, "href")).toContain(one.path); expect(said).toContain(one.title); expect(said).toContain(one.who || one.description); } }
    for (const one of pieces()) { const others = attributes(inside(await open(one.path, stranger)), "href").filter(to => shelf(one.shelf).some(other => other.path === to)); expect(others, one.path).toHaveLength(Math.min(3, shelf(one.shelf).length - 1)); expect(others).not.toContain(one.path); }
  });

  it("lead somebody with a site into their own, others into the demo, and nobody to a demo that is not there", async () => {
    await reset(); service(); const guide = shelf("guides")[0], into = linksIn(guide.text).filter(to => to.startsWith("app:")).map(to => to.slice(4)), workspace = await workspaceIn("active", { name: "Acme" });
    const member = await makeMember("ann@example.com", "viewer", workspace), ann = await signedIn(member); await makeSite("acme", { workspace_id: workspace, name: "Acme shop" });
    const own = inside(await open(guide.path, ann)); for (const to of into) expect(attributes(own, "href")).toContain(`/acme${to}`); expect(words(own)).toContain("The links into the app lead to Acme shop."); expect(attributes(own, "href").some(to => to.startsWith("/demo"))).toBe(false);
    await makeSite("second", { workspace_id: workspace, name: "Second" }); const two = inside(await open(guide.path, ann)); for (const to of into) expect(attributes(two, "href")).toContain(`/demo${to}`); expect(words(two)).not.toContain("The links into the app lead to");
    service({ DEMO: undefined }); const none = inside(await open(guide.path, await signedIn())); expect(attributes(none, "href").some(to => /^\/demo|^app:/.test(to))).toBe(false); expect(words(none)).toContain("Sort by Per visitor");
  });

  it("are there on a service alone", async () => {
    service(); const stranger = await signedIn(), [one, two] = SHELVES.map(name => shelf(name)[0]);
    for (const path of ["/guides/nothing", "/compare/nothing", `/guides/${two.name}`, `/compare/${one.name}`, "/guides/__proto__"]) expect(await open(path, stranger), path).toBe(404);
    off(); off = () => {}; await insert("members", { email: "own@example.com", role: "admin" }).catch(() => undefined);
    for (const path of ["/guides", "/compare", one.path, two.path]) expect(await open(path, stranger), path).toBe(404);
    await expect(guideMetadata({ params: Promise.resolve({ name: one.name }) })).rejects.toThrow();
  });

  it("tell search engines what they are about, once anybody can sign up", async () => {
    service(); const stranger = await signedIn(), one = shelf("compare")[0], said = await stranger.run(() => comparisonMetadata({ params: Promise.resolve({ name: one.name }) })); expect(said).toMatchObject({ description: one.description }); expect(JSON.stringify(said)).toContain(one.title);
    expect(JSON.stringify(await stranger.run(() => comparisonsMetadata()))).toContain("FrondSight or another tool");
    const listed = await stranger.run(() => sitemap()) as { url: string; lastModified?: string }[]; for (const { path, day } of pieces()) expect(listed.find(entry => new URL(entry.url).pathname === path), path).toMatchObject({ lastModified: day });
    const data = [...(await open(one.path, stranger) as string).matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap(([, text]) => JSON.parse(text)["@graph"]); expect(data.map(entry => entry["@type"])).toEqual(["Article", "BreadcrumbList"]); expect(data[0]).toMatchObject({ headline: one.title, dateModified: one.day });
    service({ SIGNUP: "off" }); expect(await stranger.run(() => sitemap())).toEqual([]);
  });

  it("are found by the search of the documentation, and on a service alone", () => {
    const found = (what: string) => search(what).map(one => one.to.split("#")[0]);
    service(); expect(found("which channel brings customers who pay")).toContain("/guides/best-channel"); expect(found("plausible")).toContain("/compare/plausible");
    off(); off = () => {}; forget(); for (const what of ["plausible", "which channel brings customers who pay"]) { expect(found(what).length).toBeGreaterThan(0); expect(found(what).some(to => /^\/(?:guides|compare)\//.test(to))).toBe(false); }
  });

  it("come along into a build", async () => expect(JSON.stringify((await config.outputFileTracingIncludes as Record<string, string[]>) ?? {})).toContain("./content/**/*.md"));
});

describe("the links into the app", () => {
  beforeAll(async () => { service(); await reset(); forget(); await demoChore.run(null, { state: {} as never, now: new Date(), signal: new AbortController().signal }); }, 120_000);
  /** What a guide says stands behind each link. Whoever adds a link says here what somebody sees there. */
  const SHOWS: Record<string, (string | RegExp)[]> = {
    "/accounts": ["Who pays", "Came from", "Likely to pay"], "/alerts": ["Gone quiet", "Stuck before connecting a number"], "/funnels": ["Signup to first real call", "Number connected"], "/live": ["Who is on the site"], "/notes": ["What it brought", "The podcast episode is out"],
    "/retention": ["Comes back with", "Week 1"], "/revenue?view=recurring": ["What came and what went"], "/revenue?view=recurring&range=90d": ["What came and what went", "What comes next", "Last 90 days"], "/revenue?view=recurring&range=90d&split=channel": ["Lost per month", "Email", "Last 90 days"],
    "/sources?by=channel": ["Per visitor", "Email"], "/sources?by=channel&range=90d": ["We know the visit behind", "Per visitor", "Last 90 days"], "/sources?by=channel&range=90d&sort=each": ["Per visitor", "Last 90 days"], "/sources?by=channel&range=90d&sort=each&renewals=without": ["Without renewals", "only first payments count", "Per visitor"], "/sources?by=channel&credit=last&range=90d": ["Last visit", "Last 90 days"],
    "/sources?by=service&range=90d": ["Google", "ChatGPT", "Last 90 days"], "/sources?by=utm_campaign&range=90d": ["autumn-season", "New recurring", "Last 90 days"], "/sources?view=links": ["Make a link", "Campaign", "Podcast, autumn season"],
  };

  it("open what the text says, for a stranger who looks at the demo", async () => {
    service(); const wanted = new Set(pieces().flatMap(one => linksIn(one.text)).filter(to => to.startsWith("app:")).map(to => to.slice(4))); expect([...wanted].sort(), "Say in tests/guides.test.ts what stands behind each link.").toEqual(Object.keys(SHOWS).sort());
    for (const [to, seen] of Object.entries(SHOWS)) {
      const stranger = await signedIn(), [path, query = ""] = to.split("?"), Page = (await import(/* @vite-ignore */ `${app}/[site]${path}/page.tsx`)).default; stranger.headers.set("x-path", `/demo${to}`);
      const html = await stranger.show(Page, { site: "demo" }, Object.fromEntries(new URLSearchParams(query))); expect(typeof html, to).toBe("string"); expect(html, to).not.toMatch(/\$RX\(|data-dgst=/);
      const text = words(html.replaceAll("<!-- -->", "")); for (const word of seen) if (typeof word === "string") expect(text, to).toContain(word); else expect(text, to).toMatch(word);
      if (query.includes("sort=each")) expect(html, to).toMatch(/aria-sort="descending"[^>]*>(?:<[^>]+>)*Per visitor/);
    }
  }, 120_000);
});
