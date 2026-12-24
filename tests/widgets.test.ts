import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { endSharing, makeWidget, shareSite } from "../app/actions/shares.ts";
import { GET } from "../app/widget/[id]/route.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { openShare } from "../lib/share/links.ts";
import { besideOf, codeOf, readWish, roomOf, type Choice, type Wish } from "../lib/share/looks.ts";
import { choicesOf, forgetWidget, widgetPage } from "../lib/share/widget.ts";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

const WISH = { look: "live", figures: [], color: "blue", theme: "auto", size: 16, round: true } as Wish, at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
let ann: Browser, vic: Browser, off = () => {};
beforeEach(async () => {
  await reset(); for (const name of ["__frondsightKept", "__frondsightWidgets"]) delete (globalThis as Record<string, unknown>)[name];
  await makeSite("s1", { name: "Tom & <b>Jerry</b>", currency: "EUR", signup_event: "signup" }); ann = await signedIn(await makeMember("ann@example.com")); vic = await signedIn(await makeMember("vic@example.com", "viewer"));
});
afterEach(() => { off(); off = () => {}; });
afterAll(stop);

async function visit(i: number, minutes: number) {
  const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  await insert("sessions", { id, site_id: "s1", visitor_id: `v${i}`, started_at: at(minutes), last_at: at(minutes), pageviews: 1, entry_path: "/", exit_path: "/", channel: "Direct" });
  await insert("events", { site_id: "s1", ts: at(minutes), name: "$pageview", source: "browser", visitor_id: `v${i}`, session_id: id, path: "/" });
}
const make = async (wish: Partial<Wish> = {}, name = "Front page") => { const made = await ann.run(() => makeWidget("s1", { ...WISH, name, ...wish })); if (!made.ok) throw new Error(made.error); return made.id; };
const get = (id: string, headers: Record<string, string> = {}) => GET(new Request(`http://localhost/widget/${id}`, { headers }), { params: Promise.resolve({ id }) });
const text = async (id: string) => { const answer = await get(id); return { status: answer.status, headers: answer.headers, html: await answer.text() }; };

describe("what somebody chooses", () => {
  const choices: Choice[] = [{ key: "visitors", label: "Visitors", money: false }, { key: "revenue", label: "Revenue", money: true }, ...["a", "b", "c"].map(key => ({ key, label: key, money: false }))];
  it("is read, and what is wrong is said", () => {
    expect(readWish({ ...WISH, figures: ["visitors"] }, choices)).toEqual(WISH); expect(readWish({ ...WISH, look: "week", figures: ["revenue", "gone", "visitors"], color: "#1F7A4D", size: "20" }, choices)).toEqual({ look: "week", figures: ["visitors", "revenue"], color: "#1F7A4D", theme: "auto", size: 20, round: true });
    for (const [wrong, said] of [[{ look: "constructor" }, "what the widget shows"], [{ look: "week" }, "at least one figure"], [{ look: "week", figures: ["visitors", "a", "b", "c"] }, "3 figures at most"], [{ look: "chart", figures: ["gone"] }, "at least one figure"], [{ look: "chart", figures: ["a", "b", "c"] }, "2 figures at most"], [{ look: "chart", figures: ["a"], period: "30m" }, "a period"], [{ look: "week", figures: ["a"], period: "constructor" }, "a period"], [{ color: "red;}body{" }, "like #1F7A4D"], [{ size: 999 }, "a size"], [{ theme: "toString" }, "a theme"]] as [Partial<Wish>, string][]) expect(() => readWish({ ...WISH, ...wrong }, choices), said).toThrow(said);
    for (const nothing of [null, undefined, {}]) expect(() => readWish(nothing, choices)).toThrow("what the widget shows");
  });
  it("becomes one line, in which a name can break nothing", () => {
    expect(codeOf("https://f.example.com", "abc", WISH, 'A "quoted" <name> & co')).toBe('<iframe src="https://f.example.com/widget/abc" title="A &quot;quoted&quot; &lt;name> &amp; co: who is here now" width="256" height="47" style="border:0;max-width:100%;color-scheme:normal" loading="lazy"></iframe>');
    expect(roomOf({ ...WISH, look: "week", figures: ["a", "b"] }).height).toBeGreaterThan(roomOf({ ...WISH, look: "week", figures: ["a"] }).height);
  });
});

