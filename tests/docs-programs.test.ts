/** What an assistant gets: every page as Markdown whose links work, and one file that says where to begin. */
import { signedIn, type Browser } from "./signed-in.ts";
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hostedOn, makeMember, makeSite, reset, stop } from "./helpers.ts";
import { generateMetadata } from "../app/(public)/docs/[...path]/page.tsx";
import { GET as text } from "../app/(public)/docs/text/[...path]/route.ts";
import { GET as first } from "../app/llms.txt/route.ts";
import { parse, type Block, type Words } from "../lib/docs/markdown.ts";
import { chapters, library, OWN } from "../lib/docs/read.ts";
import config from "../next.config.ts";

const ADDRESS = "https://stats.example.com", there = (path: string) => existsSync(new URL(`..${path}`, import.meta.url));
let off = () => {};
beforeAll(reset); afterEach(() => { off(); off = () => {}; }); afterAll(stop);

/** The way through next.config.ts: which file answers for an address. */
async function open(address: string, browser: Browser): Promise<Response | string | number> {
  const { rewrites } = config as { rewrites: () => Promise<object> }, rules: { source: string; destination: string }[] = Object.values(await rewrites()).flat(), { source } = rules.find(({ destination }) => destination.startsWith("/docs/text/"))!; expect(source).toBe("/docs/:page(.+)\\.md");
  const page = /^\/docs\/(.+)\.md$/.exec(address.split("?")[0])![1]; browser.headers.set("x-path", address);
  return browser.ask(text as any, address, { path: page.split("/") } as any);
}
const read = async (address: string, browser: Browser) => { const answer = await open(address, browser); expect(answer, address).toBeInstanceOf(Response); return { status: (answer as Response).status, headers: (answer as Response).headers, text: await (answer as Response).text() }; };
const links = (blocks: Block[]): string[] => {
  const inside = (words: Words): string[] => words.flatMap(word => (typeof word === "string" ? [] : "to" in word ? [word.to] : "strong" in word ? inside(word.strong) : "em" in word ? inside(word.em) : []));
  return blocks.flatMap(block => (block.kind === "list" ? block.items.flatMap(links) : block.kind === "table" ? [...block.head, ...block.rows.flat()].flatMap(inside) : "words" in block ? inside(block.words) : []));
};
const headings = (blocks: Block[]) => blocks.flatMap(block => (block.kind === "heading" ? [block.id] : []));

