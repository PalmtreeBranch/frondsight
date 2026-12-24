import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { POST } from "../app/api/e/route.ts";
import { eraseVisitor } from "../lib/ingest/erase.ts";
import { inHitLine } from "../lib/ingest/lines.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { skippedWritten } from "../lib/ingest/skipped.ts";
import { usageOf, written } from "../lib/usage/meter.ts";

vi.mock("next/server", async real => ({ ...(await real<object>()), after: () => {} }));
let back = () => {};
beforeEach(async () => { await written(true); await skippedWritten(); await reset(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { back(); back = () => {}; vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(stop);

const MINUTE = 60_000, HOUR = 60 * MINUTE, PHONE = "FrondSight-App/1.0 (iPhone; iOS 27.2)", VISITOR = "7d0c9d3e-5c1b-4b7e-9d53-0f2f0b8a1c11", OTHER = "0b9a7c52-6a1d-4b0e-8f0c-8c1d2e3f4a5b";
let key = 0;
/** One message of an app, seven minutes old unless it says something else. */
const screen = (path: string, over: Record<string, unknown> = {}) => ({ s: "s1", n: "$pageview", u: `app://com.example.shop${path}`, vid: VISITOR, tz: "Europe/Stockholm", k: `key-${String(++key).padStart(6, "0")}`, ago: 7 * MINUTE, ...over });
const send = async (body: unknown, headers = from("203.0.113.9", PHONE)) => {
  const answer = await POST(new Request("https://stats.example.com/api/e", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) })), text = await answer.text();
  return { status: answer.status, word: answer.headers.get("x-frondsight"), again: answer.headers.get("retry-after"), why: decodeURIComponent(answer.headers.get("x-frondsight-why") ?? ""), answers: text ? (JSON.parse(text).answers as { answer: string; why?: string }[]) : undefined };
};
const words = (answer: { answers?: { answer: string }[] }) => answer.answers?.map(one => one.answer);
const visits = () => sql("select visitor_id, hostname, entry_path, exit_path, pageviews, custom_events, browser, os, device, country, started_at, last_at, account_id, user_id from frondsight.sessions where site_id = 's1' order by started_at");
const app = (extra: Record<string, unknown> = {}) => makeSite("s1", { hostnames: ["example.com", "com.example.shop"], ...extra });

describe("an app on a phone", () => {
  it("sends a screen like a page, without a key", async () => {
    await app();
    expect(await send(screen("/pricing", { ago: undefined }))).toMatchObject({ status: 202, word: "ok", why: "" });
    expect(await visits()).toMatchObject([{ hostname: "com.example.shop", entry_path: "/pricing", pageviews: 1, browser: "App", os: "iOS", device: "Mobile", country: "SE", visitor_id: `a${VISITOR}` }]);
  });

  it("sends several screens at once, each at the time when it was seen", async () => {
    await app();
    const seen = Date.now(), answer = await send([screen("/pricing", { ago: 40 * MINUTE }), screen("/", { ago: 41 * MINUTE }), screen("/checkout", { ago: 5 * HOUR }), screen("/pricing", { n: "plan_chosen", p: { plan: "pro" }, ago: 39 * MINUTE })]);
    expect(answer).toMatchObject({ status: 202, word: "ok" }); expect(words(answer)).toEqual(["ok", "ok", "ok", "ok"]);
    const rows = await visits();
    expect(rows).toMatchObject([{ entry_path: "/checkout", exit_path: "/checkout", pageviews: 1 }, { entry_path: "/", exit_path: "/pricing", pageviews: 2, custom_events: 1 }]);
    expect(Math.abs(rows[1].started_at.getTime() - (seen - 41 * MINUTE))).toBeLessThan(5_000);
    expect(Math.abs(rows[1].last_at.getTime() - (seen - 39 * MINUTE))).toBeLessThan(5_000);
  });

  it("counts what is sent again once, and makes no visit longer with it", async () => {
    await app();
    const list = [screen("/"), screen("/pricing", { ago: 6 * MINUTE }), screen("/pricing", { n: "plan_chosen", ago: 5 * MINUTE })];
    await send(list); const before = await visits();
    expect(words(await send(list))).toEqual(["ok", "ok", "ok"]);
    expect(await visits()).toEqual(before);
    expect(await sql("select count(*)::int as n from frondsight.events where site_id = 's1'")).toEqual([{ n: 3 }]);
  });

  it("takes each message by itself, and says what is wrong with one", async () => {
    await app();
    const answer = await send([
      screen("/"), screen("/", { ago: 49 * HOUR }), screen("/", { ago: -5 }), screen("/", { vid: undefined }), screen("/", { k: undefined }),
      screen("/", { u: "https://example.com/pricing" }), screen("/", { u: "app://com.example.other/pricing" }), screen("/pricing", { n: "order", p: { email: "jo@example.com", size: "L" } }), screen("/", { n: "$nonsense" }),
    ]);
    expect(answer.status).toBe(202);
    expect(words(answer)).toEqual(["ok", "invalid", "invalid", "invalid", "invalid", "invalid", "host", "ok", "invalid"]);
    expect(answer.answers!.map(one => one.why ?? "")).toEqual([
      "", expect.stringContaining("48 hours"), expect.stringContaining("48 hours"), expect.stringContaining("vid"), expect.stringContaining("key of its own"),
      expect.stringContaining("Only an app sends a list"), expect.stringContaining("com.example.other"), expect.stringContaining("email"), expect.stringContaining("$nonsense"),
    ]);
    expect(await sql("select name, props from frondsight.events where site_id = 's1' order by ts, name")).toEqual([{ name: "$pageview", props: {} }, { name: "order", props: { size: "L" } }]);
  });

  it("is heard when its name is on the list of domains, or when the site has none", async () => {
    await makeSite("s1", { hostnames: ["example.com"] }); await makeSite("s2", { hostnames: [] });
    expect(await send(screen("/"))).toMatchObject({ status: 202, word: "host", why: "com.example.shop is not among the domains of this site." });
    expect(await visits()).toEqual([]);
    expect(await send(screen("/", { s: "s2" }))).toMatchObject({ status: 202, word: "ok", why: "" });
    await skippedWritten();
    expect(await sql("select why, hits from frondsight.skipped where site_id = 's1'")).toEqual([{ why: "refused:com.example.shop", hits: 1 }]);
  });

  it("sends no amounts, and moves nobody to another account", async () => {
    const site = await app();
    await recordServerEvents(site, [{ event: "signup", accountId: "acme-4711", userId: "user-4711" }]);
    await send([screen("/", { n: "order", p: { size: "L" }, revenue: 900, currency: "SEK" }), screen("/", { n: "$identify", uid: "user-4711", aid: "other-4712" })]);
    expect(await sql("select revenue from frondsight.events where site_id = 's1' and name = 'order'")).toEqual([{ revenue: null }]);
    expect(await sql("select account_id from frondsight.users where site_id = 's1' and id = 'user-4711'")).toEqual([{ account_id: "acme-4711" }]);
  });

  it("keeps an id only with a yes, and goes on in the same visit after it", async () => {
    await app();
    await send([screen("/", { ago: 3 * MINUTE }), screen("/pricing", { ago: 2 * MINUTE, yes: 1 })]);
    expect(await visits()).toMatchObject([{ visitor_id: `p${VISITOR}`, pageviews: 2 }]);
    await send(screen("/", { vid: OTHER, yes: true }));
    expect((await visits()).map(row => row.visitor_id).sort()).toEqual([`a${OTHER}`, `p${VISITOR}`]);
    // Another phone behind the same address stays another visitor.
    expect(await sql("select count(distinct visitor_id)::int as n from frondsight.sessions where site_id = 's1'")).toEqual([{ n: 2 }]);
  });

  it("ties every visit of the same start of the app to whoever signs in", async () => {
    await app();
    await send([screen("/", { ago: 5 * HOUR }), screen("/pricing", { ago: 2 * HOUR }), screen("/account", { n: "$identify", uid: "user-4711", aid: "acme-4711", ago: 3 * MINUTE })]);
    expect((await visits()).map(row => row.account_id)).toEqual(["acme-4711", "acme-4711", "acme-4711"]);
  });

  it("can be forgotten by the number that it keeps", async () => {
    await app();
    await send([screen("/", { ago: 3 * HOUR }), screen("/", { yes: 1 }), screen("/", { vid: OTHER })]);
    expect(await eraseVisitor("s1", VISITOR)).toMatchObject({ found: true, visits: 2 });
    expect((await visits()).map(row => row.visitor_id)).toEqual([`a${OTHER}`]);
    await eraseVisitor("s1", OTHER);
    // From now on their phones are strangers who are known for a day, and two of them still are two.
    await send([screen("/pricing", { yes: 1 }), screen("/pricing", { vid: OTHER }), screen("/pricing", { yes: 1, ago: MINUTE })]);
    const rows = await visits(); expect(rows.map(row => row.visitor_id[0])).toEqual(["d", "d"]); expect(new Set(rows.map(row => row.visitor_id)).size).toBe(2);
  });

  it("reads the system from what a phone says of itself", async () => {
    await app();
    const agents = ["FrondSight-App/1.0 (iPad; iOS 27.2)", "FrondSight-App/1.0 (Android 16; Mobile)", "FrondSight-App/1.0 (Android 16; Tablet)", "okhttp/5.1.0"];
    for (const [n, agent] of agents.entries()) await send(screen("/", { vid: `${OTHER.slice(0, -1)}${n}`, ago: (9 - n) * MINUTE }), from("203.0.113.9", agent));
    expect((await visits()).map(row => `${row.browser} ${row.os} ${row.device}`)).toEqual(["App iOS Tablet", "App Android Mobile", "App Android Tablet", "App Android Mobile"]);
  });
});

describe("a list of messages", () => {
  it("holds 1 to 100 messages of one site, and 64 kB", async () => {
    await app();
    const many = (n: number) => Array.from({ length: n }, (_, at) => screen(`/page-${at % 7}`));
    expect(words(await send(many(100)))).toHaveLength(100);
    for (const wrong of [many(101), [], [null], [screen("/"), { ...screen("/"), s: "s2" }], ["x"], "[", "[{}]"]) expect(await send(wrong)).toMatchObject({ status: 400, word: "invalid", why: expect.stringContaining("1 to 100") });
    expect(await send(`[${" ".repeat(66_000)}]`)).toMatchObject({ status: 413, word: "too-large" });
    // One message alone stays as short as that of a page.
    expect(await send(screen("/", { p: { text: "x".repeat(17_000) } }))).toMatchObject({ status: 413 });
    expect(await send([{ ...screen("/"), s: "nobody" }])).toMatchObject({ status: 404, word: "unknown-site" });
  });

  it("costs as much of the limits as its messages would", async () => {
    // Room comes back with time. The clock stands still, or a busy machine finds some again before the fifth list.
    vi.useFakeTimers({ toFake: ["Date"] }); await app();
    const list = () => Array.from({ length: 100 }, () => screen("/"));
    for (let i = 0; i < 4; i++) expect((await send(list())).status).toBe(202);
    const answer = await send(list());
    expect(answer).toMatchObject({ status: 429, word: "rate-limited", again: "30", answers: undefined });
    expect(await sql("select count(*)::int as n from frondsight.events where site_id = 's1'")).toEqual([{ n: 400 }]);
    // Somebody else is not held up by it.
    expect((await send(list(), from("198.51.100.7", PHONE))).status).toBe(202);
  });
  it("costs a site as much of what it may send in a minute as its messages would, whoever sends it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); await app(); (limits.siteHits as any).buckets.set("s1", { tokens: 150, at: Date.now() });
    const list = () => Array.from({ length: 100 }, () => screen("/"));
    expect((await send(list())).status).toBe(202); expect(await send(list(), from("198.51.100.7", PHONE))).toMatchObject({ status: 429, word: "site-full", answers: undefined });
    expect(await sql("select count(*)::int as n from frondsight.events where site_id = 's1'")).toEqual([{ n: 100 }]); expect((await send(screen("/"))).status).toBe(202);
  });

  it("is counted by its events on the service, and waits in line with the room that its text takes", async () => {
    back = hostedOn(); const workspace = await workspaceIn("active");
    await app({ workspace_id: workspace });
    const list = Array.from({ length: 60 }, () => screen("/pricing", { n: "seen", p: { note_id: "n".repeat(200) } }));
    expect(words(await send(list))).toHaveLength(60);
    await written(true);
    expect((await usageOf(workspace)).events).toBe(60);
    // It gave its room back: a thousand still find a place.
    expect(await inHitLine("s1", "somebody", async () => "in", 1_000)).toBe("in");
  });

  it("is sent again when it finds no room, and nothing is noted as missing", async () => {
    back = hostedOn(); await app({ workspace_id: await workspaceIn("active") });
    let done = () => {}; const full = inHitLine("s1", "somebody", () => new Promise<void>(go => { done = go; }), 1_000);
    expect(await send([screen("/")])).toMatchObject({ status: 503, word: "busy", again: "5" });
    done(); await full;
    await skippedWritten(); await written(true);
    expect(await sql("select why from frondsight.skipped where site_id = 's1'")).toEqual([]);
  });

  it("takes two copies that arrive together as one", async () => {
    await app();
    const list = Array.from({ length: 20 }, (_, at) => screen(`/page-${at}`, { ago: (30 - at) * MINUTE }));
    const both = await Promise.all([send(list), send(list)]);
    expect(both.map(one => one.status)).toEqual([202, 202]);
    expect(await sql("select count(*)::int as n from frondsight.events where site_id = 's1'")).toEqual([{ n: 20 }]);
    expect(await visits()).toMatchObject([{ pageviews: 20, entry_path: "/page-0", exit_path: "/page-19" }]);
  });
});
