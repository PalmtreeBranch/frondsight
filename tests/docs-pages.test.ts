import { signedIn, type Browser } from "./signed-in.ts";
import { Blocks } from "@/components/public/docs/blocks";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeMember, makeSite, reset, stop } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import PublicLayout from "../app/(public)/layout.tsx";
import DocsLayout from "../app/(public)/docs/layout.tsx";
import DocsHome from "../app/(public)/docs/page.tsx";
import Chapter, { generateMetadata } from "../app/(public)/docs/[...path]/page.tsx";
import News from "../app/(public)/news/page.tsx";
import Version, { generateMetadata as versionMetadata } from "../app/(public)/news/[version]/page.tsx";
import { GET as feed } from "../app/(public)/news/feed.xml/route.ts";
import { can, ROLES, type Role } from "../lib/auth/roles.ts";
import { pool } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { anchor, parse, plain, type Block, type Words } from "../lib/docs/markdown.ts";
import { html as elsewhere } from "../lib/docs/html.ts";
import { newer, releases, releasesIn } from "../lib/docs/news.ts";
import { pageOf, placeOf } from "../lib/docs/places.ts";
import { beside, chapters, fill, leads, library, markdown, opening, OWN } from "../lib/docs/read.ts";
import { sellingPrompt } from "../lib/install.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { VERSION } from "../lib/version.ts";
import config from "../next.config.ts";

/** The documentation in the browser: the same files as at GitHub, and nothing of them may look odd, lead nowhere or say something about another reader. */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), there = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));
/** All of `sdk/` comes along when the app is built, or a link to a file in there would lead nowhere. */
const handed = read("scripts/build-tracker.mjs").includes('cpSync("sdk", "public/sdk", { recursive: true })');
let off = () => {};
beforeAll(reset);
beforeEach(() => { off = () => {}; });
afterEach(() => off());
afterAll(stop);

