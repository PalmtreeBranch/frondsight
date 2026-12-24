/** Help in the app: every page knows its chapter, a mail names a page and never what stands on it, and what is new is marked until somebody has opened it. */
import { signedIn } from "./signed-in.ts";
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import SiteLayout from "../app/[site]/layout.tsx";
import { sawNews } from "../app/actions/help.ts";
import { GET } from "../app/(public)/docs/about.json/route.ts";
import { Frame } from "../components/app/frame.tsx";
import { Providers, useNews } from "../components/app/providers.tsx";
import { releases, type Release } from "../lib/docs/news.ts";
import { opening } from "../lib/docs/read.ts";
import { newsFor } from "../lib/docs/seen.ts";
import { issueAt, linesOf, mailTo, pageAt, PAGES, type Asking } from "../lib/help.ts";
import { REPOSITORY } from "../lib/repository.ts";
import { VERSION } from "../lib/version.ts";

/** What the frame around a page tells Help. */
const told = vi.hoisted(() => [] as unknown[]);
vi.mock("@/components/app/help", () => ({ Help: ({ asking }: { asking: unknown }) => { told.push(asking); return null; } }));

const APP = new URL("../app/", import.meta.url), pages = readdirSync(APP, { recursive: true }).map(String).filter(name => /(^|\/)page\.tsx$/.test(name)), code = (page: string) => readFileSync(new URL(page, APP), "utf8");
/** A page has the menu when it belongs to a site, or when it stands in the frame of whoever is signed in. */
const withMenu = pages.filter(page => page.startsWith("[site]/") || /<Frame\b/.test(code(page))), folderOf = (page: string) => `/${page.replace(/\/?page\.tsx$/, "")}`;
let off = () => {};
beforeEach(reset); afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); }); afterAll(stop);

describe("the line for each page", () => {
  it("is there for every page with a menu, and for no page that is gone", () => {
    const lines = Object.keys(PAGES).filter(key => !key.includes("?"));
    expect(withMenu.length).toBeGreaterThan(25); expect(lines.sort()).toEqual(withMenu.map(folderOf).sort());
  });
  it("is there for every tab of the settings, and for every other view of a page", () => {
    for (const [page, list, name] of [["settings", "TABS", "tab"], ["sources", "VIEWS", "view"], ["leads", "VIEWS", "view"], ["revenue", "VIEWS", "view"]] as const) {
      const [, inside] = new RegExp(`const ${list} = \\[(.*?)\\]`, "s").exec(code(`[site]/${page}/page.tsx`))!, [first, ...others] = [...inside.matchAll(/value: "([a-z]+)"/g)].map(([, value]) => value);
      // Without a word in the address it is the first one.
      expect(first, page).toBeTruthy(); expect(others.length, page).toBeGreaterThan(0);
      expect(Object.keys(PAGES).filter(key => key.startsWith(`/[site]/${page}?`)).sort(), page).toEqual(others.map(value => `/[site]/${page}?${name}=${value}`).sort());
    }
  });
  it("leads to a chapter that says something about it", () => {
    for (const [key, { name, at }] of Object.entries(PAGES)) {
      const said = opening(at); expect(said, `${key} leads to ${at}`).toBeDefined(); expect(said!.text.length, `${at}: ${said!.text}`).toBeGreaterThanOrEqual(50); expect(said!.text.length, at).toBeLessThanOrEqual(160); expect(said!.text, at).not.toMatch(/:$/);
      expect(name, key).toMatch(/^[A-Z][A-Za-z ,]+$/);
    }
  });
  it("knows nothing about places that are not there", () => { for (const at of ["", "nothing", "visits#nothing", "#one-visit", "../README", "constructor", "visits#constructor"]) expect(opening(at), at).toBeUndefined(); });
});

