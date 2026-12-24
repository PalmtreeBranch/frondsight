import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn } from "./signed-in.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { acceptHost } from "../app/actions/site.ts";
import { POST } from "../app/api/e/route.ts";
import { pool } from "../lib/core/db.ts";
import { siteById, type Site } from "../lib/core/sites.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordIdentify, recordServerEvents, takeHit } from "../lib/ingest/record.ts";
import { firstSkipped, notStored, skip, skippedOf, skippedWritten } from "../lib/ingest/skipped.ts";
import { whyHeader } from "../lib/ingest/why.ts";
import { setupState } from "../lib/setup.ts";

afterAll(stop);
beforeEach(async () => { await reset(); delete (globalThis as Record<string, unknown>).__frondsightSkipped; });
const sums = async (id = "s1") => { await skippedWritten(); return Object.fromEntries((await skippedOf(id)).map(row => [row.why, row.hits])); };
const hit = (over: object = {}) => JSON.stringify({ s: "s1", n: "$pageview", u: "https://example.com/pricing", ...over });
const send = async (over: object = {}, headers = from()) => { const told: string[] = []; return [await takeHit(hit(over), headers, told), told] as const; };

describe("what a page sends and is not stored", () => {
  beforeEach(async () => { await makeSite("s1"); });
  it("is counted by the name of the property, and told to whoever sent it", async () => {
    const [answer, told] = await send({ n: "signed_up", p: { email: "jo@example.com", plan: "pro", story: "a".repeat(256), tags: ["x"] }, uid: "jo@example.com", aid: "org_acme" });
    expect(answer).toBe("ok"); expect(told).toEqual([
      "userId looks like an address or a number of a person, or is too long. Send the id from your own database.", "The property email is left out: it can name a person.", "The property story is left out: it has more than 255 characters.", "The property tags is left out: it is no text, number, true or false."]);
    expect(await sql("select props, user_id, account_id from frondsight.events")).toEqual([{ props: { plan: "pro" }, user_id: null, account_id: "org_acme" }]);
    expect(await sums()).toEqual({ "property:email": 1, "property:story": 1, "property:tags": 1, "property:userId": 1 });
  });
  it("also says what is wrong with an account and a user", async () => {
    const [answer, told] = await send({ n: "$identify", uid: "user_1", aid: "+46 70 123 45 67", p: { name: "Jo", plan: "pro" }, up: { phone: "x", role: "admin" } });
    expect(answer).toBe("ok"); expect(told).toHaveLength(3); expect(await sums()).toEqual({ "property:accountId": 1, "property:name": 1, "property:phone": 1 });
  });
  it("counts a domain that is not on the list, for each view and event, and nothing else of it", async () => {
    await sql("update frondsight.sites set hostnames = '{example.com}'"); const { forgetSite } = await import("../lib/core/sites.ts"); forgetSite("s1");
    for (const n of ["$pageview", "clicked", "$ping", "$identify", "$reset"]) expect(await send({ n, u: "https://staging.example.org/secret?token=1", p: { email: "jo@example.com" } })).toEqual(["host", ["staging.example.org is not among the domains of this site."]]);
    expect(await send({ u: "https://shop.example.com/" })).toEqual(["ok", []]); expect(await sums()).toEqual({ "refused:staging.example.org": 2 });
  });
  it("turns a command away that it does not know, and an event without a name", async () => {
    expect(await send({ n: "$revenue" })).toEqual(["invalid", ["$revenue is no command. The name of an event cannot start with $."]]);
    expect(await send({ n: "" })).toEqual(["invalid", [expect.stringContaining("needs a name")]]); expect(await send({ n: "jo@example.com" })).toEqual(["invalid", [expect.stringContaining("needs a name")]]);
    expect(await send({ u: "about:blank" })).toEqual(["invalid", [expect.stringContaining("no page")]]); expect(await sql("select 1 from frondsight.events")).toEqual([]); expect(await sums()).toEqual({});
  });
  it("tells the same however the site stands, and counts nothing where nothing would be stored", async () => {
    const off = hostedOn();
    try {
      const bad = { n: "signed_up", p: { email: "x" } }, told = ["The property email is left out: it can name a person."];
      const open = await workspaceIn("active"), gone = await workspaceIn("suspended");
      await makeSite("s2", { workspace_id: open, left_out: { paths: ["/pricing"] } }); await makeSite("s3", { workspace_id: gone }); await makeSite("s4", { workspace_id: open });
      for (const s of ["s2", "s3", "s4"]) expect(await send({ ...bad, s }), s).toEqual(["ok", told]);
      expect(await sums("s2")).toEqual({ page: 1 }); expect(await sums("s3")).toEqual({}); expect(await sums("s4")).toEqual({ "property:email": 1 });
    } finally { off(); }
  });
});