/** A page as it leaves the server, with everything around it, or where it leads to. */
async function open(path: string, browser: Browser): Promise<any> {
  browser.headers.set("x-path", path);
  const [, kind, ...parts] = path.split(/[?#]/)[0].split("/"), news = kind === "news";
  const page = parts.length ? createElement((news ? Version : Chapter) as any, { params: Promise.resolve(news ? { version: parts.join("/") } : { path: parts }) }) : createElement((news ? News : DocsHome) as any);
  const html = await browser.show(() => createElement(PublicLayout, null, news ? page : createElement(DocsLayout as any, null, page)));
  return typeof html === "string" ? html.replaceAll("<!-- -->", "") : html;
}
const attributes = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map(match => match[1].replaceAll("&amp;", "&"));
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").replace(/\s+/g, " ");
const every = () => ["/docs", ...[...library().all.keys()].map(path => `/docs/${path}`), "/news", ...releases().map(({ version }) => `/news/${version}`)];

describe("the files", () => {
  it("are read whole, and nothing in them is unknown to the reader", () => expect(library().strange).toEqual([]));
  it("stand in the contents, each once, with a line that says what is in it", () => {
    const listed = chapters().map(one => one.path);
    expect([...listed].sort()).toEqual(readdirSync(new URL("../docs", import.meta.url)).filter(name => name.endsWith(".md") && name !== "README.md").map(name => name.slice(0, -3)).sort());
    expect(new Set(listed).size).toBe(listed.length);
    for (const one of chapters()) { expect(one.name, one.path).toMatch(/^\p{Lu}/u); expect(one.about, one.path).toMatch(/^[\p{Lu}`].{10,110}\.$/u); }
  });
  it("lead from one to the next, also where each question reads them anew", () => {
    const row = chapters().map(one => one.path), kind = process.env.NODE_ENV, way: string[] = [], next = (path: string) => { const { before, after } = beside(library().all.get(path)!); return [before?.path, after?.path]; };
    for (let at: string | undefined = row[0]; at && way.length <= row.length; [, at] = next(at)) way.push(at); expect(way).toEqual(row);
    try { (process.env as Record<string, string>).NODE_ENV = "development"; expect(next(row[0])).toEqual([undefined, row[1]]); expect(next(row[2])).toEqual([row[1], row[3]]); } finally { (process.env as Record<string, string | undefined>).NODE_ENV = kind; }
    const guides = library().all.get("install")!.below; expect(beside(guides[1])).toMatchObject({ before: { path: guides[0].path }, after: { path: guides[2].path } });
  });
  it("have titles and descriptions that search engines can tell apart", () => {
    const all = [...library().all.values()];
    for (const { path, title, description } of all) { expect(title.length, path).toBeGreaterThan(2); expect(description.length, `${path}: ${description}`).toBeGreaterThanOrEqual(50); expect(description.length, `${path}: ${description}`).toBeLessThanOrEqual(160); expect(description, path).toMatch(/[.?]$/); }
    expect(new Set(all.map(one => one.title)).size).toBe(all.length); expect(new Set(all.map(one => one.description)).size).toBe(all.length);
  });
  it("are there wherever a page of the app or of the public site leads to them", () => {
    const own = /^(app\/\(public\)\/docs|components\/public\/docs|lib\/docs)\//, files = ["app", "components", "lib"].flatMap(folder => readdirSync(new URL(`../${folder}`, import.meta.url), { recursive: true }).map(name => `${folder}/${name}`)).filter(file => /\.tsx?$/.test(file) && !own.test(file));
    const links = files.flatMap(file => [...read(file).matchAll(/["'`]\/docs\/([\w/-]+(?:#[\w-]+)?)["'`]/g)].map(([, at]) => ({ file, at }))); expect(links.length).toBeGreaterThan(5);
    for (const { file, at } of links) expect(opening(at), `${file} leads to /docs/${at}`).toBeDefined();
  });
  it("come along into a build and an image", async () => {
    expect(Object.values(config.outputFileTracingIncludes!).flat()).toEqual(expect.arrayContaining(["./docs/*.md", "./CHANGELOG.md"]));
    expect(read(".dockerignore").split("\n").filter(line => /^docs|^\*|CHANGELOG/.test(line))).toEqual(["docs/*.png", "*.tsbuildinfo"]);
  });
});

describe("the reader of Markdown", () => {
  const kinds = (text: string) => parse(text).blocks.map(block => block.kind);
  it("knows what our guides use", () => {
    expect(kinds("# One\n\nText over\ntwo lines.\n\n- a\n- b\n\n1. c\n\n| x | y |\n| --- | --- |\n| 1 | `a \\| b` |\n\n```js\nx\n```")).toEqual(["heading", "text", "list", "list", "table", "code"]);
    const [table] = parse("| x | y |\n| --- | --- |\n| 1 | `a \\| b` |").blocks as Extract<Block, { kind: "table" }>[]; expect(table.rows[0][1]).toEqual([{ code: "a | b" }]);
    expect(parse("A **bold `**` word**, *soft*, [a `link`](x.md#y) and https://example.com/a.").blocks[0]).toEqual({ kind: "text", words: ["A ", { strong: ["bold ", { code: "**" }, " word"] }, ", ", { em: ["soft"] }, ", ", { to: "x.md#y", words: ["a ", { code: "link" }] }, " and ", { to: "https://example.com/a", words: ["https://example.com/a"] }, "."] });
    // Items with lines of their own, and a step that has code and a sentence in it.
    const [list] = parse("1. First\n\n   ```bash\n   ls\n   ```\n\n   Then.\n2. Second").blocks as Extract<Block, { kind: "list" }>[]; expect(list.items.map(item => item.map(block => block.kind))).toEqual([["text", "code", "text"], ["text"]]);
    expect(parse("- [ ] Do it").blocks[0]).toMatchObject({ boxes: true, items: [[{ kind: "text", words: ["Do it"] }]] });
  });
  it("shows a quote as a word on the side", () => {
    const { blocks, strange } = parse("Before.\n> New, with `code`.\n> Tell [us](accounts.md).\n>\n> - a\n\nAfter."); expect(strange).toEqual([]); expect(blocks.map(block => block.kind)).toEqual(["text", "quote", "text"]);
    const shown = renderToStaticMarkup(createElement(Blocks, { blocks, about: "", around: { from: "ads", filling: {}, way: to => to } }));
    expect(shown).toMatch(/^<p>Before\.<\/p><div role="note" class="[^"]+"><p>New, with <code>code<\/code>\. Tell <a [^>]*href="\/docs\/accounts">us<\/a>\.<\/p><ul><li>a<\/li><\/ul><\/div><p>After\.<\/p>$/);
    expect(elsewhere(blocks, to => to)).toContain("<blockquote><p>New, with <code>code</code>. Tell <a href=\"accounts.md\">us</a>.</p>\n<ul><li>a</li></ul></blockquote>");
  });
  it("gives headings the addresses that GitHub gives them", () => {
    expect(anchor("What's new, in 0.2.0?")).toBe("whats-new-in-020"); expect(anchor("`data-hosts` and `a_b`")).toBe("data-hosts-and-a_b");
    expect(parse("# Same\n\n## Same\n\n## Same").blocks.map(block => (block as { id: string }).id)).toEqual(["same", "same-1", "same-2"]);
  });
  it("leaves everything else as text, and says so", () => {
    for (const odd of ["<img src=x onerror=alert(1)>", "> # A heading", ">", "> said\nand hanging on", "Text with <b>tags</b>.", "* star", "---", "A [link] to nothing", "**never closed", "line  \nbreak", "[a]: https://example.com", "| a | b |\n| --- | --- |\n| only one |", "```\nno end"]) expect(parse(odd).strange, odd).not.toEqual([]);
    expect(parse("<script>alert(1)</script>").blocks).toEqual([{ kind: "text", words: ["<script>alert(1)</script>"] }]);
  });
});

describe("a place that a guide names", () => {
  it("is where the app has it", () => {
    const tabs = [...read("app/[site]/settings/page.tsx").match(/const TABS = .*/)![0].matchAll(/value: "([a-z]+)", label: "([^"]+)"/g)].map(match => [match[2], match[1]]);
    expect(tabs.length).toBeGreaterThan(8);
    for (const [label, tab] of tabs) expect(placeOf(`Settings → ${label}`, { hosted: false, edits: true, runs: true })).toBe(`settings?tab=${tab}`);
    for (const page of ["sources", "leads", "revenue"]) for (const [, value, label] of read(`app/[site]/${page}/page.tsx`).match(/const VIEWS = .*?;/)![0].matchAll(/value: "([a-z]+)", label: "([^"]+)"/g)) expect([undefined, `${page}?view=${value}`]).toContain(placeOf(`${page[0].toUpperCase()}${page.slice(1)} → ${label}`, { hosted: false, edits: true, runs: true }));
    expect(placeOf("Settings, Sharing, \"Make the link\"", { hosted: true, edits: true, runs: true })).toBe("settings?tab=sharing"); expect(placeOf("Settings > Notifications", { hosted: true, edits: true, runs: true })).toBe("settings?tab=notifications");
  });
  it("is left as words for somebody who does not have it", () => {
    for (const said of ["Settings → Team", "Settings → Server"]) expect(placeOf(said, { hosted: true, edits: true, runs: true }), said).toBeUndefined();
    expect(placeOf("Settings → Sharing", { hosted: false, edits: false, runs: false })).toBeUndefined(); expect(placeOf("Settings → Tracking", { hosted: false, edits: false, runs: false })).toBe("settings?tab=install");
    // Somebody who may change a site and is no admin sees nothing of the server.
    expect(placeOf("Settings → Server", { hosted: false, edits: true, runs: false })).toBeUndefined(); expect(placeOf("Settings → Sharing", { hosted: false, edits: true, runs: false })).toBe("settings?tab=sharing");
    for (const said of ["Settings", "Install", "constructor → name", "Settings → constructor", ""]) expect(placeOf(said, { hosted: false, edits: true, runs: true }), said).toBeUndefined();
  });
  it("is in the settings of exactly those who are led there", async () => {
    const tabs = [...read("app/[site]/settings/page.tsx").match(/const TABS = .*/)![0].matchAll(/value: "([a-z]+)", label: "([^"]+)"/g)];
    for (const hosted of [true, false]) {
      off = hosted ? hostedOn() : () => {}; await reset(); const { workspace } = await makeMember(); await makeSite("one1", { workspace_id: workspace });
      for (const role of Object.keys(ROLES) as Role[]) {
        const html: string = await (await signedIn(await makeMember(`${role}@example.com`, role, workspace))).show(Settings, { site: "one1" }), shown = attributes(html.slice(html.indexOf('aria-label="Section"')).split("</button></div>")[0], "data-value");
        const led = tabs.filter(([, , label]) => placeOf(`Settings → ${label}`, { hosted, edits: can(role, "manage"), runs: can(role, "plan") })).map(([, tab]) => tab);
        expect(shown.length, role).toBeGreaterThan(2); expect(led.sort(), `${role}, ${hosted ? "a service" : "an own install"}`).toEqual(shown.sort());
      }
      off(); off = () => {};
    }
  });
  it("can be one of a service, and is one for whoever has it", () => {
    const here = { hosted: true, member: true, workspace: "7f", runs: true }, tabs = [...read("app/workspace/[id]/page.tsx").match(/const TABS = .*/)![0].matchAll(/value: "([a-z]+)", label: "([^"]+)"/g)]; expect(tabs).toHaveLength(4);
    for (const [, tab, label] of tabs) { expect(pageOf(`Workspace → ${label}`, here)).toBe(`/workspace/7f?tab=${tab}`); for (const less of [{ ...here, workspace: undefined }, { ...here, hosted: false }]) expect(pageOf(`Workspace → ${label}`, less)).toBeUndefined(); }
    // Only an admin has the tab with the data.
    expect(["Plan", "People", "Keys and apps", "Data"].map(label => pageOf(`Workspace → ${label}`, { ...here, runs: false }))).toEqual(["/workspace/7f?tab=plan", "/workspace/7f?tab=people", "/workspace/7f?tab=keys", undefined]);
    expect(pageOf("Your account", here)).toBe("/account"); expect(pageOf("Your account", { hosted: false, member: true })).toBe("/account"); for (const hosted of [true, false]) expect(pageOf("Your account", { hosted, member: false })).toBeUndefined(); expect(pageOf("Pricing", { hosted: true, member: false })).toBe("/pricing"); expect(pageOf("Pricing", { ...here, hosted: false })).toBeUndefined();
    for (const said of ["Workspace", "Workspace → constructor", "Plan", ""]) expect(pageOf(said, here), said).toBeUndefined();
  });
});

describe("a figure of the app", () => {
  it("is explained by the name that stands above it", () => {
    const files = readdirSync(new URL("../app/[site]", import.meta.url), { recursive: true }).map(String).filter(name => name.endsWith(".tsx")).map(name => `app/[site]/${name}`), named = files.flatMap(file => [...read(file).matchAll(/<Stat label=(?:"([^"]+)"|\{`([^`]+)`\})|label: (?:"([^"]+)"|`([^`]+)`), unit:/g)].map(match => match.slice(1).find(Boolean)!)); expect(new Set(named).size).toBeGreaterThan(20);
    // The word for a customer is one that each site chooses.
    const plainly = (label: string) => label.replaceAll("${an(noun)}", "an account").replaceAll("${nouns}", "accounts").replaceAll("${noun}", "account").toLowerCase();
    const rows = library().all.get("figures")!.blocks.flatMap(block => (block.kind === "table" ? block.rows.map(([first]) => plain(first)) : [])).map(row => row.toLowerCase()), bold = [...read("docs/figures.md").matchAll(/\*\*([^*]+)\*\*/g)].map(match => match[1].toLowerCase());
    expect([...new Set(named.map(plainly))].filter(label => ![...rows, ...bold].some(row => row === label || row.endsWith(` ${label}`)))).toEqual([]);
  });
  it("counts whoever signed in once, on however many days and devices, and the chapter says so", async () => {
    await makeSite("counted"); const visit = (visitor: string, days: number, user: string | null) => { const when = new Date(Date.now() - days * 86_400_000 - 60_000); return insert("sessions", { id: crypto.randomUUID(), site_id: "counted", visitor_id: visitor, user_id: user, started_at: when, last_at: when, pageviews: 1, entry_path: "/", exit_path: "/", channel: "Direct" }); };
    await visit("phone", 1, "u1"); await visit("computer", 1, "u1"); await visit("computer later", 3, "u1"); await visit("somebody", 1, null); await visit("somebody later", 3, null);
    expect(await reportByName("get_overview")!.run((await siteById("counted", true))!, { range: "7d" })).toMatchObject({ web: { visitors: 3, visits: 5 } });
    const { blocks } = library().all.get("figures")!, row = blocks.flatMap(block => (block.kind === "table" ? block.rows : [])).find(([name]) => plain(name) === "Visitors")!; expect(plain(row[1])).toContain("Whoever signed in is one, on however many days and devices.");
    expect(read("docs/figures.md")).toMatch(/\*\*More visitors than people you know of\.\*\* Whoever \[signed in\]\(tracking\.md#say-who-is-signed-in\) is one visitor/);
  });
});

describe("the pages", () => {
  it.each([["a service", true], ["an install of one's own", false]])("have links and headings that work on %s", async (_, service) => {
    if (service) off = hostedOn();
    await reset(); const member = await makeMember(), browser = await signedIn(member); await makeSite("s1", { workspace_id: member.workspace });
    const pages = new Map<string, string>(); for (const path of every()) pages.set(path, await open(path, browser));
    const wrong: string[] = [], ids = new Map([...pages].map(([path, html]) => [path, attributes(html, "id")]));
    for (const [path, html] of pages) {
      const levels = [...html.matchAll(/<h([1-6])\b/g)].map(match => Number(match[1])); expect(levels.filter(level => level === 1), path).toHaveLength(1);
      expect(levels.every((level, i) => level <= (levels[i - 1] ?? 0) + 1), `${path}: ${levels}`).toBe(true);
      expect(new Set(ids.get(path)).size, path).toBe(ids.get(path)!.length);
      // Every table that scrolls is a place of its own to whoever hears the page, so two of them need two names.
      const places = [...html.matchAll(/ role="region" aria-label="([^"]*)"/g)].map(match => match[1]); expect(places.filter((name, i) => places.indexOf(name) !== i), path).toEqual([]);
      expect(/undefined|\[object|NaN/.exec(words(html.replace(/<pre[\s\S]*?<\/pre>/g, ""))), path).toBeNull();
      for (const href of new Set(attributes(html, "href"))) {
        const [to, part] = href.split("#"), file = /^https:\/\/github\.com\/PalmtreeBranch\/frondsight\/(?:blob|edit)\/main\/([^?#]+)$/.exec(to)?.[1];
        const fine = file ? there(file) : /^(https?|mailto):/.test(href) ? true : to === "" ? part === "content" || ids.get(path)!.includes(part) : to.startsWith("/docs/") && to.endsWith(".md") ? pages.has(to.slice(0, -3).replace(/\/README$/, ""))
          : pages.has(to) ? !part || ids.get(to)!.includes(part) : to.startsWith("/sdk/") ? handed && there(to.slice(1)) : /^\/s1\/(settings|sources|leads|revenue)\?/.test(to) || (service ? ["/", "/pricing", "/guides", "/compare", "/bots", "/terms", "/privacy", "/dpa", "/news/feed.xml", "/account", ...["plan", "people", "data"].map(tab => `/workspace/${member.workspace}?tab=${tab}`)] : ["/", "/account"]).includes(to);
        if (!fine) wrong.push(`${path}: ${href}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it("are for everybody on a service, and on an install of one's own for whoever is signed in", async () => {
    await reset(); await makeMember(); const stranger = await signedIn(), member = await signedIn(await makeMember("viewer@example.com", "viewer"));
    for (const path of ["/docs", "/docs/attribution", "/docs/install/next", "/docs/there-is-none"]) { expect(await open(path, stranger), path).toBe(`/login?next=${encodeURIComponent(path)}`); expect(await open(path, member), path)[path.endsWith("none") ? "toBe" : "toContain"](path.endsWith("none") ? 404 : "Back to FrondSight"); }
    off = hostedOn();
    for (const path of ["/docs", "/docs/attribution", "/docs/install/next"]) { const html = await open(path, stranger); expect(html, path).toContain('href="/pricing"'); expect(html, path).toContain(`href="/login?next=${encodeURIComponent(path)}" rel="nofollow">Sign in</a>`); expect(html, path).not.toContain('href="/login"'); }
    for (const path of ["/docs/there-is-none", "/docs/README", "/docs/install/nothing", "/docs/../package", "/docs/attribution/x"]) expect(await open(path, stranger), path).toBe(404);
  });
  it("show nothing of a service on an install of one's own", async () => {
    await reset(); const browser = await signedIn(await makeMember());
    for (const path of ["/docs", "/docs/tracking"]) { const html = await open(path, browser); expect(html).not.toMatch(/href="\/(pricing|terms|privacy|dpa|signup|login)"/); expect(words(html)).not.toMatch(/Only for an install of your own|Sign in/); }
  });
  it("say on a service which chapters are not for its customers", async () => {
    off = hostedOn(); const stranger = await signedIn();
    for (const one of chapters()) expect(words(await open(`/docs/${one.path}`, stranger)).includes("Only for an install of your own."), one.path).toBe(one.group === OWN);
    expect(words(await open("/docs", stranger)).match(/Only for an install of your own\./g)).toHaveLength(1);
  });
  it("tell search engines what they are and where they stand, on a service", async () => {
    const known = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1])), stranger = await signedIn();
    off = hostedOn();
    for (const [path, one] of library().all) {
      const [data, ...more] = known(await open(`/docs/${path}`, stranger)), [article, way] = data["@graph"], address = (at: string) => `https://stats.example.com/docs${at && `/${at}`}`; expect(more, path).toEqual([]);
      expect(article, path).toMatchObject({ "@type": "TechArticle", headline: one.title, description: one.description, url: address(path) });
      expect(way.itemListElement.map((entry: any) => entry.item), path).toEqual(["", ...(one.above ? [one.above] : []), path].map(address)); expect(way.itemListElement.map((entry: any) => entry.position), path).toEqual(way.itemListElement.map((_: unknown, i: number) => i + 1));
    }
    // An install of one's own is nobody's business, also when it has an address that everybody can open.
    for (const PUBLIC_URL of [undefined, "https://stats.example.com"]) { off(); off = hostedOn({ HOSTED: undefined, PUBLIC_URL }); await reset(); expect(known(await open("/docs/attribution", await signedIn(await makeMember())))).toEqual([]); }
  }, 60_000);
  it("may be listed once strangers can sign up", async () => {
    await reset(); await makeMember(); const said = (browser: Browser) => browser.run(() => generateMetadata({ params: Promise.resolve({ path: ["attribution"] }) })), stranger = await signedIn(), member = await signedIn(await makeMember("viewer@example.com", "viewer"));
    off = hostedOn(); expect((await said(stranger)).robots).toEqual({ index: true, follow: true }); off(); off = hostedOn({ SUPPORT_EMAIL: undefined }); expect((await said(stranger)).robots).toBeUndefined(); off(); off = () => {}; expect((await said(member)).robots).toBeUndefined();
  });
  it("do not even say what they are called to somebody who has to sign in first", async () => {
    await reset(); await makeMember(); const stranger = await signedIn(), chapter = (path: string) => stranger.run(() => generateMetadata({ params: Promise.resolve({ path: [path] }) })), version = (number: string) => stranger.run(() => versionMetadata({ params: Promise.resolve({ version: number }) }));
    for (const said of [await chapter("attribution"), await chapter("there-is-none"), await version(VERSION), await version("9.9.9")]) expect(said).toBe("/login");
  });
});

describe("the examples", () => {
  it("have the address of this install, and only what is safe to fill in", () => {
    const address = "https://stats.acme.example";
    expect(fill("curl https://analytics.example.com/x -d your-site-id", { address, site: "ab12" })).toBe("curl https://stats.acme.example/x -d ab12");
    // The first one is what `sed` looks for in the file it changes.
    expect(fill("sed 's|https://analytics.example.com|https://analytics.example.com|'", { address })).toBe("sed 's|https://analytics.example.com|https://stats.acme.example|'");
    for (const one of library().all.values()) if (one.group !== OWN) expect(markdown(one, { address }).replace(/s\|https:\/\/analytics\.example\.com/g, ""), one.path).not.toContain("https://analytics.example.com");
    // Whoever sets up a server of their own does not want the address of this one.
    expect(markdown(library().all.get("hosting")!, { address })).toContain("PUBLIC_URL=https://analytics.example.com");
  });
  it("have long addresses that go on after a slash, so that a table fits a phone, and leave everything else whole", async () => {
    off = hostedOn(); const html = await open("/docs/alerts", await signedIn()), codes = [...html.matchAll(/<code>(.*?)<\/code>/g)].map(match => match[1]);
    expect(codes).toContain("/api/<wbr/>v1/<wbr/>changes/<wbr/>save_alert"); expect(codes).toContain("/pricing"); expect(codes).toContain("/blog/*"); expect(codes.filter(code => code.includes("<wbr/>")).every(code => code.startsWith("/api/"))).toBe(true);
  });
  it("have no empty row above a table that names no columns", () => {
    const draw = (head: string) => renderToStaticMarkup(createElement(Blocks, { blocks: parse(`${head}\n| --- | --- |\n| Pages | Host |`).blocks, about: "", around: { from: "filters", filling: {}, way: (to: string) => to } }));
    expect(draw("| | |")).not.toContain("<thead>"); expect(draw("| | |")).toMatch(/<table><tbody><tr><th[^>]* scope="row">Pages<\/th>/); expect(draw("| | Asks |")).toMatch(/<thead><tr><td[^>]*><\/td><th[^>]*>Asks<\/th><\/tr><\/thead>/);
  });
  it("have columns of short words that take no more room than they need, and long hosts that go on after a dot", async () => {
    off = hostedOn(); const browser = await signedIn(), tables = (html: string) => [...html.matchAll(/<table>(.*?)<\/table>/gs)].map(([, table]) => [...table.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) => [...row.matchAll(/<t[hd]\b([^>]*)>(.*?)<\/t[hd]>/gs)].map(([, tag, said]) => ({ short: /class="[^"]*short/.test(tag), said: said.replace(/<[^>]+>/g, "") }))));
    const [roles] = tables(await open("/docs/people", browser)); expect(roles[0]).toEqual([{ short: false, said: "" }, { short: true, said: "Viewer" }, { short: false, said: "Editor" }, { short: true, said: "Admin" }]); let looked = 0;
    // A whole column is of one kind, or its rows would not stand below each other.
    for (const path of library().all.keys()) for (const table of tables(await open(`/docs/${path}`, browser))) table[0].forEach((_, i) => { const column = table.map(row => row[i]); looked++; expect(new Set(column.map(cell => cell.short)).size, path).toBe(1); if (column[0].short) expect(Math.max(...column.map(cell => cell.said.length)), path).toBeLessThanOrEqual(10); });
    expect(looked).toBeGreaterThan(100);
    const html = await open("/docs/own-domain", browser); expect(html).toContain("<code>stats.<wbr/>example.<wbr/>com.<wbr/>example.<wbr/>com</code>"); expect(html).toContain("<code>names.example.net.</code>");
  });
  it("tear neither an option, a date or the name of a header nor a cell of two or three words", async () => {
    off = hostedOn(); const browser = await signedIn(), html = await open("/docs/service", browser), whole = (piece: string) => `<span class="[^"]*whole[^"]*">${piece}</span>`;
    for (const code of [`docker compose logs ${whole("--tail")} 50 caddy`, whole("--dry"), whole("cloud-init\\.yml"), `pg_dump ${whole("--exclude-table-data=")}<wbr/>frondsight\\.daily_salts`]) expect(html).toMatch(new RegExp(`<code>${code}</code>`));
    expect(await open("/docs/database", browser)).toMatch(new RegExp(`<code>${whole("\\{ &quot;pro&quot;:")} ${whole("49 \\}")}</code>`));
    // A browser goes on in the next line after a hyphen and a question mark. Where a piece is short enough for a line of its own, it must not.
    let pieces = 0;
    for (const path of library().all.keys()) for (const [, code] of (await open(`/docs/${path}`, browser)).replace(/<pre\b.*?<\/pre>/gs, "").matchAll(/<code[^>]*>(.*?)<\/code>/gs)) {
      pieces += code.match(/<span class="[^"]*whole/g)?.length ?? 0; const left = code.replace(/<span class="[^"]*whole[^"]*">.*?<\/span>/gs, " ").replace(/<wbr\/?>/g, " ").replace(/&(?:amp|lt|gt|quot|#x27);/g, "_");
      for (const word of left.split(/\s+/)) if (word.length <= 26) expect(word, `${path}: ${code}`).not.toMatch(/[-?]./);
    }
    expect(pieces).toBeGreaterThan(200);
    const kinds = { brief: 0, long: 0 };
    for (const path of library().all.keys()) for (const [, tag, said] of (await open(`/docs/${path}`, browser)).matchAll(/<(?:td|th)\b(?![^>]*scope="col")([^>]*)>(.*?)<\/t[hd]>/gs)) {
      const words = said.replace(/<[^>]+>/g, "").replace(/&(?:amp|lt|gt|quot|#x27);/g, "_"); if (/short/.test(tag) || !words) continue;
      const brief = /class="[^"]*brief/.test(tag); expect(brief, `${path}: ${words}`).toBe(words.length <= 20); kinds[brief ? "brief" : "long"]++;
    }
    expect(Math.min(kinds.brief, kinds.long)).toBeGreaterThan(50);
  });
  it("are for the site somebody chose, and for none that is not theirs", async () => {
    off = hostedOn(); await reset(); const member = await makeMember(), other = await makeMember("ann@example.com"), browser = await signedIn(member), stranger = await signedIn();
    await makeSite("one1", { workspace_id: member.workspace, name: "One <b>" }); await makeSite("theirs1", { workspace_id: other.workspace, name: "Theirs" });
    const tag = (html: string) => /data-site=&quot;([\w-]+)&quot;|data-site=<span class="[^"]*">&quot;([\w-]+)/.exec(html)?.slice(1).find(Boolean);
    let html = await open("/docs/tracking", browser); expect(tag(html)).toBe("one1"); expect(html).toContain("One &lt;b&gt;"); expect(html).toContain('href="/one1/settings?tab=install"');
    // Nobody with a single site has to hear which one a link leads to.
    expect(html).toContain("The lines on this page are for"); html = await open("/docs/attribution", browser); expect(html).toContain('href="/one1/sources?view=rules"'); expect(html).not.toMatch(/ines on this page|inks into the app/);
    await makeSite("two2", { workspace_id: member.workspace, name: "Two" });
    html = await open("/docs/tracking", browser); expect(tag(html)).toBe("your-site-id"); expect(html).not.toContain("settings?tab="); expect(html).toContain('<option value="two2">Two</option>');
    html = await open("/docs/tracking?site=two2", browser); expect(tag(html)).toBe("two2"); expect(html).toContain('href="/two2/settings?tab=install"'); expect(html).toContain('href="/docs/server?site=two2"'); expect(html).not.toMatch(/href="\/docs\/server"/);
    html = await open("/docs/attribution", browser); expect(html).toContain("Links into the app lead to"); expect(html).not.toContain("ines on this page"); for (const none of ["/docs/settings", "/docs/events", "/docs/api/get_leads", "/docs"]) expect(await open(none, browser), none).not.toMatch(/ines on this page|inks into the app/);
    for (const asked of ["theirs1", "no-such-1", "<script>"]) { html = await open(`/docs/tracking?site=${encodeURIComponent(asked)}`, browser); expect(tag(html), asked).toBe("your-site-id"); expect(html).not.toContain("Theirs"); expect(html).not.toContain(asked); }
    // The sign-in leads back to the address that somebody opened. Nothing else says that there is such a site.
    const back = `/login?next=${encodeURIComponent("/docs/tracking?site=one1")}`; html = await open("/docs/tracking?site=one1", stranger); expect(tag(html)).toBe("your-site-id"); expect(html).toContain(back); expect(html.replaceAll(back, "")).not.toMatch(/one1|One </);
  });
  it("stand also while nobody can say which sites somebody has", async () => {
    off = hostedOn(); await reset(); const member = await makeMember(), browser = await signedIn(member); await makeSite("one1", { workspace_id: member.workspace });
    const ask = pool().query.bind(pool()) as any, asked = vi.spyOn(pool(), "query").mockImplementation(((text: string, ...rest: unknown[]) => (text.includes("frondsight.sites s") ? Promise.reject(new Error("the database is gone")) : ask(text, ...rest))) as any);
    try { const html = await open("/docs/tracking", browser); expect(html).toContain("your-site-id"); expect(html).not.toContain("one1"); expect(html).toContain("Open FrondSight"); expect(asked.mock.calls.some(([text]) => String(text).includes("frondsight.sites s"))).toBe(true); } finally { asked.mockRestore(); }
  });
  it("lead to a tab of the app only for whoever has it", async () => {
    off = hostedOn(); await reset(); const admin = await makeMember(), viewer = await makeMember("viewer@example.com", "viewer", admin.workspace); await makeSite("one1", { workspace_id: admin.workspace });
    const tabs = async (who: typeof admin, site = "") => [...new Set([...(await open(`/docs/settings${site}`, await signedIn(who))).matchAll(/href="\/(?:one1\/settings|workspace\/[\w-]+)\?tab=(\w+)"/g)].map(([, tab]) => tab))].sort();
    expect(await tabs(viewer)).toEqual(["people", "plan"]); expect(await tabs(admin)).toEqual(["data", "people", "plan"]);
    // Whoever has sites in two workspaces has to say first which one they mean.
    const { workspace } = await makeMember("ann@example.com"); await makeMember(admin.email, "admin", workspace); await makeSite("two2", { workspace_id: workspace });
    expect(await tabs(admin)).toEqual([]); expect(await tabs(admin, "?site=two2")).toEqual(["data", "people", "plan"]);
  });
  it("lead to other files of the repository at GitHub, and to what the install hands out itself here", () => {
    expect(leads("server.md#answers", "tracking")).toBe("/docs/server#answers"); expect(leads("../tracking.md#events", "install/next")).toBe("/docs/tracking#events"); expect(leads("../sdk/frondsight.mjs", "server")).toBe("/sdk/frondsight.mjs");
    expect(leads("../.env.example", "hosting")).toBe("https://github.com/PalmtreeBranch/frondsight/blob/main/.env.example"); expect(leads("../CHANGELOG.md", "hosting")).toBe("/news"); expect(leads("#here", "hosting")).toBe("#here"); expect(leads("https://example.com/a.md", "hosting")).toBe("https://example.com/a.md");
  });
  it("have headings without links in them, because every heading is one", () => {
    const linked = (words: Words): boolean => words.some(word => typeof word === "object" && ("to" in word || ("strong" in word && linked(word.strong)) || ("em" in word && linked(word.em))));
    for (const one of library().all.values()) for (const block of one.blocks) if (block.kind === "heading") expect(linked(block.words), `${one.path}: ${plain(block.words)}`).toBe(false);
  });
});

it("tells an assistant about ways to sell what the prompts of the app tell it", () => expect(library().all.get("selling")!.text).toContain(`\`\`\`text\n${sellingPrompt()}\n\`\`\``));

describe("what is new", () => {
  it("is every version that is out, with its day", () => {
    const all = releases();
    expect(all[0].version).toBe(VERSION); expect(all.length).toBeGreaterThan(1);
    for (const [i, one] of all.entries()) {
      expect(one.when, `${one.version} has no day in CHANGELOG.md`).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}$/); expect(new Date(one.day).toISOString().slice(0, 10)).toBe(one.day); expect(one.parts.flatMap(part => part.blocks).length).toBeGreaterThan(0);
      if (i) { expect(newer(all[i - 1].version, one.version)).toBe(true); expect(all[i - 1].day >= one.day).toBe(true); }
      expect(one.about.length).toBeGreaterThanOrEqual(50); expect(one.about.length).toBeLessThanOrEqual(160);
    }
    expect(newer("0.10.0", "0.9.1")).toBe(true); expect(newer("0.2.0", "0.2.0")).toBe(false); expect(newer("0.2.0", "0.10.0")).toBe(false);
  });
  it("leaves out what is still to come, and begins with holes that were closed", () => {
    const [one, two, ...more] = releasesIn("# Changes\n\nBefore.\n\n## Next\n\n- Secret plans\n\n## 0.3.0, 14 January 2027\n\n- Loose\n\n**Reports**\n\n- A\n- B\n\n**Security**\n\n- C\n\n## 0.2.0\n\n- D");
    expect(more).toEqual([]); expect(one).toMatchObject({ version: "0.3.0", day: "2027-01-14", when: "14 January 2027" }); expect(one.parts.map(part => part.title)).toEqual(["Security", undefined, "Reports"]); expect(two).toMatchObject({ version: "0.2.0", day: "", when: "" });
    expect(JSON.stringify([one, two])).not.toMatch(/Secret|Before/);
  });
  it("is for everybody on a service, and on an install of one's own for whoever is signed in", async () => {
    await reset(); const stranger = await signedIn(), member = await signedIn(await makeMember("viewer@example.com", "viewer")), latest = `/news/${VERSION}`;
    for (const path of ["/news", latest]) { expect(await open(path, stranger)).toBe(`/login?next=${encodeURIComponent(path)}`); expect(await open(path, member)).toContain("Back to FrondSight"); }
    expect(words(await open("/news", member))).toContain(`This is version ${VERSION}.`); expect((await feed()).status).toBe(404); expect(await open("/news", member)).not.toContain("feed.xml");
    off = hostedOn(); expect(await open("/news", stranger)).toContain('href="/news/feed.xml"'); expect(await open(latest, stranger)).toContain("<time");
    for (const path of ["/news/9.9.9", "/news/Next", "/news/0.2"]) expect(await open(path, stranger), path).toBe(404);
  });
  it("can be followed with a feed reader, whatever signs stand in it", async () => {
    off = hostedOn(); const answer = await feed(), xml = await answer.text();
    expect(answer.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    // Read the way a feed reader does it: as XML that has to be whole, with HTML inside a text.
    const text = (sign: string) => sign.replace(/<[^>]*>/g, "").replace(/&(lt|gt|quot|amp);/g, (_, name: string) => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[name]!);
    expect(xml.replace(/&(?:amp|lt|gt|quot);/g, "")).not.toContain("&"); const open = [...xml.matchAll(/<(\/?)([a-z]+)\b[^>]*?(\/?)>/g)].reduce<string[]>((all, [, end, name, alone]) => (end ? (expect(all.at(-1)).toBe(name), all.slice(0, -1)) : alone ? all : [...all, name]), []); expect(open).toEqual([]);
    const entries = [...xml.matchAll(/<entry>[\s\S]*?<\/entry>/g)].map(([entry]) => entry); expect(entries).toHaveLength(Math.min(20, releases().length));
    for (const entry of entries) { expect(entry).toMatch(/<updated>\d{4}-\d\d-\d\dT00:00:00Z<\/updated>/); const html = text(/<content type="html">([\s\S]*?)<\/content>/.exec(entry)![1]); expect(html).toMatch(/^<(h2|ul|p)>/); for (const [, href] of html.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^https:\/\//); }
    expect(xml).toContain('<link rel="self" type="application/atom+xml" href="https://stats.example.com/news/feed.xml"/>');
  });
});
