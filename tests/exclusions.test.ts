import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { saveExclusions } from "../app/actions/exclusions.ts";
import { Providers } from "../components/app/providers.tsx";
import { Exclusions } from "../components/settings/exclusions.tsx";
import { fits, leftOutWritten, readLeftOut, whyLeftOut, writeLeftOut } from "../lib/ingest/left-out.ts";
import { takeHit } from "../lib/ingest/record.ts";
import { forgetSite } from "../lib/core/sites.ts";
import { exclusionChanges } from "../lib/reports/exclusions.ts";
import { paymentRemovals } from "../lib/reports/payment-changes.ts";
import { written } from "../lib/usage/meter.ts";

const EMPTY = { paths: "", addresses: "", countries: "", hosts: "" };
afterEach(() => { for (const name of ["PLACE_HEADERS"]) delete process.env[name]; });
afterAll(stop);
beforeEach(async () => { await reset(); delete (globalThis as Record<string, unknown>).__frondsightSkipped; });

describe("the lists", () => {
  it("are read as people write them, and written back with names", () => {
    const lists = readLeftOut({ paths: "/pricing\n /admin/*, https://example.com/thanks?x=1", addresses: "203.0.113.7\n203.0.113.0/24\n2001:DB8::/32", countries: "Sweden\nus\nUnited States\nCôte d’Ivoire", hosts: "https://staging.example.com/x\n*.Vercel.app\nwww.example.org" });
    expect(lists).toEqual({ paths: ["/pricing", "/admin/*", "/thanks"], addresses: ["203.0.113.7", "203.0.113.0/24", "2001:db8::/32"], countries: ["SE", "US", "CI"], hosts: ["staging.example.com", "*.vercel.app", "example.org"] });
    expect(readLeftOut({ ...EMPTY, countries: "UK\nusa\nTurkey\nCzech Republic\nAntarctica" })).toEqual({ countries: ["GB", "US", "TR", "CZ", "AQ"] });
    expect(readLeftOut(writeLeftOut(lists))).toEqual(lists); expect(readLeftOut(EMPTY)).toEqual({}); expect(writeLeftOut({})).toEqual(EMPTY);
  });
  it.each([["paths", "pricing", "is not a page"], ["paths", "/a*b*c*d*e*f*g", "more than 5 stars"], ["paths", `/${"x".repeat(200)}`, "200 characters at most"], ["addresses", "203.0.113", "is not an address"], ["addresses", "203.0.113.0/33", "is not an address"], ["addresses", "0.0.0.0/0", "is not an address"], ["addresses", "1.2.3.4/8/9", "is not an address"],
    ["countries", "Atlantis", "is not a country"], ["hosts", "not a host", "is not a host"], ["hosts", "exa*mple.com", "is not a host"], ["paths", Array.from({ length: 201 }, (_, i) => `/${i}`).join("\n"), "200 entries are the most"]])("say what is wrong: %s %s", (kind, text, said) => { expect(() => readLeftOut({ ...EMPTY, [kind]: text })).toThrow(said); });
  it.each([["https://example.com/thanks/", "/thanks"], ["/pricing/", "/pricing"], ["/pricing?x=1#faq", "/pricing"], ["/%C3%B6l", "/öl"], ["https://example.com/app/#/orders", "/app/orders"], ["/#/orders", "/orders"], ["/orders/:id", "/orders/:id"], ["/admin/*/", "/admin/*"], ["/a%2Cb%20c", "/a,b c"]])("are compared as the reports show a page: %s", async (typed, shown) => {
    const lists = readLeftOut({ ...EMPTY, paths: typed }); expect(lists.paths).toEqual([shown]); expect(readLeftOut(writeLeftOut(lists))).toEqual(lists);
    // What was saved before stands there as it was typed.
    expect(whyLeftOut({ paths: [typed] }, { path: shown, hostname: "example.com", address: "", country: () => null })).toBe("page");
  });
  it.each([["paths", "/orders/123456", "Write /orders/:id to leave out all of them"], ["paths", "/*", "leave everybody out"], ["addresses", "0.0.0.0/1", "leave everybody out"], ["addresses", "10.0.0.0/7", "begins at /8"]])("say what would not do what somebody wants: %s %s", (kind, text, says) => expect(() => readLeftOut({ ...EMPTY, [kind]: text })).toThrow(says));
  it("fit what they name and nothing beside it", () => {
    const yes = [["/pricing", "/pricing"], ["/admin/*", "/admin"], ["/admin/*", "/admin/users/7"], ["/*/edit", "/post/7/edit"], ["/a*b*c", "/a-b-c"], ["/*", "/"], ["/a*a", "/aa"]], no = [["/pricing", "/pricing/team"], ["/admin/*", "/administrators"], ["/a*a", "/a"], ["/a*bc*bcd", "/abcd"], ["/pricing", "/Pricing"]];
    for (const [pattern, path] of yes) expect(fits(pattern, path), `${pattern} ${path}`).toBe(true); for (const [pattern, path] of no) expect(fits(pattern, path), `${pattern} ${path}`).toBe(false);
    const lists = readLeftOut({ paths: "", addresses: "203.0.113.0/24\n2001:db8::/32", countries: "SE", hosts: "*.vercel.app" }), visit = { path: "/", hostname: "example.com", address: "1.2.3.4", country: () => "US" as string | null };
    expect(whyLeftOut(lists, visit)).toBeNull(); expect(whyLeftOut({}, visit)).toBeNull(); expect(whyLeftOut(lists, { ...visit, country: () => null })).toBeNull();
    for (const address of ["203.0.113.9", "::ffff:203.0.113.9", "2001:db8:1::7"]) expect(whyLeftOut(lists, { ...visit, address }), address).toBe("address"); for (const address of ["203.0.114.9", "", "unknown", "2001:db9::1"]) expect(whyLeftOut(lists, { ...visit, address }), address).toBeNull();
    expect(whyLeftOut(lists, { ...visit, hostname: "shop.vercel.app" })).toBe("host"); expect(whyLeftOut(lists, { ...visit, hostname: "vercel.app" })).toBeNull(); expect(whyLeftOut(lists, { ...visit, country: () => "SE" })).toBe("country");
  });
  it("take next to no time, however long they are", () => {
    const lists = readLeftOut({ paths: Array.from({ length: 100 }, (_, i) => `/a${i}*b*c*d*e`).join("\n"), addresses: Array.from({ length: 100 }, (_, i) => `203.0.${i}.0/24`).join("\n"), countries: "", hosts: "" }), visit = { path: `/a${"b".repeat(500)}`, hostname: "example.com", address: "9.9.9.9", country: () => null };
    whyLeftOut(lists, visit); const begin = performance.now(); for (let i = 0; i < 1_000; i++) whyLeftOut(lists, visit); expect(performance.now() - begin).toBeLessThan(500);
  });
});