describe("the header", () => {
  const read = (told: string[]) => { const { "x-frondsight-why": text } = whyHeader(told) as Record<string, string>; return text; };
  it("holds plain letters only, and can be read back", () => {
    expect(whyHeader([])).toEqual({}); const told = ["The property 100% é\n😀 is left out: it can name a person."]; expect(read(told)).toMatch(/^[\x20-\x7e]+$/); expect(decodeURIComponent(read(told))).toBe(told[0]);
    for (const odd of ["\ud800", "\0", "\r\nset-cookie: a=b"]) { expect(() => new Headers(whyHeader([odd]))).not.toThrow(); expect(read([odd])).toMatch(/^[\x20-\x7e]+$/); }
  });
  it("names five at most, and never gets long", () => {
    expect(read(Array.from({ length: 9 }, (_, i) => `No ${i}.`))).toBe("No 0. No 1. No 2. No 3. No 4. And 4 more.");
    for (const letter of ["a", "é", "😀"]) { const long = read(Array.from({ length: 9 }, () => letter.repeat(2_000))); expect(long.length).toBeLessThan(1_010); expect(() => decodeURIComponent(long.replace(/\.\.\.$/, "").replace(/(%[\dA-F]{2})+$/, ""))).not.toThrow(); }
  });
  it("goes out with the answer, where a page may read it", async () => {
    const jo = await signedIn(await makeMember()), ask = (body: string) => jo.run(() => POST(new Request("http://localhost/api/e", { method: "POST", headers: from(), body }))) as Promise<Response>; await makeSite("s1");
    const good = await ask(hit()), bad = await ask(hit({ n: "signed_up", p: { email: "x" } })), wrong = await ask(hit({ n: "$foo" }));
    expect([good.status, good.headers.get("x-frondsight"), good.headers.get("x-frondsight-why")]).toEqual([202, "ok", null]);
    expect([bad.status, bad.headers.get("x-frondsight"), bad.headers.get("x-frondsight-why")]).toEqual([202, "ok", "The property email is left out: it can name a person."]);
    expect([wrong.status, wrong.headers.get("x-frondsight")]).toEqual([400, "invalid"]); expect(wrong.headers.get("access-control-expose-headers")).toBe("x-frondsight, x-frondsight-why");
    // What it handed on for after the answer has written it.
    expect(await skippedOf("s1")).toEqual([{ why: "property:email", hits: 1 }]);
  });
});

describe("what a server sends and is not stored", () => {
  it("is counted like that of a page, with visits that are not here", async () => {
    await makeSite("s1"); const site = (await siteById("s1"))!;
    await recordServerEvents(site, [{ event: "a", accountId: "org_1", props: { email: "x" } }, { event: "b", accountId: "org_1", props: { email: "x", name: "y" }, visit: "fs_visit_00000000-0000-4000-8000-000000000000" }]);
    await recordIdentify(site, { accountId: "org_1", accountProps: { name: "Acme" }, visit: "fs_visit_00000000-0000-4000-8000-000000000001" }); await recordLeads(site, [{ id: "1", kind: "Call", accountId: "org_1", props: { phone: "1" } }]);
    expect(await sums()).toEqual({ "property:email": 2, "property:name": 2, "property:phone": 1, "property:visit": 2 });
  });
});

