import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { threeVisitors } from "./three.ts";
import Accounts from "../app/[site]/accounts/page.tsx";
import Events from "../app/[site]/events/page.tsx";
import Overview from "../app/[site]/page.tsx";
import Revenue from "../app/[site]/revenue/page.tsx";
import Sources from "../app/[site]/sources/page.tsx";
import { POST } from "../app/api/app/[site]/view/route.ts";
import { keepPref, prefsOf } from "../lib/auth/prefs.ts";
import { named, withTime } from "../lib/href.ts";
import { keepView, merged, viewOf, type View } from "../lib/remember.ts";

let ann: Awaited<ReturnType<typeof makeMember>>, me: Browser;
beforeEach(async () => { await reset(); await threeVisitors(); ann = await makeMember("ann@example.com"); me = await signedIn(ann); });
afterAll(stop);
const left = async (site = "s1", id = ann.id) => viewOf(await prefsOf(id), site), raw = async (id = ann.id) => (await prefsOf(id)) as Record<string, any>;
const send = (body: unknown, site = "s1", who = me) => who.ask(POST, `/api/app/${site}/view`, { site }, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("how somebody left a site", () => {
  it("is kept for each person and site, field by field", async () => {
    await makeSite("s2"); const bob = await makeMember("bob@example.com", "viewer");
    expect(await keepView(ann.id, "s1", { range: "7d", per: "hour", tabs: { where: "referrer" } })).toBe(true); expect(await keepView(ann.id, "s1", { versus: "year", tabs: { pages: "exit" }, sorts: { where: "result up" } })).toBe(true);
    expect(await left()).toEqual({ range: "7d", per: "hour", versus: "year", tabs: { where: "referrer", pages: "exit" }, sorts: { where: "result up" } }); expect(await left("s2")).toEqual({}); expect(await left("s1", bob.id)).toEqual({});
    // Null goes back to how it was at first, and nothing of it is kept.
    await keepView(ann.id, "s1", { per: null, versus: null, tabs: { where: null } }); expect(await left()).toEqual({ range: "7d", tabs: { pages: "exit" }, sorts: { where: "result up" } });
    await keepView(ann.id, "s1", { range: null, tabs: { pages: null }, sorts: { where: null } }); expect(await raw()).toEqual({});
  });
  it("loses nothing when two tabs choose at the same moment", async () => {
    await keepPref(ann.id, "order", ["s1"]);
    await Promise.all([...["where", "pages", "devices", "sources"].map(name => keepView(ann.id, "s1", { tabs: { [name]: "x" } })), keepView(ann.id, "s1", { range: "12m" }), keepPref(ann.id, "last", "s1")]);
    expect(await left()).toEqual({ range: "12m", tabs: { where: "x", pages: "x", devices: "x", sources: "x" } }); expect(await raw()).toMatchObject({ order: ["s1"], last: "s1" });
  });
  it("takes nothing but what has the right form", async () => {
    const nonsense = { range: "custom", per: "constructor", versus: "before", renewals: true, stars: ["7d", "7d", "nope", 5, "30m", "30d", "90d", "12m", "all"], figure: "", aim: 7, goal: "x".repeat(81), compare: "yes", tabs: { "": "a", where: "b", "with space": "c", pages: 3, __proto__: "d", devices: "e\u0000" }, sorts: [], at: 9e9, more: { of: "it" } };
    await keepView(ann.id, "s1", nonsense); expect(await left()).toEqual({ stars: ["7d", "30m", "30d", "90d", "12m"], tabs: { where: "b" } });
    for (const prefs of [{ "view:s1": 5 }, { "view:s1": [] }, { "view:s1": null }, { "view:s1": { tabs: "x", stars: "y", sorts: { a: {} } } }]) expect(viewOf(prefs, "s1")).toEqual({});
    for (const range of ["custom", "30m", "constructor", "", null, 30]) expect(viewOf({ "view:s1": { range } }, "s1"), String(range)).toEqual({}); expect(viewOf({ "view:s1": { per: "minute" } }, "s1")).toEqual({});
    for (const change of [null, "x", 5, []]) expect(merged({ range: "7d" }, change)).toEqual({ range: "7d" });
  });
  it("stays small: what was chosen last finds room, and the 25 sites that changed last stay", async () => {
    const long = (from: number) => Object.fromEntries(Array.from({ length: 6 }, (_, i) => [String.fromCharCode(97 + from + i), "x".repeat(60)]));
    expect(await keepView(ann.id, "s1", { range: "7d", tabs: long(0) })).toBe(true); expect(await keepView(ann.id, "s1", { tabs: { new: "y".repeat(80) }, goal: "z".repeat(80) })).toBe(true);
    const now = await left(); expect(now).toMatchObject({ range: "7d", goal: "z".repeat(80), tabs: { new: "y".repeat(80) } }); expect(Buffer.byteLength(JSON.stringify(now))).toBeLessThanOrEqual(600);
    expect(await keepView(ann.id, "s1", { tabs: { ...long(0), ...long(10) } })).toBe(false); expect(await left()).toEqual(now);
    // The room is counted in bytes, and a letter of another language takes several.
    const wide = "\u5831".repeat(80); expect(await keepView(ann.id, "s1", { goal: wide, aim: wide, figure: wide })).toBe(false); expect(await left()).toEqual(now);
    await Promise.all(Array.from({ length: 27 }, (_, i) => makeSite(`t${i}`))); for (let i = 0; i < 27; i++) await keepPref(ann.id, `view:t${i}`, { range: "7d", at: 1_000 + i });
    await keepView(ann.id, "s1", { range: "week" }); const kept = Object.keys(await raw()).filter(name => name.startsWith("view:"));
    expect(kept).toHaveLength(25); expect(kept).toContain("view:s1"); expect(kept).toContain("view:t26"); expect(kept).not.toContain("view:t0"); expect(kept).not.toContain("view:t2"); expect(kept).toContain("view:t3");
    // With a site goes what somebody looked at there.
    await sql("delete from frondsight.sites where id = 't26'"); await keepView(ann.id, "s1", { range: "7d" }); expect(Object.keys(await raw())).not.toContain("view:t26");
    // Beside a lot of other things it is left out, and those stay.
    await sql("update frondsight.members set prefs = jsonb_build_object('order', repeat('x', 19900)) where id = $1", [ann.id]); expect(await keepView(ann.id, "s1", { goal: "z".repeat(80), range: "7d" })).toBe(false); expect(Object.keys(await raw())).toEqual(["order"]);
    expect(await keepView("00000000-0000-4000-8000-000000000000", "s1", { range: "7d" })).toBe(false);
  });
  it("is sent by the browser, and only to a site that one may see", async () => {
    expect((await send({ range: "7d" })).status).toBe(200); expect(await left()).toEqual({ range: "7d" });
    for (const body of ["", "{", "5", "null", '"x"']) expect((await send(body)).status, body).toBe(400); expect((await send({ goal: "x".repeat(5_000) })).status).toBe(400);
    // Half a letter is no text that Postgres takes.
    expect((await send({ goal: "\ud83d", tabs: { where: "x\udc00" }, sorts: { where: "\0" } })).status).toBe(200); expect(await left()).toEqual({ range: "7d" });
    const other = await signedIn(await makeMember("eve@example.com", "admin", null)); for (const site of ["s1", "nowhere"]) expect((await send({ range: "12m" }, site, other)).status).toBe(404);
    const vic = await makeMember("vic@example.com", "viewer"); expect((await send({ range: "12m" }, "s1", await signedIn(vic))).status).toBe(200); expect(await left("s1", vic.id)).toEqual({ range: "12m" }); expect(await left()).toEqual({ range: "7d" });
  });
});

describe("an address", () => {
  const view: View = { range: "12m", per: "week", versus: "year", renewals: "without" };
  const filled = (query: Record<string, string | string[]>) => { const own = { ...query }, added = withTime(own, view); return { own, added }; };
  it("that names a period says all there is to say about time", () => {
    for (const query of [{ range: "30d" }, { range: "all", per: "month" }, { from: "2026-01-01", to: "2026-01-31" }, { range: "custom", from: "2026-01-01", to: "2026-01-31" }]) expect(filled(query as any)).toEqual({ own: query, added: {} });
  });
  it("that says nothing about it, or nonsense, gets what somebody chose the last time", () => {
    const all = { range: "12m", per: "week", versus: "year", renewals: "without" };
    expect(filled({ country: "SE" })).toEqual({ own: { country: "SE", ...all }, added: all }); expect(filled({ versus: "none" })).toEqual({ own: { ...all, versus: "none" }, added: { range: "12m", per: "week", renewals: "without" } });
    for (const query of [{ range: "nope" }, { range: ["7d", "30d"] }, { from: "2026-01-01" }, { from: "yesterday", to: "today" }, { range: "custom" }]) expect(filled(query as any), JSON.stringify(query)).toEqual({ own: all, added: all });
    const plain = {}; expect(withTime(plain, {})).toEqual({ range: "30d" }); expect(plain).toEqual({ range: "30d" });
  });
  it("is completed the way its page was, and stays as it is when it said so itself", () => {
    const added = { range: "12m", per: "week", by: "referrer" };
    expect(`${named("?country=SE&country=NO", added)}`).toBe("country=SE&country=NO&range=12m&per=week&by=referrer"); expect(`${named("by=page&range=7d", added)}`).toBe("by=page&range=7d"); expect(`${named("from=2026-01-01&to=2026-01-31", added)}`).toBe("from=2026-01-01&to=2026-01-31&by=referrer");
    // Once is enough, or a page would write its address again and again.
    const once = `${named("", added)}`; expect(`${named(once, added)}`).toBe(once);
  });
});

describe("a page", () => {
  const html = (page: any, query: Record<string, string> = {}): Promise<string> => me.show(page, { site: "s1" }, query);
  it("comes in the period and with the open tab that somebody left, and names both in its links", async () => {
    await sql("update frondsight.sessions set referrer_host = 'news.example.com' where visitor_id like 'p2%'"); const before = await html(Overview); expect(before).toContain("Last 30 days"); expect(before).not.toContain("news.example.com");
    await keepView(ann.id, "s1", { range: "12m", tabs: { where: "service", devices: "os" } });
    const now = await html(Overview); expect(now).toContain("Last 12 months"); expect(await html(Overview, { range: "7d" })).toContain("Last 7 days");
    // The list of the open tab comes with the page, so nothing has to be asked for once more.
    expect(now).not.toContain("Reading the list"); expect(now).toContain("news.example.com");
  });
  it("splits and sorts a table as somebody left it, and an address wins over that", async () => {
    await keepView(ann.id, "s1", { tabs: { sources: "country", revenue: "device" }, sorts: { sources: "signups", events: "last", accounts: "events" } });
    const sources = await html(Sources); expect(sources).toMatch(/aria-sort="descending"[^>]*><a[^>]*sort=best[^>]*>New companies/); expect(sources).toContain("Sweden"); expect(sources).toMatch(/href="\/s1\/sources\?[^"]*by=channel[^"]*country=SE|href="\/s1\/sources\?[^"]*country=SE[^"]*by=/);
    const given = await html(Sources, { by: "channel", sort: "best" }); expect(given).not.toContain("aria-sort"); expect(given).toContain("Email");
    expect(await html(Events)).toMatch(/aria-sort="descending"[^>]*><a[^>]*>Last seen/); expect(await html(Events, { sort: "count" })).toMatch(/aria-sort="descending"[^>]*><a[^>]*>Times/);
    expect(await html(Accounts)).toContain("Most events"); expect(await html(Revenue)).toContain("Mobile");
    // What is no longer there falls back to the usual.
    await keepView(ann.id, "s1", { tabs: { sources: "prop:gone" }, sorts: { sources: "gone" } }); expect(await html(Sources)).toContain("Email");
  });
  it("counts the event that somebody chose, until they take it away", async () => {
    await keepView(ann.id, "s1", { goal: "report_made" }); expect(await html(Sources)).toContain("Report made"); expect(await html(Overview)).toContain("Report made");
    expect(await html(Sources, { goal: "none" })).not.toMatch(/<th[^>]*>(<a[^>]*>)?Report made/);
  });
});