describe("where somebody is", () => {
  const kind = (address: string) => { const [path, search] = address.split("?"); return pageAt(path, search ?? "")?.kind; };
  it("is told by the kind of the page", () => {
    expect(kind("/shop")).toBe("/"); expect(kind("/shop/")).toBe("/"); expect(kind("/shop/accounts")).toBe("/accounts"); expect(kind("/shop/accounts/acme-42")).toBe("/accounts/…"); expect(kind("/shop/events/order_paid")).toBe("/events/…");
    expect(kind("/shop/funnels/new")).toBe("/funnels/new"); expect(kind("/shop/funnels/7f")).toBe("/funnels/…"); expect(kind("/shop/funnels/7f/edit")).toBe("/funnels/…/edit");
    expect(kind("/workspace/new")).toBe("/workspace/new"); expect(kind("/workspace/7f?tab=people")).toBe("/workspace/…?tab=people"); expect(kind("/workspace/7f?tab=plan&paid=1")).toBe("/workspace/…"); expect(kind("/sites")).toBe("/sites"); expect(kind("/account")).toBe("/account"); expect(kind("/new?workspace=7f")).toBe("/new");
    expect(kind("/shop/settings?tab=payments")).toBe("/settings?tab=payments"); expect(kind("/shop/sources?view=spend&country=SE")).toBe("/sources?view=spend"); expect(pageAt("/shop/settings", "tab=payments")).toMatchObject({ name: "Settings, Payments", at: "payments" });
    expect(kind("/shop/nothing/of/this")).toBeUndefined(); expect(kind("/")).toBeUndefined();
  });
  it("holds nothing of what stands in the address", () => {
    for (const [address, right] of [["/shop/accounts/anna@example.com?q=anna&event=order&account=acme", "/accounts/…"], ["/shop/settings?tab=anna", "/settings"], ["/shop/settings?tab=constructor", "/settings"], ["/shop/sources?view=__proto__&channel=Paid", "/sources"], ["/shop/visits/d3b0?page=/patients/anna", "/visits/…"], ["/shop/visits?tab=install", "/visits"]]) expect(kind(address), address).toBe(right);
    // A name with odd letters is still one page, and comes out as one.
    expect(kind("/shop/events/50%25%20off%2Fnow")).toBe("/events/…");
  });
});

describe("a mail for help", () => {
  const asking = { page: pageAt("/ab12/accounts/anna@example.com", "event=order")!, version: "0.3.0", site: { id: "ab12", name: "example.com & Söner" }, workspaces: [{ id: "7f3a", name: "Acme" }] };
  it("names the workspace, the site, the page and the version, and nothing else", () => {
    expect(linesOf(asking)).toEqual(["Workspace: Acme (7f3a)", "Site: example.com & Söner (ab12)", "Page: One account (/accounts/…)", "Version: 0.3.0"]);
    const mail = new URL(mailTo("help@example.com", asking)); expect(mail.protocol).toBe("mailto:"); expect(mail.pathname).toBe("help@example.com"); expect([...mail.searchParams.keys()]).toEqual(["subject", "body"]);
    expect(mail.searchParams.get("subject")).toBe("Help with example.com & Söner: One account"); expect(mail.searchParams.get("body")!.trim().split("\r\n")).toEqual(linesOf(asking)); expect(mail.searchParams.get("body")).toMatch(/^\r\n\r\n/);
    expect(mail.href).not.toMatch(/anna|order/); expect(mail.href, "mail programs show a plus as a plus").not.toContain("+");
    expect(decodeURIComponent(mailTo("help@example.com", { version: "0.3.0" }))).toBe("mailto:help@example.com?subject=Help&body=\r\n\r\n\r\nVersion: 0.3.0\r\n");
  });
  it("is an issue on an install of one's own, which names no site because everybody can read it", () => {
    const issue = new URL(issueAt(REPOSITORY, asking)); expect(issue.href.startsWith(`${REPOSITORY}/issues/new?`)).toBe(true);
    expect(issue.searchParams.get("title")).toBe("One account: "); expect(issue.searchParams.get("body")!.trim()).toBe("Page: One account (/accounts/…)\nVersion: 0.3.0"); expect(decodeURIComponent(issue.href)).not.toMatch(/Acme|7f3a|ab12|example\.com|anna/);
  });
});

describe("the frame around a page", () => {
  it("tells Help which site is open, and whose it is", async () => {
    off = hostedOn(); const id = await workspaceIn("active", { name: "Acme" }), member = await makeMember("jo@example.com", "viewer", id), jo = await signedIn(member); await makeSite("shop", { workspace_id: id, name: "shop.example.com" }); await makeSite("blog", { workspace_id: id, name: "blog.example.com" });
    const last = async (page: (props: any) => unknown, params = {}) => { told.length = 0; await jo.show(page, params); expect(told).toHaveLength(1); return told[0] as Asking; };
    for (const [site, name] of [["shop", "shop.example.com"], ["blog", "blog.example.com"]]) expect(linesOf(await last(SiteLayout, { site })).slice(0, 2)).toEqual([`Workspace: Acme (${id})`, `Site: ${name} (${site})`]);
    // The other pages belong to no site.
    expect(linesOf(await last(() => createElement(Providers, { service: { hosted: true, support: null }, children: createElement(Frame as any, { member, workspace: id }) })))).toEqual([`Workspace: Acme (${id})`, `Version: ${VERSION}`]);
  });
});