describe("the sums", () => {
  it("have room for twenty names a day of each kind, the most frequent first, and always for the ids", async () => {
    await makeSite("s1"); const day = new Date();
    for (let i = 0; i < 15; i++) skip("s1", `property:a${i}`, day); await skippedWritten();
    for (let i = 0; i < 12; i++) for (let n = 0; n <= i; n++) skip("s1", `property:b${i}`, day); skip("s1", "property:a3", day); for (const name of ["userId", "accountId", "visit"]) skip("s1", `property:${name}`, day); for (let i = 0; i < 30; i++) skip("s1", `refused:h${i}.example.org`, day);
    const found = await sums(), names = Object.keys(found).filter(why => why.startsWith("property:"));
    expect(names).toHaveLength(23); expect(found["property:a3"]).toBe(2); expect(names.filter(why => why.includes(":b")).sort()).toEqual(["b10", "b11", "b7", "b8", "b9"].map(name => `property:${name}`)); expect(found["property:visit"]).toBe(1);
    expect(Object.keys(found).filter(why => why.startsWith("refused:"))).toHaveLength(20);
    for (let i = 0; i < 3; i++) skip("s1", `property:c${i}`, new Date(day.getTime() - 86_400_000)); expect(Object.keys(await sums())).toHaveLength(46);
  });
  it("take no more room in memory than that until they are written, however many names strangers make up, and for however many sites", async () => {
    const kept = () => (globalThis as any).__frondsightSkipped.hits.size as number;
    for (let i = 0; i < 500; i++) skip("s1", `refused:h${i}.example.org`); expect(kept()).toBe(20); for (let i = 0; i < 500; i++) skip("s1", `property:p${i}`); expect(kept()).toBe(40);
    for (let i = 0; i < 12_000; i++) skip(`x${i}`, "page"); expect(kept()).toBe(10_000); skip("s1", "refused:h3.example.org"); expect(kept()).toBe(10_000);
  });
  it("write names with line breaks, sites that are gone and odd letters without holding up the rest", async () => {
    await makeSite("s1"); await makeSite("s2");
    skip("s1", "property:a\nb\tc"); skip("gone", "property:x"); skip("s2", "refused:shop.example.org"); skip("s1", "page"); skip("s1", "page");
    expect(await sums()).toEqual({ "property:a b c": 1, page: 2 }); expect(await sums("s2")).toEqual({ "refused:shop.example.org": 1 });
  });
  it("wait for a database that is away, and lose nothing", async () => {
    await makeSite("s1"); const quiet = vi.spyOn(console, "error").mockImplementation(() => {}), away = vi.spyOn(pool(), "query").mockRejectedValue(new Error("away") as never);
    skip("s1", "page"); const wait = firstSkipped()!(); let over = false; void wait.then(() => { over = true; }); await skippedWritten(); await new Promise(resolve => setTimeout(resolve, 5)); expect(over).toBe(false);
    away.mockRestore(); quiet.mockRestore(); skip("s1", "page"); expect(await sums()).toEqual({ page: 2 }); await wait; expect(over).toBe(true);
  });
  it("are waited for by one request and not by all", async () => {
    await makeSite("s1"); expect(firstSkipped()).toBeUndefined(); skip("s1", "page"); const first = firstSkipped(); expect(first).toBeTypeOf("function"); expect(firstSkipped()).toBeUndefined(); await Promise.all([first!(), skippedWritten()]); expect(firstSkipped()).toBeUndefined();
    skip("s1", "page"); expect(firstSkipped()).toBeTypeOf("function");
  });
  it("are written at once where the host puts the process to sleep after each answer", async () => {
    await makeSite("s1"); skip("s1", "page"); await skippedWritten(); skip("s1", "page"); vi.stubEnv("VERCEL", "1"); const began = performance.now();
    try { await firstSkipped()!(); } finally { vi.unstubAllEnvs(); } expect(performance.now() - began).toBeLessThan(2_000); expect(await skippedOf("s1")).toEqual([{ why: "page", hits: 2 }]);
  });
  it("write themselves a second after the first", async () => {
    await makeSite("s1"); skip("s1", "page"); await vi.waitFor(async () => expect(await skippedOf("s1")).toEqual([{ why: "page", hits: 1 }]), { timeout: 3_000, interval: 100 });
  });
});