const hit = (over: object = {}) => JSON.stringify({ s: "s1", n: "$pageview", u: "https://example.com/pricing", ...over });
const skipped = async () => { await leftOutWritten(); return Object.fromEntries((await sql<{ why: string; hits: number }>("select why, hits::int as hits from frondsight.skipped order by why")).map(row => [row.why, row.hits])); };

describe("what the script sends", () => {
  it("is not stored when a list names it, is answered as always, and is counted by why", async () => {
    await makeSite("s1", { left_out: readLeftOut({ paths: "/admin/*", addresses: "203.0.113.7", countries: "Sweden", hosts: "staging.example.com" }) });
    for (const [over, ip] of [[{ u: "https://example.com/admin/users" }], [{ u: "https://example.com/admin", n: "clicked" }], [{}, "203.0.113.7"], [{ tz: "Europe/Stockholm" }], [{ u: "https://staging.example.com/" }], [{ u: "https://example.com/admin", n: "$ping" }]] as [object, string?][]) expect(await takeHit(hit(over), from(ip))).toBe("ok");
    expect(await sql("select 1 from frondsight.events")).toEqual([]); expect(await sql("select 1 from frondsight.sessions")).toEqual([]); expect(await skipped()).toEqual({ page: 2, address: 1, country: 1, host: 1 });
    expect(await takeHit(hit(), from())).toBe("ok"); expect(await takeHit(hit({ tz: "Europe/Berlin", u: "https://example.com/administrators" }), from("5.6.7.8"))).toBe("ok"); expect(await sql("select path from frondsight.events order by path")).toEqual([{ path: "/administrators" }, { path: "/pricing" }]);
    await takeHit(hit({ u: "https://example.com/admin/x" }), from()); expect((await skipped()).page).toBe(3);
  });
  it("does not use up the plan of a service", async () => {
    const off = hostedOn();
    try {
      const workspace = await workspaceIn("active" as never); await makeSite("s1", { workspace_id: workspace, left_out: { paths: ["/admin"] } });
      await takeHit(hit({ u: "https://example.com/admin" }), from()); await takeHit(hit(), from()); await written(true); expect(await sql("select sum(events)::int as events from frondsight.usage where workspace_id = $1", [workspace])).toEqual([{ events: 1 }]);
    } finally { off(); }
  });
});