describe("what the panel asks for", () => {
  const ask = async (at: string, member?: string) => { const answer = await (await signedIn(member ? await makeMember(member) : undefined)).ask(GET as any, `/docs/about.json?at=${encodeURIComponent(at)}`); return { status: answer.status, cache: answer.headers.get("cache-control"), ...(await answer.json()) }; };
  it("is the chapter and the newest version", async () => {
    off = hostedOn(); const [newest] = releases(), told = await ask("visits#one-visit");
    expect(told).toMatchObject({ status: 200, about: { page: "Single visits", part: "One visit", to: "/docs/visits#one-visit" }, news: { version: newest.version } }); expect(told.cache).toContain("private"); expect(told.news.names).toContain("Stripe"); expect(told.news.names).not.toContain("Also new");
    expect(await ask("live")).toMatchObject({ about: { page: "Live" } }); expect((await ask("live")).about).not.toHaveProperty("part"); for (const at of ["", "nothing", "<script>"]) expect(await ask(at), at).toMatchObject({ status: 200, about: null });
  });
  it("is for whoever is signed in on an install of one's own", async () => { expect(await ask("visits")).toMatchObject({ status: 401, error: "Sign in again." }); expect(await ask("visits", "jo@example.com")).toMatchObject({ status: 200, about: { page: "Single visits" } }); });
});

describe("the mark for what is new", () => {
  const release = (version: string, day: string): Release => ({ version, day, when: day, parts: [], names: [], about: "" });
  /** The versions that this copy of the app knows, as it keeps them. */
  const out = (...all: Release[]) => { (globalThis as any).__frondsightNews = all; };
  const someone = async (created_at: string) => { const { id } = await makeMember(`${created_at}@example.com`); await sql("update frondsight.members set created_at = $2 where id = $1", [id, created_at]); return { id, browser: await signedIn({ id, email: "", session_epoch: 1 } as any) }; };
  const first = release("0.9.0", "2026-12-01"), second = release("0.10.0", "2027-01-14");
  afterEach(() => { delete (globalThis as any).__frondsightNews; });

  it("is there for whoever was here before, and not for whoever is new", async () => {
    out(second, first); const old = await someone("2026-12-24"), fresh = await someone("2027-01-14"), later = await someone("2027-02-01");
    expect(await newsFor(old.id)).toBe(true); expect(await newsFor(fresh.id)).toBe(false); expect(await newsFor(later.id)).toBe(false); expect(await newsFor("00000000-0000-4000-8000-000000000000")).toBe(false);
    // The next version is news to all of them.
    out(release("0.11.0", "2027-03-01"), second, first); for (const { id } of [old, fresh, later]) expect(await newsFor(id)).toBe(true);
  });
  it("goes for good once somebody has opened it, and only for them", async () => {
    out(second, first); const ann = await someone("2026-12-24"), bo = await someone("2026-12-25"); await sql(`update frondsight.members set prefs = '{"sites": ["b", "a"]}' where id = $1`, [ann.id]);
    expect(await ann.browser.run(() => sawNews())).toEqual({ ok: true }); expect(await newsFor(ann.id)).toBe(false); expect(await newsFor(bo.id)).toBe(true);
    expect((await sql("select prefs from frondsight.members where id = $1", [ann.id]))[0].prefs).toEqual({ sites: ["b", "a"], news: "0.10.0" });
    out(release("0.10.1", "2027-01-20"), second, first); expect(await newsFor(ann.id)).toBe(true);
  });
  it("does not come back when an older version of the app runs beside the new one", async () => {
    out(second, first); const { id, browser } = await someone("2026-11-01"); await browser.run(() => sawNews());
    out(first); expect(await newsFor(id)).toBe(false); await browser.run(() => sawNews()); expect((await sql("select prefs from frondsight.members where id = $1", [id]))[0].prefs).toEqual({ news: "0.10.0" });
    out(second, first); expect(await newsFor(id)).toBe(false);
  });
  it("needs somebody who is signed in, and a list of versions that is empty marks nothing", async () => {
    out(); const { id, browser } = await someone("2026-11-01"); expect(await (await signedIn()).run(() => sawNews())).toMatch(/^\/login/); expect(await newsFor(id)).toBe(false); expect(await browser.run(() => sawNews())).toEqual({ ok: true });
  });
  it("is told to the menu by the root of the app, and to nobody who only reads a shared page", () => {
    const Menu = () => createElement("b", null, useNews().fresh ? "marked" : "plain"), service = { hosted: false, support: null };
    expect(renderToStaticMarkup(createElement(Providers, { service, news: true, children: createElement(Menu) }))).toContain("<b>marked</b>"); expect(renderToStaticMarkup(createElement(Providers, { service, children: createElement(Menu) }))).toContain("<b>plain</b>"); expect(renderToStaticMarkup(createElement(Menu))).toBe("<b>plain</b>");
  });
});
