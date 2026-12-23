import { readFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeSite, reset, sql, stop } from "./helpers.ts";
import { ALWAYS } from "../lib/bots/count.ts";
import { LISTS } from "../lib/bots/data.ts";
import { blocksOf, isFetched, isListed, listsNow, readFound, SOURCES, type Found } from "../lib/bots/fetched.ts";
import { botById } from "../lib/bots/known.ts";
import { addUpBots, BOT_CHORES, botIds, botLists, botMonths } from "../lib/chores/bots.ts";
import type { Outside } from "../lib/core/outside.ts";
import { botFiles, botPages, botReport, botSeries, neverFetched } from "../lib/query/bots.ts";
import { localMidnight, resolveRange } from "../lib/query/range.ts";

const holder = globalThis as unknown as Record<string, unknown> & { __frondsightOutside?: Outside }, HOUR = 3_600_000, DAY = 24 * HOUR;
const servers: Server[] = [], undo: (() => unknown)[] = [];
/** Stands in for every maker. An address is asked for as /<host>/<path>. */
async function makers(answer: RequestListener) {
  const server = createServer(answer); servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  holder.__frondsightOutside = { instead: url => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${url.host}` };
}
beforeEach(async () => { await reset(); await sql("delete from frondsight.chores"); await sql("delete from frondsight.operator_notes"); delete holder.__frondsightBotLists; process.env.BOT_LISTS = "on"; vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); delete process.env.BOT_LISTS; delete holder.__frondsightOutside; for (const end of undo.splice(0)) await end(); await Promise.all(servers.splice(0).map(server => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }))); });
afterAll(stop);

describe("the lists of the makers", () => {
  const keys = readFileSync(new URL("bots/web-bot-auth.json", import.meta.url), "utf8").replace(/^[^]*?"directory": /, "").replace(/,\s*"cases"[^]*$/, "");
  const block = '{"prefixes":[{"ipv4Prefix":"203.0.113.0/24"}]}', sail = 'version = 1\n[[services]]\nname = "Claude-Agent"\nipv4_prefixes = ["203.0.113.0/24"]\n';
  const directories = SOURCES.filter(source => source.kind === "keys").map(source => { const url = new URL(source.id); return `/${url.host}${url.pathname}`; });
  const good = (path: string) => directories.includes(path) ? keys : path === "/claude.com/.well-known/sail" ? sail : path.endsWith(".txt") ? "203.0.113.0/24\n" : block;
  const hour = (hours: number) => new Date(Date.parse("2027-01-01T00:00:00Z") + hours * HOUR);
  const run = (state: Partial<Found>, now: Date) => botLists.run(null, { state, now, signal: new AbortController().signal }) as Promise<{ state: Found; again?: number }>;
  it("are fetched as often as each needs it, with the keys beside them", async () => {
    let asked: string[] = [];
    await makers((request, response) => { asked.push(request.url!); response.end(good(request.url!)); });
    const first = await run({}, hour(0));
    expect(first.again).toBeUndefined(); expect(Object.keys(first.state.lists!)).toHaveLength(37); expect(Object.keys(first.state.keys!)).toHaveLength(directories.length); expect(first.state.failing).toEqual({}); expect(asked).toHaveLength(SOURCES.length);
    expect(blocksOf("openai-gptbot", first.state)).toMatchObject({ at: hour(0).toISOString(), blocks: ["203.0.113.0/24"] });
    asked = []; const second = await run(first.state, hour(.5)); expect(asked).toEqual([]); expect(second.state).toEqual(first.state);
    // A run comes a little early now and then.
    const third = await run(second.state, hour(.95)); expect(asked).toEqual(["/claude.com/.well-known/sail"]);
    asked = []; await run(third.state, hour(24)); expect(asked).toHaveLength(SOURCES.length);
  });
  it("stay as they were when a file cannot be had, and somebody hears of it after three days", async () => {
    let broken: RequestListener | undefined, asked = 0;
    await makers((request, response) => { const ours = request.url === "/openai.com/gptbot.json"; if (ours) asked++; if (ours && broken) return broken(request, response); response.end(good(request.url!)); });
    let state = (await run({}, hour(0))).state;
    const answers: [RequestListener, RegExp][] = [[(_, response) => response.writeHead(404).end(), /404/], [(_, response) => response.end("<html>Just a moment</html>"), /./], [(_, response) => response.end(""), /./], [(_, response) => response.end('{"prefixes":[]}'), /./], [request => request.socket.destroy(), /./]];
    for (const [i, [answer, why]] of answers.entries()) {
      broken = answer; const next = (await run(state, hour(24 + i * 24))).state;
      expect(next.lists!["openai-gptbot"]).toEqual(state.lists!["openai-gptbot"]); expect(next.failing!["openai-gptbot"].why).toMatch(why); expect(Object.keys(next.failing!)).toEqual(["openai-gptbot"]);
      expect(next.failing!["openai-gptbot"].since).toBe(hour(24).toISOString()); expect(next.lists!["openai-searchbot"].at).toBe(hour(24 + i * 24).toISOString());
      state = next;
    }
    const told = vi.mocked(console.warn).mock.calls.flat().filter(text => String(text).includes("gptbot.json"));
    expect(told).toHaveLength(1); expect(told[0]).toContain("https://openai.com/gptbot.json");
    // It is well again, and then ill for another time: the three days begin anew.
    broken = undefined; state = (await run(state, hour(24 * 6))).state; expect(state.failing).toEqual({});
    broken = answers[0][0]; state = (await run(state, hour(24 * 7))).state; expect(state.failing!["openai-gptbot"].told).toBeUndefined();
    // An hour later once more, then ever more seldom.
    asked = 0; const at: number[] = []; for (let i = 1; i <= 72; i++) { const before = asked; state = (await run(state, hour(24 * 7 + i))).state; if (asked > before) at.push(i); }
    expect(at).toEqual([1, 2, 4, 8, 16, 32, 56]);
  });
  it("come one after the other when their makers are slow, and never longer than a run may take", async () => {
    vi.spyOn(performance, "now").mockImplementation((() => { let now = 0; return () => (now += 1_000); })());
    await makers((request, response) => response.end(good(request.url!)));
    const first = await run({}, hour(0)), some = Object.keys(first.state.lists!).length;
    expect(first.again).toBe(0); expect(some).toBeGreaterThan(0); expect(some).toBeLessThan(20);
    let state = first.state; for (let i = 0, more: number | undefined = 0; more === 0 && i < 20; i++) { const next = await run(state, hour(.01 * i)); state = next.state; more = next.again; }
    expect(Object.keys(state.lists!)).toHaveLength(37); expect(Object.keys(state.keys!)).toHaveLength(directories.length);
  });
  it("are nobody's business without the setting", async () => {
    let asked = 0; await makers((_, response) => { asked++; response.end(block); });
    delete process.env.BOT_LISTS; expect(await run({}, hour(0))).toBeUndefined(); expect(asked).toBe(0);
    undo.push(await hostedOn()); expect((await run({}, hour(0))).state.lists).toBeDefined(); expect(asked).toBeGreaterThan(30);
  });
  it("reach every process, and forget what is no longer in the code", async () => {
    await makers((request, response) => response.end(good(request.url!)));
    const { state } = await run({ lists: { "a-list-that-left": { at: hour(0).toISOString(), blocks: "192.0.2.0/24" } }, failing: { "another": { since: "", tried: "", why: "" } } }, new Date());
    expect(state.lists!["a-list-that-left"]).toBeUndefined(); expect(state.failing).toEqual({});
    const gptbot = botById("gptbot")!; expect(isListed(gptbot, "203.0.113.9")).toBe(false);
    // The runner puts the time of the start into the row first, and what was found at the end.
    await sql("insert into frondsight.chores (id, last_at) values ('bot-lists', now())"); await readFound(Date.now());
    await sql("update frondsight.chores set state = $1, ok_at = now()", [JSON.stringify(state)]);
    await readFound(Date.now() + 6 * 60_000); expect(isListed(gptbot, "203.0.113.9")).toBe(true);
    expect(await listsNow()).toMatchObject({ fetched: true, failing: [] }); expect(Object.values(LISTS).filter(isFetched)).toHaveLength(37);
  });
});

interface Row { span?: "hour" | "month"; hour: Date; bot?: string; proof?: string; path?: string; status?: number; hits?: number }
const store = (rows: Row[], id = "s1") => sql("insert into frondsight.crawls as c (site_id, span, hour, bot, proof, path, status, hits) select $1, span, hour, bot, proof, path, status, sum(hits) from unnest($2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::smallint[], $8::bigint[]) as t (span, hour, bot, proof, path, status, hits) group by 2, 3, 4, 5, 6, 7",
  [id, rows.map(row => row.span ?? "hour"), rows.map(row => row.hour), rows.map(row => row.bot ?? "gptbot"), rows.map(row => row.proof ?? "list"), rows.map(row => row.path ?? "/a"), rows.map(row => row.status ?? 200), rows.map(row => row.hits ?? 1)]);
const left = (id = "s1") => sql<{ span: string; hour: Date; bot: string; path: string; hits: number }>("select span, hour, bot, proof, path, status, hits from frondsight.crawls where site_id = $1 order by span, hour, bot, path, proof, status", [id]);

describe("hours that become months", () => {
  it("are added up for each month of the site that ended 90 days ago, and mean the same afterwards", async () => {
    const site = await makeSite("s1", { timezone: "Europe/Stockholm" }), now = new Date("2026-12-23T12:00:00Z"); vi.useFakeTimers({ toFake: ["Date"], now });
    let seed = 7; const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most, pick = <T>(list: T[]) => list[random(list.length)];
    const start = localMidnight(2026, 6, 1, site.timezone).getTime(), rows: Row[] = Array.from({ length: 4_000 }, () => ({ hour: new Date(start + random(200 * 24) * HOUR), bot: pick(["gptbot", "claudebot", "googlebot"]), proof: pick(["list", "none", "failed"]), path: pick(["/", "/a", "/b", "/robots.txt", ""]), status: pick([0, 200, 404]), hits: 1 + random(9) }));
    await store(rows);
    const custom = (from: string, to: string, per?: string) => resolveRange({ range: "custom", from, to, per }, site.timezone), summer = custom("2026-06-01", "2026-08-31", "month"), all = custom("2026-06-01", "2026-12-16", "month"), autumn = custom("2026-09-01", "2026-12-16");
    const ask = async () => { const reports = []; for (const range of [summer, all, autumn]) { const report = await botReport(site, range), pages = await botPages(site, range); for (const entry of [...report.companies, ...report.companies.flatMap(company => company.bots)]) entry.last = null; reports.push(report, { ...pages, pages: pages.pages.map(page => ({ ...page, last: "" })) }, await botFiles(site, range), await botSeries(site, range, "bot"), await neverFetched(site, range, ["gptbot"])); } return reports; };
    const before = await ask(); expect(await addUpBots(site, now)).toBe(true); expect(await ask()).toEqual(before);
    // 90 days before 23 December is 24 September: August is over, September is not.
    const kept = await left(); expect(new Set(kept.filter(row => row.span === "month").map(row => row.hour.toISOString()))).toEqual(new Set(["2026-05-31T22:00:00.000Z", "2026-06-30T22:00:00.000Z", "2026-07-31T22:00:00.000Z"]));
    expect(kept.find(row => row.span === "hour")!.hour.getTime()).toBeGreaterThanOrEqual(localMidnight(2026, 9, 1, site.timezone).getTime()); expect(kept.length).toBeLessThan(3_000);
    expect(await addUpBots(site, now)).toBe(true); expect(await left()).toEqual(kept);
  });
  it("keep the 100 pages that a bot fetched most, and what tells bots about a site", async () => {
    const site = await makeSite("s1", { timezone: "UTC" }), hour = new Date("2026-06-10T05:00:00Z"), now = new Date("2026-12-23T12:00:00Z");
    await store([...Array.from({ length: 150 }, (_, i) => ({ hour, path: `/p${String(i).padStart(3, "0")}`, hits: 1_000 - i })), { hour, path: "/llms.txt", status: 404 }, { hour, path: "", hits: 5 }, { hour, bot: "claudebot", path: "/p149" }, { hour: new Date(hour.getTime() + HOUR), path: "/p149", proof: "none", hits: 2_000 }]);
    await addUpBots(site, now); const rows = await left(), of = (bot: string) => rows.filter(row => row.bot === bot);
    expect(rows.every(row => row.span === "month" && row.hour.toISOString() === "2026-06-01T00:00:00.000Z")).toBe(true); expect(ALWAYS).toContain("/llms.txt");
    expect(new Set(of("gptbot").map(row => row.path)).size).toBe(102); expect(of("gptbot").find(row => row.path === "")!.hits).toBe(5 + Array.from({ length: 50 }, (_, i) => 1_000 - 99 - i).reduce((a, b) => a + b, 0));
    expect(of("gptbot").filter(row => row.path === "/p149").map(row => row.hits)).toEqual([851, 2_000]); expect(of("claudebot").map(row => [row.path, row.hits])).toEqual([["/p149", 1]]);
  });
  it("go on where they were broken off, and nothing is counted twice on the way", async () => {
    const site = await makeSite("s1", { timezone: "UTC" }), now = new Date("2026-12-23T12:00:00Z"), range = resolveRange({ range: "custom", from: "2026-05-01", to: "2026-07-31" }, "UTC", now), bots = ["gptbot", "claudebot", "googlebot", "bingbot"];
    await store(["2026-05-03T01:00:00Z", "2026-06-03T01:00:00Z", "2026-07-03T01:00:00Z"].flatMap(hour => bots.map(bot => ({ hour: new Date(hour), bot, hits: 10 }))));
    vi.useFakeTimers({ toFake: ["Date"], now });
    let turns = 0, done = false; const spans = new Set<number>();
    while (!done && turns++ < 50) {
      // Time for two bots in each run.
      let calls = 0; const watch = vi.spyOn(performance, "now").mockImplementation(() => (++calls > 3 ? 1e9 : 0)); done = await addUpBots(site, now, 1_000).finally(() => watch.mockRestore());
      expect((await botReport(site, range)).totals.fetches).toBe(120); spans.add((await left()).filter(row => row.span === "month").length);
    }
    expect(done).toBe(true); expect(turns).toBeGreaterThan(3); expect(spans.size).toBeGreaterThan(3); expect(await left()).toHaveLength(12);
    // What comes for a month that has its sums is added to them.
    await store([{ hour: new Date("2026-06-30T23:00:00Z"), hits: 7 }]); await addUpBots(site, now); expect((await left()).find(row => row.bot === "gptbot" && row.hour.toISOString().startsWith("2026-06"))!.hits).toBe(17);
  });
  it("go when a site keeps its data for a shorter time", async () => {
    const site = await makeSite("s1", { timezone: "UTC", retention_months: 12 }), now = new Date("2026-12-23T12:00:00Z"), month = (text: string) => ({ span: "month" as const, hour: new Date(text) });
    await store([month("2025-10-01T00:00:00Z"), month("2025-11-01T00:00:00Z"), month("2025-12-01T00:00:00Z"), month("2026-05-01T00:00:00Z"), { hour: new Date("2025-12-23T11:00:00Z") }, { hour: new Date("2026-12-01T00:00:00Z") }]);
    // November ended before the 23 December of last year, and December did not.
    await addUpBots(site, now); expect((await left()).map(row => `${row.span} ${row.hour.toISOString().slice(0, 10)}`)).toEqual(["hour 2026-12-01", "month 2025-12-01", "month 2026-05-01"]);
    const short = await makeSite("s2", { retention_months: 1 }); await store(Array.from({ length: 5_300 }, (_, i) => ({ hour: new Date("2026-11-23T11:00:00Z"), path: `/${i}` })).concat([{ hour: new Date("2026-11-23T12:00:00Z"), path: "/stays" }]), "s2");
    await addUpBots(short, now); expect((await left("s2")).map(row => row.path)).toEqual(["/stays"]);
    // February has no 31st.
    const edge = await makeSite("s3", { retention_months: 3 }); await store([{ hour: new Date("2026-02-28T05:00:00Z") }, { hour: new Date("2026-02-27T05:00:00Z") }], "s3"); await addUpBots(edge, new Date("2026-05-31T05:00:00Z")); expect(await left("s3")).toHaveLength(1);
  });
  it("are a matter of the sites that have some", async () => {
    const ago = (days: number) => new Date(Math.floor((Date.now() - days * DAY) / HOUR) * HOUR);
    for (const [id, extra, rows] of [["new", {}, [{ hour: ago(80) }]], ["old", {}, [{ hour: ago(95) }]], ["done", {}, [{ span: "month", hour: ago(400) }]], ["short", { retention_months: 1 }, [{ hour: ago(40) }]], ["gone", { retention_months: 6 }, [{ span: "month", hour: ago(230) }]], ["fine", { retention_months: 6 }, [{ span: "month", hour: ago(200) }, { hour: ago(3) }]], ["none", {}, []]] as [string, Record<string, unknown>, Row[]][]) { await makeSite(id, extra); if (rows.length) await store(rows, id); }
    expect((await sql<{ id: string }>(botMonths.sites!)).map(row => row.id).sort()).toEqual(["gone", "old", "short"]);
    const site = await makeSite("s1"); await store([{ hour: ago(150) }]); expect(await botMonths.run(site, { state: {}, now: new Date(), signal: new AbortController().signal })).toBeUndefined(); expect((await left())[0].span).toBe("month");
  });
});

describe("the ids of visits", () => {
  it("go after two days", async () => {
    await makeSite("s1"); await sql("insert into frondsight.crawl_ids (site_id, id, at) select 's1', 'old-' || n, now() - interval '49 hours' from generate_series(1, 12000) n union all select 's1', 'new-' || n, now() - interval '47 hours' from generate_series(1, 5) n");
    expect(await botIds.run(null, { state: {}, now: new Date(), signal: new AbortController().signal })).toBeUndefined(); expect(await sql("select count(*) as count from frondsight.crawl_ids")).toEqual([{ count: 5 }]);
    expect(BOT_CHORES.map(chore => [chore.id, chore.everyMinutes, !!chore.outside, chore.sites === null])).toEqual([["bot-lists", 60, true, true], ["bot-months", 1_440, false, false], ["bot-ids", 60, false, true]]);
  });
});