describe("the tab in the settings", () => {
  let ann: Browser, vic: Browser;
  beforeEach(async () => { await makeSite("s1"); ann = await signedIn(await makeMember("ann@example.com")); vic = await signedIn(await makeMember("vic@example.com", "viewer")); });
  const page = async (who: Browser) => String(await who.show(Settings, { site: "s1" }, { tab: "exclusions" })).replaceAll("<!-- -->", "");

  it("speaks of a plan only on a service", async () => {
    expect(await page(ann)).not.toMatch(/\bplans?\b/i); for (const { description } of [...exclusionChanges, ...paymentRemovals]) expect(description).not.toMatch(/a plan\b/);
    const shown = (hosted: boolean) => renderToStaticMarkup(createElement(Providers as any, { service: { hosted, support: null } }, createElement(Exclusions, { siteId: "s1", lists: EMPTY, mine: null, lately: EMPTY })));
    expect(shown(true)).toContain("does not count towards your plan either"); expect(shown(false)).not.toContain("plan");
  });
  it("is for admins, keeps what they write, and holds at once", async () => {
    expect(await page(ann)).toContain("What is not counted"); expect(await page(vic)).not.toContain("What is not counted");
    expect(await vic.run(() => saveExclusions("s1", { ...EMPTY, paths: "/x" }))).toMatchObject({ ok: false }); expect(await ann.run(() => saveExclusions("s1", { ...EMPTY, addresses: "home" }))).toMatchObject({ ok: false, error: expect.stringContaining("is not an address") });
    await takeHit(hit(), from()); expect(await sql("select 1 from frondsight.events")).toHaveLength(1);
    expect(await ann.run(() => saveExclusions("s1", { paths: "/pricing", addresses: "203.0.113.7", countries: "se", hosts: "" }))).toEqual({ ok: true }); await takeHit(hit(), from()); expect(await sql("select 1 from frondsight.events")).toHaveLength(1); expect(await skipped()).toEqual({ page: 1 });
    const shown = await page(ann); for (const word of ["/pricing", "203.0.113.7", "Sweden", "Left out 1 time in the last seven days."]) expect(shown, word).toContain(word); expect(await page(vic)).not.toContain("203.0.113.7");
    expect(await ann.run(() => saveExclusions("s1", EMPTY))).toEqual({ ok: true }); forgetSite("s1"); await takeHit(hit(), from()); expect(await sql("select 1 from frondsight.events")).toHaveLength(2);
    for (const bad of [null, {}, { paths: 7 }]) expect(await ann.run(() => saveExclusions("s1", bad as never))).toHaveProperty("ok");
  });
});