describe("a widget", () => {
  it("goes with its site, with its plan and with itself, however long its numbers hold", async () => {
    off = hostedOn(); await visit(1, 100); const id = await make({ look: "chart", figures: ["visitors"], period: "12m", named: true } as Partial<Wish>), now = Date.now(), MINUTE = 60_000, page = (minutes: number) => widgetPage(id, now + minutes * MINUTE);
    expect(await page(0)).toContain("Tom &amp; &lt;b&gt;Jerry"); await visit(2, 100); delete (globalThis as any).__frondsightKept;
    // The numbers stay for an hour. That there is still something to show is looked at each minute, and a database that does not answer takes nothing away.
    expect(await page(30)).toContain("<b>1</b>"); expect(await page(61)).toContain("<b>2</b>");
    await closeSite("s1"); expect(await page(61.5)).toContain("<b>2</b>"); expect(await page(62.5)).toBeNull();
    await reopenSite("s1"); expect(await page(63.1)).toContain("Tom &amp;");
    await sql("delete from frondsight.shares where id = $1", [id]); expect(await page(64.5)).toBeNull();
  });
  it("cuts the name of the site when there is no room, and never the period", async () => {
    await visit(1, 100); const html = (await text(await make({ look: "week", figures: ["visitors"], period: "90d", named: true } as Partial<Wish>))).html;
    expect(html).toContain('<p class="named"><b>Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;</b> <span class="soft">last 90 days</span></p>'); expect(html).toContain(".named b{overflow:hidden;text-overflow:ellipsis}.named .soft{flex:none}");
  });
  it("counts who is there, and loads and runs nothing", async () => {
    const id = await make(); expect((await text(id)).html).toContain("Nobody here right now"); forgetWidget(id); delete (globalThis as any).__frondsightKept;
    await visit(1, 1); expect((await text(id)).html).toContain("<b>1</b> person here now"); forgetWidget(id); delete (globalThis as any).__frondsightKept;
    await visit(2, 2); await visit(3, 20); const { status, headers, html } = await text(id);
    expect(status).toBe(200); expect(html).toContain("<b>2</b> people here now"); expect(html).toContain("Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;"); expect(html).not.toMatch(/<script|<link|<img|src=|url\(|@import|https?:/); expect(html.length).toBeLessThan(15_000); expect(html).toContain('http-equiv="refresh" content="60"');
    expect(headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors *"); expect(headers.get("set-cookie")).toBeNull(); expect(headers.get("x-frame-options")).toBeNull(); expect(headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=60"); expect(headers.get("x-robots-tag")).toBe("noindex");
  });
  it("shows each kind with its figures", async () => {
    for (const [i, minutes] of [1, 2, 20, 60 * 30, 60 * 24 * 12].entries()) await visit(i, minutes);
    await insert("accounts", { site_id: "s1", id: "acme", created_at: at(60), first_seen_at: at(60), last_seen_at: at(1) }); await insert("events", { site_id: "s1", ts: at(50), name: "invoice_paid", source: "server", account_id: "acme", revenue: 4321, currency: "EUR" });
    const keys = (await choicesOf((await siteById("s1"))!)).map(({ key }) => key); expect(keys).toEqual(["visitors", "pageviews", "signups", "customers", "revenue"]);
    const minutes = (await text(await make({ look: "minutes" }))).html; expect(minutes).toContain("<b>3</b> visitors in the last 30 minutes"); expect(minutes.match(/<i style/g)).toHaveLength(30); expect(minutes).toMatch(/title="(1|2) min ago: 1"/);
    const week = (await text(await make({ look: "week", figures: ["visitors", "revenue", "signups"], theme: "dark" }))).html.replaceAll("\u00a0", " "); for (const part of ["<dt>Visitors</dt><dd>4</dd>", "<dt>New accounts</dt><dd>1</dd>", "<dt>Revenue</dt><dd>EUR 4,321</dd>"]) expect(week, part).toContain(part); expect(week).not.toContain("prefers-color-scheme"); expect(week).not.toContain("refresh");
    const chart = (await text(await make({ look: "chart", figures: ["visitors"], color: "#1F7A4D", theme: "light", round: false }))).html; expect(chart).toContain("<b>5</b>"); expect(chart).toContain("Visitors, last 30 days"); expect(chart.match(/<i style/g)).toHaveLength(30); expect(chart).toContain("--mark:#1F7A4D"); expect(chart).toContain("border-radius:0}");
    const earned = (await text(await make({ look: "chart", figures: ["revenue"] }))).html.replaceAll("\u00a0", " "); expect(earned).toContain("<b>EUR 4,321</b>"); expect(earned).toContain("height:100%"); expect(await sql("select name, shows from frondsight.shares where 'money' = any(shows)")).toHaveLength(2);
  });

  it("draws two figures below each other, for the period that somebody chose, and with the name of the site", async () => {
    for (const [i, minutes] of [1, 60 * 24 * 3, 60 * 24 * 50, 60 * 24 * 200].entries()) await visit(i, minutes);
    await insert("accounts", { site_id: "s1", id: "acme", created_at: at(60), first_seen_at: at(60), last_seen_at: at(1) }); await insert("events", { site_id: "s1", ts: at(2), name: "invoice_paid", source: "server", account_id: "acme", revenue: 4321, currency: "EUR" });
    const show = async (wish: Partial<Wish>) => (await text(await make({ look: "chart", ...wish }))).html.replaceAll("\u00a0", " "), groups = (html: string) => [...html.matchAll(/<div class="bars([^"]*)" role="img" aria-label="([^"]*)">(.*?)<\/div>/g)].map(([, kind, label, inside]) => [kind, label, inside.match(/<i style/g)!.length]);
    const both = await show({ figures: ["revenue", "visitors"] }); expect(both).toMatch(/<b>EUR 4,321<\/b> <span class="soft">Revenue, last 30 days<\/span>.*<b>2<\/b> <span class="soft">Visitors<\/span>/); expect(groups(both)).toEqual([["", "Revenue by day", 30], [" two", "Visitors by day", 30]]); expect(both).toContain("--mark:#257de0;--two:#f47230"); expect(both).toContain(" so far"); expect(both).not.toMatch(/<script|<link|<img|src=|url\(|https?:/);
    const long = await show({ figures: ["visitors", "revenue"], period: "12m", named: true, color: "green" }); expect(long).toContain('<b>Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;</b> <span class="soft">last 12 months</span>'); expect(long).toContain("<b>4</b>"); expect(long).toContain("--mark:#008a17;--two:#257de0"); expect(groups(long)).toEqual([["", "Visitors by month", 12], [" two", "Revenue by month", 12]]);
    const weeks = groups(await show({ figures: ["visitors"], period: "90d" })); expect(weeks[0][1]).toBe("Visitors by week"); expect(weeks[0][2]).toBeGreaterThan(11); expect(weeks[0][2]).toBeLessThan(15);
    const list = await show({ look: "week", figures: ["visitors"], period: "90d", named: true }); expect(list).toContain('Jerry&lt;/b&gt;</b> <span class="soft">last 90 days</span></p><dl><div><dt>Visitors</dt><dd>3</dd>');
    // Only what is not the usual is kept, so those from before and those of today are the same.
    expect(readWish({ ...WISH, look: "chart", figures: ["visitors"], period: "30d", named: false }, [{ key: "visitors", label: "Visitors", money: false }])).toEqual({ ...WISH, look: "chart", figures: ["visitors"] });
    // What takes long to work out is worked out once an hour.
    const id = await make({ look: "chart", figures: ["visitors"], period: "12m" }), first = (await text(id)).html; await visit(9, 1); expect(await widgetPage(id, Date.now() + 50 * 60_000)).toBe(first); const later = Date.now() + 61 * 60_000; await widgetPage(id, later); expect(await widgetPage(id, later)).toContain("<b>5</b>");
  });
  it("gives a second figure a colour that nobody mixes up with the first", () => {
    for (const [first, second] of [["blue", "#f47230"], ["purple", "#f47230"], ["teal", "#f47230"], ["green", "#257de0"], ["orange", "#257de0"], ["red", "#257de0"], ["#1F7A4D", "#257de0"], ["#0a0aff", "#f47230"]]) expect(besideOf(first)[0], first).toBe(second);
  });
  it("needs more room for two figures and for the name", () => {
    const wish = { ...WISH, look: "chart" as const, figures: ["a"] }, high = (more: Partial<Wish>) => roomOf({ ...wish, ...more }).height; expect(high({})).toBe(138); expect(high({ figures: ["a", "b"] })).toBeGreaterThan(high({})); expect(high({ named: true })).toBeGreaterThan(high({}));
    expect(codeOf("https://f.example.com", "abc", { ...wish, period: "12m" }, "Acme")).toContain('title="Acme: last 12 months"');
  });
  it("keeps its numbers for a while, and shows the last ones when the database is away", async () => {
    const id = await make(), now = Date.now(); expect(await widgetPage(id, now)).toContain("Nobody"); await visit(1, 1); delete (globalThis as any).__frondsightKept;
    expect(await widgetPage(id, now + 29_000)).toContain("Nobody"); const both = await Promise.all([widgetPage(id, now + 31_000), widgetPage(id, now + 31_000)]); expect(both[0]).toContain("<b>1</b> person"); expect(await widgetPage(id, now + 32_000)).toContain("<b>1</b> person");
  });
  it("is gone when it is removed, when it is no widget, and with its workspace", async () => {
    const id = await make(), link = await ann.run(() => shareSite("s1", { name: "x", shows: ["web"], password: "", ends: "30" })) as { id: string };
    expect(await openShare(id)).toBeUndefined(); for (const wrong of [link.id, "x".repeat(22), "../../etc/passwd", ""]) { const { status, html, headers } = await text(wrong); expect([status, html]).toEqual([404, ""]); expect(headers.get("content-security-policy")).toContain("frame-ancestors *"); }
    expect((await text(id)).status).toBe(200); expect(await vic.run(() => endSharing("s1", id))).toMatchObject({ ok: false }); expect(await ann.run(() => endSharing("s1", id))).toEqual({ ok: true }); expect((await text(id)).status).toBe(404);
    const other = await make(); off = hostedOn(); const workspace = await workspaceIn("active" as never); await sql("update frondsight.sites set workspace_id = $1 where id = 's1'", [workspace]); forgetSite("s1"); expect((await text(other)).status).toBe(200);
    await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'x' where id = $1", [workspace]); forgetStanding(workspace); forgetWidget(other); expect((await text(other)).status).toBe(404);
  });
  it("notes once an hour that it is in use, but not when somebody looks at it in the settings", async () => {
    const id = await make(), seen = async () => { await new Promise(done => setTimeout(done, 60)); return (await sql<{ seen_at: Date | null }>("select seen_at from frondsight.shares where id = $1", [id]))[0].seen_at; };
    await get(id, { "sec-fetch-site": "same-origin" }); expect(await seen()).toBeNull(); await get(id, { "sec-fetch-site": "cross-site" }); const first = await seen(); expect(first).not.toBeNull(); await get(id); expect(await seen()).toEqual(first);
  });
});

describe("the settings", () => {
  const page = async (who: Browser) => String(await who.show(Settings, { site: "s1" }, { tab: "sharing" })).replaceAll("<!-- -->", "");
  it("show a widget with its line to copy to admins alone", async () => {
    expect(await page(ann)).toContain("There is no widget yet."); expect(await vic.run(() => makeWidget("s1", { ...WISH, name: "x" }))).toMatchObject({ ok: false }); expect(await ann.run(() => makeWidget("s1", { ...WISH, name: " " }))).toMatchObject({ ok: false, error: expect.stringContaining("a name") });
    const id = await make({ look: "week", figures: ["visitors", "pageviews"] }, "Footer"), shown = await page(ann); for (const part of [`src="/widget/${id}"`, "Footer", "A list: Visitors, Page views, last 7 days. Nobody has seen it yet."]) expect(shown, part).toContain(part); expect(await page(vic)).not.toContain(id);
  });
});