describe("a page as Markdown", () => {
  it("is there for every page, and all that it leads to is there too", async () => {
    off = hostedOn(); const stranger = await signedIn(), pages = ["README", ...library().all.keys()], blocks = new Map<string, Block[]>(), wrong: string[] = [];
    for (const path of pages) {
      const { status, headers, text } = await read(`/docs/${path}.md`, stranger); expect(status, path).toBe(200); expect(headers.get("content-type")).toBe("text/markdown; charset=utf-8"); expect(headers.get("link")).toBe(`<${ADDRESS}/docs${path === "README" ? "" : `/${path}`}>; rel="canonical"`);
      const read_ = parse(text); expect(read_.strange, path).toEqual([]); blocks.set(`/docs/${path}.md`, read_.blocks);
    }
    for (const [from, all] of blocks) for (const link of links(all)) {
      const { origin, pathname, hash } = new URL(link, ADDRESS + from);
      const fine = origin !== ADDRESS ? /^https:\/\/|^mailto:|^http:\/\/localhost/.test(link) : pathname.startsWith("/docs/") ? blocks.has(pathname) && (!hash || headings(blocks.get(pathname)!).includes(hash.slice(1))) : pathname === "/news" || (pathname.startsWith("/sdk/") && there(pathname));
      if (!fine) wrong.push(`${from}: ${link}`);
    }
    expect(wrong).toEqual([]);
  });
  it("is found from the page itself", async () => {
    off = hostedOn(); const { alternates } = await generateMetadata({ params: Promise.resolve({ path: ["install", "next"] }) }); expect(alternates).toMatchObject({ canonical: "/docs/install/next", types: { "text/markdown": "/docs/install/next.md" } });
    expect(await (config as { redirects: () => Promise<unknown[]> }).redirects()).toContainEqual({ source: "/docs.md", destination: "/docs/README.md", permanent: false });
  });
  it("says where the others are when there is none", async () => {
    off = hostedOn(); const stranger = await signedIn();
    for (const path of ["/docs/nothing.md", "/docs/api/get_nothing.md", "/docs/attribution.md.md", "/docs/../package.md", "/docs/constructor.md"]) { const { status, text } = await read(path, stranger); expect(status, path).toBe(404); expect(text).toContain(`${ADDRESS}/docs/README.md`); }
  });
  it("has the address of the install and the site of whoever reads, and never one that is not theirs", async () => {
    off = hostedOn(); await reset(); const member = await makeMember(), other = await makeMember("ann@example.com"), browser = await signedIn(member), stranger = await signedIn(); await makeSite("one1", { workspace_id: member.workspace }); await makeSite("two2", { workspace_id: member.workspace }); await makeSite("theirs1", { workspace_id: other.workspace });
    const said = async (address: string, who: Browser) => /src="([^"]+)\/f\.js" data-site="([^"]+)"/.exec((await read(address, who)).text)!.slice(1);
    expect(await said("/docs/tracking.md", stranger)).toEqual([ADDRESS, "your-site-id"]); expect(await said("/docs/tracking.md?site=two2", browser)).toEqual([ADDRESS, "two2"]); expect(await said("/docs/tracking.md?site=theirs1", browser)).toEqual([ADDRESS, "your-site-id"]); expect(await said("/docs/tracking.md?site=two2", stranger)).toEqual([ADDRESS, "your-site-id"]);
    // What stands in it depends on who asks, so nobody in between may keep it.
    expect((await read("/docs/tracking.md?site=two2", browser)).headers.get("cache-control")).toMatch(/^private/);
  });
  it("is for whoever is signed in on an install of one's own", async () => {
    await reset(); const stranger = await signedIn(), viewer = await signedIn(await makeMember("viewer@example.com", "viewer"));
    for (const path of ["/docs/attribution.md", "/docs/README.md", "/docs/nothing.md"]) expect(await open(path, stranger), path).toBe(`/login?next=${encodeURIComponent(path)}`);
    expect((await read("/docs/attribution.md", viewer)).text).toMatch(/^# /);
  });
});

describe("/llms.txt", () => {
  it("is there on a service only", async () => { expect((await first()).status).toBe(404); off = hostedOn(); const answer = await first(); expect(answer.status).toBe(200); expect(answer.headers.get("content-type")).toMatch(/^text\/plain/); });
  it("leads to every chapter, with what is for a server of one's own at the end", async () => {
    off = hostedOn(); const stranger = await signedIn(), said = await (await first()).text(), [main, rest] = said.split("## Optional"), named = (part: string) => [...part.matchAll(/^- \[[^\]]+\]\(([^)]+)\): \S.*[.]$/gm)].map(match => match[1]);
    expect(said).toMatch(/^# FrondSight\n\n> .+\n\n/); expect(said).not.toMatch(/undefined|analytics\.example\.com|[—!](?!\w)/); expect(said.length).toBeLessThan(12_000);
    expect(named(main)).toEqual(expect.arrayContaining(chapters().filter(one => one.group !== OWN).map(({ path }) => `${ADDRESS}/docs/${path}.md`))); expect(named(rest).slice(0, 2)).toEqual(chapters().filter(one => one.group === OWN).map(({ path }) => `${ADDRESS}/docs/${path}.md`));
    // The terms and what is new are pages for people, so it does not call them Markdown.
    expect(said).toContain("Every address below that ends in `.md` is Markdown."); expect(named(rest).some(address => !address.endsWith(".md"))).toBe(true);
    // Nothing that it names may lead nowhere, whether it stands in a list or in a sentence.
    for (const [address] of said.matchAll(/https:\/\/stats\.example\.com[^\s)"`]*(?<![.,])/g)) { const path = address.slice(ADDRESS.length); if (path.endsWith(".md")) expect((await read(path, stranger)).status, path).toBe(200); else expect(["/pricing", "/signup", "/new", "/f.js", "/api/v1/openapi.json", "/api/mcp", "/news", "/terms", "/privacy", "/dpa"]).toContain(path); }
  });
  it("names what a plan costs, and no price and no way in where there is none", async () => {
    const read = async (over: Record<string, string | undefined>) => { off(); off = hostedOn(over); return (await first()).text(); };
    expect(await read({})).toMatch(/Plans start at €\d+ a month\. You can try everything for \d+ days\..*\/pricing/); const said = await read({ BILLING_STRIPE_KEY: undefined }); expect(said).toContain("nothing to pay. The source code"); expect(said).not.toMatch(/€|\/pricing/);
    // While something is missing nobody can sign up, so nobody is sent there.
    expect(said).not.toContain("/signup"); expect(said).toContain("1. A person makes the site at");
  });
});
