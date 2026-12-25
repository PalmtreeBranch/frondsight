import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { keepClicks, makeConversions } from "../app/actions/ads.ts";
import { GET } from "../app/api/v1/export/conversions/route.ts";
import Sources from "../app/[site]/sources/page.tsx";
import { CONVERSIONS_NONE, CONVERSIONS_OFF } from "../lib/ads/conversions.ts";
import { makeKey, type Wanted } from "../lib/auth/making.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { running } from "../lib/workspace/download.ts";

const DAY = 86_400_000, before = (days: number) => new Date(Date.now() - days * DAY), G = (n: number | string) => `Cj0KCQiA_made-up-${n}`, day = (days: number) => before(days).toISOString().slice(0, 10);
let ws: string, ann: Browser, person: string, key: string;
const make = async (wanted: Partial<Wanted> = {}) => (await makeKey({ person, role: "admin", sites: null } as Parameters<typeof makeKey>[0], ws, { name: "Conversions", rights: ["read", "visits", "money", "export"], sites: ["s1"], ...wanted })).key;
const take = async (query: string, by = key) => { const answer = await GET(new Request(`https://stats.example.com/api/v1/export/conversions?${query}`, { headers: { authorization: `Bearer ${by}` } })), text = await answer.text(); return { status: answer.status, headers: answer.headers, text, body: answer.status === 200 ? null : JSON.parse(text) }; };
const visit = (days: number, ids: object | null, more: Record<string, unknown> = {}) => insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `p${randomUUID()}`, account_id: "acme", started_at: before(days), last_at: before(days), click_ids: ids, ...more });
const page = async (who = ann) => String(await who.show(Sources, { site: "s1" }, { view: "spend" })).replaceAll("<!-- -->", "");
const kept = async () => Number((await sql("select count(*) as n from frondsight.sessions where click_ids is not null"))[0].n);
const asked = { platform: "google", from: day(20), to: day(0), signup: "Signup", purchase: "Purchase", consent: false };

beforeEach(async () => {
  await reset(); for (const one of Object.values(limits)) (one as any).buckets?.clear();
  const first = await makeMember("ann@example.com"); ws = first.workspace!; person = first.id; ann = await signedIn(first);
  await makeSite("s1", { keep_click_ids: true, currency: "EUR", workspace_id: ws }); key = await make();
  await insert("accounts", { site_id: "s1", id: "acme", created_at: before(5) }); await visit(6, { gclid: G(1) });
  await insert("events", { site_id: "s1", ts: before(3), name: "payment", source: "stripe", account_id: "acme", revenue: 49, currency: "EUR" });
});
afterAll(stop);

describe("the switch for click ids", () => {
  it("says what it needs until an id arrives, and then offers the file", async () => {
    const full = await page(); expect(full).toContain("1 click id is kept, each for 90 days."); expect(full).toContain("Make the file"); expect(full).not.toContain("Copy the sentence");
    await sql("update frondsight.sessions set click_ids = null"); const waits = await page(); expect(waits).toContain("None has arrived so far."); expect(waits).toContain("data-click-ids=&quot;true&quot;"); expect(waits).not.toContain("Make the file");
  });
  it("deletes what is there the moment it goes off, on this site alone, and says how many", async () => {
    await makeSite("s2", { keep_click_ids: true, workspace_id: ws }); await visit(2, { gclid: G(9) }, { site_id: "s2" });
    expect(await ann.run(() => keepClicks("s1", false))).toEqual({ ok: true, gone: 1 }); expect(await kept()).toBe(1);
    expect(await ann.run(() => makeConversions("s1", asked))).toEqual({ ok: false, error: CONVERSIONS_OFF }); expect(await page()).toContain("Your banner has to ask for ads as well");
    expect(await ann.run(() => keepClicks("s1", true))).toEqual({ ok: true, gone: 0 }); expect((await sql("select keep_click_ids as on from frondsight.sites where id = 's1'"))[0].on).toBe(true);
  });
  it("tells an editor whom to ask, and shows a viewer nothing of it", async () => {
    const eve = await signedIn(await makeMember("eve@example.com", "editor", ws)), vic = await signedIn(await makeMember("vic@example.com", "viewer", ws));
    const editor = await page(eve); expect(editor).toContain("Keep the click ids of ads"); expect(editor).not.toMatch(/Make the file|Switch off/); expect(await page(vic)).not.toContain("click ids");
  });
});

describe("the file", () => {
  it("is the same on the page and for a program", async () => {
    const made = await ann.run(() => makeConversions("s1", asked)); if (!made.ok) throw new Error(made.error);
    expect(made.file).toMatchObject({ signups: 1, purchases: 1, notes: [] }); const answer = await take(`platform=google&from=${asked.from}&to=${asked.to}`);
    expect(answer.text).toBe(made.file.text); expect(answer.text).toContain(`${G(1)},Purchase,`); expect(answer.text).toContain(",49,EUR"); expect(answer.headers.get("x-conversions")).toBe("2"); expect(answer.headers.get("content-disposition")).toContain(made.file.name);
  });
  it("takes thirty days, both kinds and no word about consent unless told otherwise", async () => {
    expect((await take("platform=google")).text.split("\r\n")).toHaveLength(5); expect((await take("platform=google&signup=")).text).not.toContain("Signup");
    expect((await take("platform=google&consent=true")).text).toContain("Granted,Granted"); const none = await take("platform=microsoft"); expect(none.status).toBe(200); expect(none.headers.get("x-notes")).toBe(CONVERSIONS_NONE);
  });
  it("says what was asked wrongly, and by which name", async () => {
    for (const [query, field] of [["", "platform"], ["platform=meta", "platform"], ["platform=google&from=yesterday", "from"], [`platform=google&from=${day(200)}`, "from"], [`platform=google&from=${day(2)}&to=${day(5)}`, "to"], ["platform=google&consent=yes", "consent"], ["platform=google&purchase=%3D1%2B1", "purchase"], ["platform=google&platfrom=x", "platfrom"], ["platform=google&platform=google", "platform"]]) { const { status, body } = await take(query); expect(status, query).toBe(400); expect(body.field, query).toBe(field); }
    await sql("update frondsight.sites set keep_click_ids = false"); const { forgetSite } = await import("../lib/core/sites.ts"); forgetSite("s1"); expect(await take("platform=google")).toMatchObject({ status: 403, body: { code: "switched_off" } });
  });
  it("is for a key that may take raw rows, on its own site, one download at a time", async () => {
    expect((await take("platform=google", await make({ rights: ["read", "visits", "money"] }))).body).toMatchObject({ code: "no_right" });
    const other = await makeMember("eve@example.com"); await makeSite("theirs", { workspace_id: other.workspace, keep_click_ids: true }); expect((await take("platform=google&site=theirs")).body).toMatchObject({ code: "unknown_site" });
    running.add(ws); try { expect((await take("platform=google")).status).toBe(503); expect(await ann.run(() => makeConversions("s1", asked))).toMatchObject({ ok: false }); } finally { running.delete(ws); }
    expect((await take("platform=google")).status).toBe(200);
  });
});