describe("the page about the script", () => {
  it("names domains and properties with how often, and what to do", async () => {
    await makeSite("s1", { hostnames: ["example.com"] }); const ann = await signedIn(await makeMember("ann@example.com")), vic = await signedIn(await makeMember("vic@example.com", "viewer")), page = async (who = ann) => String(await who.show(Settings, { site: "s1" }, { tab: "install" })).replaceAll("<!-- -->", "");
    const quiet = await page(); for (const words of ["not stored", "not recognised", "not found", "not counted"]) expect(quiet, words).not.toContain(words);
    await send(); for (let i = 0; i < 3; i++) await send({ u: "https://staging.example.org/" }); await send({ u: "https://shop.example.net/" }); await send({ n: "signed_up", p: { email: "x", name: "y" }, uid: "jo@example.com" }); await send({ n: "signed_up", p: { email: "x" } });
    await recordServerEvents((await siteById("s1")) as Site, [{ event: "a", accountId: "org_1", visit: "fs_visit_00000000-0000-4000-8000-000000000000" }]); await skippedWritten();
    const shown = await page();
    for (const words of ["staging.example.org, 3 times", "shop.example.net, 1 time", "Let in staging.example.org", "email 2 times, name 1 time.", "a userId 1 time that looks like", "1 time in the last seven days your server named a visit"]) expect(shown, words).toContain(words);
    expect(await page(vic)).toContain("staging.example.org, 3 times"); expect(await page(vic)).not.toContain("Let in staging.example.org"); expect((await setupState((await siteById("s1"))!)).refused).toEqual([{ name: "staging.example.org", hits: 3 }, { name: "shop.example.net", hits: 1 }]);
    // Once a domain is let in it is not named any more, although the sums stay.
    expect(await ann.run(() => acceptHost("s1", "staging.example.org"))).toEqual({ ok: true }); const after = await page(); expect(after).toContain("Visits on shop.example.net are not counted"); expect(after).toContain("Turned away in the last seven days: 1 time."); expect(after).not.toContain("staging.example.org"); expect((await notStored("s1")).refused).toHaveLength(1);
    expect((await sums())["refused:staging.example.org"]).toBe(3);
  });
  it("lets in no more domains than a site can have, and says so", async () => {
    const full = Array.from({ length: 20 }, (_, i) => `shop${i}.example.com`); await makeSite("s1", { hostnames: full.slice(1) }); await makeSite("s2"); const ann = await signedIn(await makeMember("ann@example.com")), list = async (id = "s1") => (await sql("select hostnames from frondsight.sites where id = $1", [id]))[0].hostnames;
    // Twice, as from two tabs: the second finds it done.
    for (let i = 0; i < 2; i++) expect(await ann.run(() => acceptHost("s1", "shop0.example.com"))).toEqual({ ok: true });
    expect(await ann.run(() => acceptHost("s1", "shop.example.net"))).toEqual({ ok: false, error: "A site can have 20 domains at most. Take one off the list first, under Settings, Site." }); expect(await list()).toEqual([...full.slice(1), full[0]]);
    // A site without a list lets every domain in, and must not begin one.
    expect(await ann.run(() => acceptHost("s2", "shop.example.net"))).toEqual({ ok: true }); expect(await list("s2")).toEqual([]);
  });
});
