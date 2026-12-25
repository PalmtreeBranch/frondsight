import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMeta, wrong, type FakeMeta, type Ran } from "./fake-meta.ts";
import { makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { connectMeta, disconnectMeta, META_SAID, META_TEST, MetaProblem, metaState, nextNight, readMeta, readMetaSoon, setMetaAccounts, type ReadOptions, type Reading } from "../lib/ads/meta.ts";
import type { Exchange } from "../lib/ads/rates.ts";
import { saveCosts } from "../lib/ads/save.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById, type Site } from "../lib/core/sites.ts";

const world = globalThis as unknown as { __frondsightOutside?: Outside };
const NOW = new Date("2026-12-23T03:30:00Z"), TOKEN = ["EAAB", "made-up-token-for-tests"].join(""), OTHER = ["EAAB", "another-made-up-token"].join(""), SPRING = "120212345678900123", RETARGET = "120212345678900456";
let meta: FakeMeta, site: Site, jo: string;
beforeAll(async () => { meta = await fakeMeta(); });
afterAll(async () => { await meta.close(); await stop(); });
beforeEach(async () => {
  await reset();
  world.__frondsightOutside = { instead: url => (url.hostname === "graph.facebook.com" ? `http://127.0.0.1:${meta.port}` : undefined), wait: async () => {} };
  for (const list of [meta.tokens, meta.accounts, meta.ended, meta.reports] as { clear(): void }[]) list.clear();
  meta.asked.length = 0; meta.instead.length = 0; Object.assign(meta, { most: 500, tooMany: Infinity, rounds: 0, status: "Job Completed" });
  // The account, the campaigns and the amounts of the examples in Meta's own form.
  meta.accounts.set("1234567890", { name: "Acme", currency: "SEK", zone: "Europe/Stockholm", ran: [ran("2026-12-21", "610.2"), ran("2026-12-21", "90.05", RETARGET, "Retargeting, all"), ran("2026-12-22", "540.2"), ran("2026-12-22", "0", RETARGET, "Retargeting, all")] });
  meta.tokens.set(TOKEN, ["1234567890"]);
  site = await makeSite("s1", { currency: "SEK" }); jo = (await makeMember("jo@example.com")).id;
});
afterEach(() => { vi.restoreAllMocks(); delete world.__frondsightOutside; });

const ran = (day: string, spend: string, id = SPRING, name = "Spring launch", over: Partial<Ran> = {}): Ran => ({ day, id, name, spend, shown: 100, clicks: 3, ...over });
const ours = () => meta.accounts.get("1234567890")!, on = (from: string, days: number) => new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);
const stored = () => sql<Record<string, any>>("select id, first_day as day, utm_source as source, utm_campaign as campaign, campaign_id as number, amount, was, was_currency, impressions, clicks, external_id as external from frondsight.spend where site_id = 's1' and first_day = last_day order by first_day, amount desc");
const brief = async () => (await stored()).map(row => [row.day, row.campaign, row.amount]);
const ME = { get id() { return jo; }, all: true }, connect = (token = TOKEN) => connectMeta(site, jo, token, { now: NOW });
/** Goes on until there is nothing left to do, as the chore does, and lets the time pass that Meta wants. */
async function readAll(options: ReadOptions = {}) {
  let reading: Reading | null = null, now = options.now ?? NOW;
  for (let rounds = 1; ; rounds++) {
    const done = await readMeta(site, { ...options, now, reading });
    reading = done.reading;
    if (!reading && done.minutes !== 0) return { rounds, problem: done.problem?.why ?? null, text: done.problem?.message, now };
    if (rounds > 40) throw new Error("It never ends.");
    now = new Date(now.getTime() + (done.minutes ?? 0) * 60_000);
  }
}
const why = (work: Promise<unknown>) => work.then(() => "worked", error => { if (!(error instanceof MetaProblem)) throw error; return error.why; });
const everything = async () => JSON.stringify([await sql("select * from frondsight.outside"), await sql("select * from frondsight.spend"), await sql("select * from frondsight.chores"), await sql("select * from frondsight.campaigns")]);
const settings = async () => (await sql("select settings from frondsight.outside"))[0]?.settings;

describe("reading costs at Meta", () => {
  it("brings the rows of the example, with what was shown and clicked, and writes nothing twice", async () => {
    await connect();
    expect(await metaState("s1")).toMatchObject({ label: META_TEST, connected: true, reading: true, problem: null, accounts: [{ id: "1234567890", name: "Acme", currency: "SEK", zone: "Europe/Stockholm", chosen: true, last: null }], okAt: null, until: null, rest: null });
    expect(await readAll()).toMatchObject({ problem: null });
    expect(await brief()).toEqual([["2026-12-21", "spring-launch", 610.2], ["2026-12-21", "retargeting,-all", 90.05], ["2026-12-22", "spring-launch", 540.2], ["2026-12-22", "retargeting,-all", 0]]);
    expect((await stored())[0]).toMatchObject({ source: "facebook", number: SPRING, impressions: 100, clicks: 3, external: null, was: null });
    expect(await metaState("s1")).toMatchObject({ reading: false, problem: null, okAt: NOW, accounts: [{ last: "2026-12-22" }], rest: null, doubled: [] });
    const before = await stored(); await readAll(); expect(await stored()).toEqual(before);
    // The day that is still going on is not asked for, and the token stands in no address.
    const insights = meta.asked.filter(({ path }) => path.endsWith("/insights")), ranges = insights.map(({ params }) => JSON.parse(params.get("time_range")!));
    expect(ranges.slice(0, 4)).toEqual([{ since: "2026-12-20", until: "2026-12-22" }, { since: "2026-12-20", until: "2026-12-22" }, { since: "2026-11-23", until: "2026-12-19" }, { since: "2026-11-23", until: "2026-12-19" }]);
    expect(Object.fromEntries(insights[1].params)).toMatchObject({ level: "campaign", time_increment: "1", limit: "500", filtering: JSON.stringify([{ field: "campaign.effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED", "IN_PROCESS", "WITH_ISSUES"] }]) });
    expect(meta.asked.every(({ headers, params, version }) => headers.authorization === `Bearer ${TOKEN}` && !params.has("access_token") && version === 27)).toBe(true); expect(await everything()).not.toContain(TOKEN);
  });
  it("goes through all pages, also empty ones, and keeps no address of a next page", async () => {
    ours().ran = Array.from({ length: 23 }, (_, i) => ran("2026-12-21", String(i + 1), `12000000000000${1000 + i}`, `c ${i}`)); meta.most = 5;
    meta.instead.push(({ path, params }) => (path.endsWith("/insights") && params.get("level") === "campaign" && !params.has("after") && params.get("time_range")!.includes("2026-12-22") ? { body: { data: [], paging: { cursors: { before: "x", after: "MAZD" }, next: `https://graph.facebook.com/v27.0/act_1234567890/insights?access_token=${TOKEN}&after=MAZD` } } } : undefined));
    await connect(); await readAll();
    expect((await stored()).reduce((sum, row) => sum + row.amount, 0)).toBe(276); expect(await stored()).toHaveLength(23); expect(await everything()).not.toContain(TOKEN);
  });
  it("counts what changed, and takes away what Meta does not have any more", async () => {
    await connect(); await readAll();
    await saveCosts("s1", [{ from: "2026-12-21", to: "2026-12-21", channel: "Paid social", source: "facebook", campaign: "other-account", campaignId: "120000000000000777", amount: 5 }]);
    ours().ran = [ran("2026-12-21", "600"), ran("2026-12-22", "541.5"), ran("2026-12-22", "0", RETARGET, "Retargeting, all")];
    await readAll();
    expect(await brief()).toEqual([["2026-12-21", "spring-launch", 600], ["2026-12-21", "other-account", 5], ["2026-12-22", "spring-launch", 541.5], ["2026-12-22", "retargeting,-all", 0]]);
  });
  it("keeps the costs of a campaign that Meta does not list any more, and shows a rest that nobody explains", async () => {
    await connect(); await readAll();
    ours().ran = ours().ran.map(row => (row.id === RETARGET ? { ...row, gone: true } : row)); await readAll();
    expect((await brief()).slice(0, 2)).toEqual([["2026-12-21", "spring-launch", 610.2], ["2026-12-21", "retargeting,-all", 90.05]]); expect((await metaState("s1")).rest).toBeNull();
    // One that nobody has seen here before.
    ours().ran.push(ran("2026-12-22", "33.3", "120000000000000999", "Never seen", { gone: true })); await readAll();
    expect(await brief()).toEqual([["2026-12-21", "spring-launch", 610.2], ["2026-12-21", "retargeting,-all", 90.05], ["2026-12-22", "spring-launch", 540.2], ["2026-12-22", null, 33.3]]);
    expect((await metaState("s1")).rest).toEqual({ days: 1, amount: 33.3 }); const before = await stored(); await readAll(); expect(await stored()).toEqual(before);
    ours().ran = ours().ran.map(({ gone: _, ...row }) => row); await readAll();
    expect((await brief())[3]).toEqual(["2026-12-22", "never-seen", 33.3]); expect((await metaState("s1")).rest).toBeNull();
  });
  it("asks for deleted campaigns, and does not take a rounding for a rest", async () => {
    ours().ran = [ran("2026-12-21", "10.005", SPRING, "Spring launch", { deleted: true }), ran("2026-12-21", "10.004", RETARGET, "Retargeting, all"), ran("2026-12-21", "10.004", "120000000000000999", "Third")];
    await connect(); await readAll(); expect((await brief()).map(row => row[2])).toEqual([10.01, 10, 10]);
  });
  it("does not believe an answer without a single row when there were costs", async () => {
    await connect(); await readAll(); const before = await stored(), { ran } = ours();
    ours().ran = []; expect(await readAll()).toMatchObject({ problem: null }); expect(await stored()).toEqual(before);
    ours().ran = ran.slice(0, 1); await readAll(); expect(await brief()).toEqual([["2026-12-21", "spring-launch", 610.2]]);
  });
  it("reads 500 campaigns over 30 days within what Meta allows in five minutes", async () => {
    ours().ran = Array.from({ length: 15_000 }, (_, i) => ran(on("2026-12-22", -Math.floor(i / 500)), "1.5", `1200000000000${10_000 + (i % 500)}`, `Campaign ${i % 500}`));
    await connect(); const began = performance.now(); await readAll(); const first = performance.now() - began, calls = meta.asked.length;
    expect(await sql("select count(*)::int as n, sum(amount)::float as sum from frondsight.spend")).toEqual([{ n: 15_000, sum: 22_500 }]); expect(calls).toBeLessThan(60);
    const again = performance.now(); await readAll(); console.info(`500 campaigns, 30 days: ${calls} calls, ${Math.round(first)} ms the first time, ${Math.round(performance.now() - again)} ms when nothing changed`);
  });
  it("reads older days when somebody asks for them, and 37 months at most", async () => {
    ours().ran.push(ran("2026-08-01", "7"), ran("2023-01-01", "8"));
    await connect(); await readAll(); expect((await brief())[0][0]).toBe("2026-12-21");
    await readMetaSoon("s1", "2026-07-01"); expect(await settings()).toMatchObject({ from: "2026-07-01" }); await readAll(); expect((await brief())[0]).toEqual(["2026-08-01", "spring-launch", 7]); expect(await settings()).toMatchObject({ first: { 1234567890: "2026-07-01" } }); expect((await settings()).from).toBeUndefined();
    await readMetaSoon("s1", "2015-01-01"); await readAll(); expect(meta.asked.flatMap(({ params }) => (params.has("time_range") ? JSON.parse(params.get("time_range")!).since : [])).sort()[0]).toBe("2023-11-25");
    await expect(readMetaSoon("s1", "July")).rejects.toThrow("Give the first day as 2026-12-31.");
  });
  it("counts another currency when the site lets it, and says so when it does not", async () => {
    ours().currency = "USD"; await connect();
    expect(await readAll()).toMatchObject({ problem: "currency", text: "The ad account Acme counts in USD, and this site in SEK. Let this site count other currencies as well, in its settings, and the costs come." }); expect(await stored()).toEqual([]);
    expect((await metaState("s1")).problem).toMatchObject({ why: "currency" });
    const exchange: Exchange = async (_site, currency) => ({ of: amount => ({ amount: amount * 10, was: amount, wasCurrency: currency }) });
    await sql("update frondsight.sites set convert = true where id = 's1'"); site = (await siteById("s1", true))!;
    expect(await readAll({ exchange })).toMatchObject({ problem: null }); expect((await stored())[0]).toMatchObject({ amount: 6102, was: 610.2, was_currency: "USD" }); expect((await metaState("s1")).problem).toBeNull();
    const before = await stored(); await readAll({ exchange }); expect(await stored()).toEqual(before);
    // A campaign that is gone at Meta keeps what it cost, in its own currency.
    ours().ran = ours().ran.map(row => (row.id === RETARGET ? { ...row, gone: true } : row)); await readAll({ exchange }); expect((await stored()).map(row => row.was)).toEqual([610.2, 90.05, 540.2]);
  });
  it("sees that the same ads were brought in under another name as well", async () => {
    await saveCosts("s1", [{ from: "2026-12-01", to: "2026-12-31", channel: "Paid social", source: "meta", campaign: "spring-launch", amount: 9_000 }]);
    await connect(); await readAll();
    expect((await metaState("s1")).doubled).toEqual([{ channel: "Paid social", source: "meta", campaign: "spring-launch", from: "2026-12-01", to: "2026-12-31", amount: 9_000 }]);
  });
});

describe("what Meta says no to", () => {
  it("keeps no token that is refused, or that sees nothing", async () => {
    expect(await why(connect(OTHER))).toBe("token"); meta.tokens.set(OTHER, []); await expect(connect(OTHER)).rejects.toThrow("The token works, but it can see no ad account.");
    await expect(connect("two words that are no token")).rejects.toThrow("Paste the token as Meta shows it"); expect(await sql("select 1 from frondsight.outside")).toEqual([]);
    meta.instead.push(() => ({ status: 503, body: "<html>Sorry</html>" })); await expect(connect()).rejects.toThrow("the token could not be checked"); expect(await metaState("s1")).toMatchObject({ connected: false, problem: null, accounts: [] });
  });
  it("stops at a token that has ended, asks Meta no more, and goes on with a new one", async () => {
    await connect(); await readAll(); meta.tokens.clear();
    expect(await readAll()).toMatchObject({ problem: "token", rounds: 1 }); expect((await metaState("s1")).problem).toEqual({ why: "token", text: META_SAID.token });
    const calls = meta.asked.length; expect(await readAll({ now: new Date("2026-12-26T03:30:00Z") })).toMatchObject({ problem: "token" }); expect(meta.asked).toHaveLength(calls);
    // Somebody presses the button for another try.
    await readMetaSoon("s1"); expect(await readAll()).toMatchObject({ problem: "token" }); expect(meta.asked).toHaveLength(calls + 1);
    meta.tokens.set(OTHER, ["1234567890"]); ours().ran.push(ran("2026-12-20", "4")); await connect(OTHER);
    expect(await settings()).toMatchObject({ chosen: ["1234567890"], first: { 1234567890: "2026-11-23" } }); expect(await readAll()).toMatchObject({ problem: null }); expect((await brief())[0]).toEqual(["2026-12-20", "spring-launch", 4]);
  });
  it("waits as long as Meta says, and longer each time when it does not say", async () => {
    await connect(); const usage = { "x-business-use-case-usage": JSON.stringify({ 1234567890: [{ type: "ads_insights", call_count: 101, estimated_time_to_regain_access: 17 }] }) };
    meta.instead.push(({ path }) => (path.endsWith("insights") ? { ...wrong(17, 2446079, "User request limit reached"), headers: usage } : undefined));
    const first = await readMeta(site, { now: NOW }); expect(first).toMatchObject({ minutes: 17, problem: { why: "busy" } }); expect(first.reading).not.toBeNull();
    expect((await metaState("s1")).problem).toEqual({ why: "busy", text: META_SAID.busy });
    const calls = meta.asked.length; expect(await readMeta(site, { now: new Date(NOW.getTime() + 10 * 60_000), reading: first.reading })).toMatchObject({ minutes: 7, problem: { why: "busy" } }); expect(meta.asked).toHaveLength(calls);
    meta.instead.length = 0; meta.instead.push(({ path }) => (path.endsWith("insights") ? wrong(80004, 2446079) : undefined));
    const pauses: number[] = []; let { reading } = first, now = new Date(NOW.getTime() + 18 * 60_000);
    for (let i = 0; i < 6; i++) { const next = await readMeta(site, { now, reading }); pauses.push(next.minutes!); reading = next.reading; now = new Date(now.getTime() + next.minutes! * 60_000); }
    expect(pauses).toEqual([10, 20, 40, 80, 120, 120]);
    meta.instead.length = 0; expect(await readMeta(site, { now, reading })).toMatchObject({ reading: null, problem: null }); expect((await metaState("s1")).problem).toBeNull(); expect(await stored()).toHaveLength(4);
  });
  it("names the account that it may not read, and reads the others", async () => {
    meta.accounts.set("99999", { name: "Second", currency: "SEK", zone: "America/Los_Angeles", ran: [ran("2026-12-21", "3", "120000000000000002", "Second one")] }); meta.tokens.set(TOKEN, ["99999", "1234567890"]);
    await connect(); expect((await metaState("s1", ME)).problem).toEqual({ why: "choose", text: META_SAID.choose }); expect(await readAll()).toMatchObject({ problem: "choose" }); await expect(setMetaAccounts(site, ME, ["1"])).rejects.toThrow(META_SAID.choose);
    await setMetaAccounts(site, ME, ["1234567890", "99999", "5"]); meta.instead.push(({ path }) => (path === "act_99999/insights" ? wrong(200, 0, "Ad account owner has NOT grant ads_management or ads_read permission") : undefined));
    expect(await readAll()).toMatchObject({ problem: "right" }); expect(await stored()).toHaveLength(4); expect((await metaState("s1")).problem?.text).toMatch(/View performance, as in step 6/);
    meta.instead.length = 0; expect(await readAll({ now: new Date("2026-12-24T12:00:00Z") })).toMatchObject({ problem: null }); expect(await stored()).toHaveLength(5); expect((await metaState("s1")).accounts.map(({ id, last }) => [id, last])).toEqual([["99999", "2026-12-23"], ["1234567890", "2026-12-23"]]);
  });
  it("says what to do about an app that Meta stopped, and one that wants a proof", async () => {
    await connect();
    for (const [said, expected] of [[wrong(200, 5258004), "app"], [wrong(100, 0, "API calls from the server require an appsecret_proof argument"), "proof"], [wrong(10, 0), "right"], [wrong(100, 33), "right"], [wrong(190, 463), "token"]] as const) {
      await readMetaSoon("s1"); meta.instead.length = 0; meta.instead.push(() => said);
      const { problem } = await readMeta(site, { now: NOW }); expect(problem).toMatchObject({ why: expected, message: META_SAID[expected] }); expect((await metaState("s1")).problem).toEqual({ why: expected, text: META_SAID[expected] });
    }
  });
  it("goes to the next version when one is over, and remembers it", async () => {
    meta.ended.add(27); meta.ended.add(28); await connect(); await readAll(); expect(await stored()).toHaveLength(4); expect(await settings()).toMatchObject({ version: 29 });
    meta.asked.length = 0; await readAll(); expect(new Set(meta.asked.map(({ version }) => version))).toEqual(new Set([29]));
    for (let version = 29; version < 40; version++) meta.ended.add(version);
    expect(await readMeta(site, { now: NOW })).toMatchObject({ problem: { why: "ended" }, minutes: 1440 }); expect(Math.max(...meta.asked.map(({ version }) => version))).toBe(32);
  });
  it("leaves out what is only nice to have when a version does not know it", async () => {
    meta.instead.push(({ params }) => (params.get("fields")?.includes("inline_link_clicks") ? wrong(100, 0, "(#100) inline_link_clicks is not valid for fields param.") : undefined));
    await connect(); expect(await readAll()).toMatchObject({ problem: null }); expect((await stored())[0]).toMatchObject({ amount: 610.2, impressions: null, clicks: null }); expect(await settings()).toMatchObject({ plain: true });
  });
  it("gives the number of an error that it does not know, and none of Meta's words", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}); await connect(); meta.instead.push(({ path }) => (path.endsWith("insights") ? wrong(2654, 77, `Something about ${TOKEN}`) : undefined));
    expect(await readAll()).toMatchObject({ problem: "wrong", text: "Meta refused our question. It gave the number 2654/77. Write to us with this number." }); expect(await everything()).not.toContain(TOKEN); expect(JSON.stringify(said.mock.calls)).not.toContain(TOKEN);
  });
});

describe("answers that are too large, late or broken", () => {
  it("asks for half the days, and for fewer again, until it is not too much", async () => {
    ours().ran = Array.from({ length: 300 }, (_, i) => ran(on("2026-12-22", -Math.floor(i / 10)), "1", `12000000000000${1000 + (i % 10)}`, `c ${i % 10}`)); meta.tooMany = 45;
    await connect(); await readAll(); expect(await stored()).toHaveLength(300);
    // What was too much once is not tried again with every step. Each step asks twice, for the account and for its campaigns.
    const asked = meta.asked.filter(({ path }) => path.endsWith("insights")).map(({ params }) => { const { since, until } = JSON.parse(params.get("time_range")!); return (Date.parse(until) - Date.parse(since)) / 86_400_000 + 1; });
    expect(asked.filter(days => days > 4).length).toBeLessThanOrEqual(6); expect(asked.length).toBeLessThan(40);
  });
  it("lets Meta work out by itself what is too much for one day", async () => {
    ours().ran = Array.from({ length: 90 }, (_, i) => ran(on("2026-12-22", -Math.floor(i / 45)), "1", `12000000000000${1000 + (i % 45)}`, `c ${i % 45}`)); Object.assign(meta, { tooMany: 40, rounds: 2 });
    await connect(); const { now } = await readAll(); expect(await stored()).toHaveLength(90); expect(now.getTime()).toBeGreaterThan(NOW.getTime() + 3 * 60_000); expect(meta.asked.filter(({ method }) => method === "POST")).toHaveLength(2);
    expect(Object.fromEntries(meta.asked.find(({ method }) => method === "POST")!.params)).toMatchObject({ level: "campaign", time_range: '{"since":"2026-12-22","until":"2026-12-22"}' });
  });
  it("gives up on that after three tries, and says so", async () => {
    ours().ran = Array.from({ length: 45 }, (_, i) => ran("2026-12-22", "1", `12000000000000${1000 + i}`)); Object.assign(meta, { tooMany: 40, status: "Job Failed" });
    await connect(); expect(await readAll()).toMatchObject({ problem: "large", text: META_SAID.large }); expect(meta.asked.filter(({ method }) => method === "POST")).toHaveLength(3);
  });
  it("keeps what is there when the answer is a page, broken, half or endless", async () => {
    await connect(); await readAll(); const before = await stored(), row = { account_id: "1234567890", account_currency: "SEK", campaign_id: SPRING, campaign_name: "Spring launch", spend: "1", date_start: "2026-12-22", date_stop: "2026-12-22" }, { spend: _, ...half } = row, { account_currency: __, ...bare } = row;
    const next = { cursors: { after: "same" }, next: "https://graph.facebook.com/x" };
    for (const body of ["<!doctype html><title>Sorry</title>", '{"data": [{"spend": "1', "", "null", "[]", "{}", { data: "none" }, { success: true }, { data: [half] }, { data: [bare] }, { data: [{ ...row, spend: "free" }] }, { data: [{ ...row, spend: "-1" }] }, { data: [{ ...row, date_start: "2025-01-01", date_stop: "2025-01-01" }] }, { data: [{ ...row, date_stop: "2026-12-23" }] }, { data: [{ ...row, campaign_id: "x" }] }, { data: [row], paging: next }]) {
      await readMetaSoon("s1"); meta.instead.length = 0; meta.instead.push(({ path, params }) => (path.endsWith("insights") && params.get("level") === "campaign" ? { body } : undefined));
      expect((await readMeta(site, { now: NOW })).problem, JSON.stringify(body)).toMatchObject({ why: "later" }); expect(await stored()).toEqual(before);
    }
    await readMetaSoon("s1"); meta.instead.length = 0; let n = 0; meta.instead.push(({ method, path, params }) => (method === "GET" && path.endsWith("insights") && params.get("level") === "campaign" ? { body: { data: [], paging: { cursors: { after: `n${n++}` }, next: "https://graph.facebook.com/x" } } } : undefined));
    expect(await readMeta(site, { now: NOW })).toMatchObject({ problem: { why: "later" }, minutes: 5 }); expect(n).toBe(40); expect(await stored()).toEqual(before);
  });
  it("stops in time when Meta is slow, and goes on in smaller pieces", async () => {
    meta.instead.push(({ path }) => (path.endsWith("insights") ? { body: { data: [] }, after: 5_000 } : undefined)); await connect();
    const began = performance.now(), first = await readMeta(site, { now: NOW, signal: AbortSignal.timeout(300) }); expect(performance.now() - began).toBeLessThan(1_500); expect(first).toMatchObject({ minutes: 0, problem: null, reading: { step: 1 } });
    let reading = first.reading; for (let i = 0; i < 5 && reading; i++) reading = (await readMeta(site, { now: NOW, reading, signal: AbortSignal.timeout(100) })).reading;
    expect(reading).toMatchObject({ accounts: [], failed: [{ why: "large" }] });
  });
  it("saves each piece as soon as it is there, and goes on where it stopped", async () => {
    ours().ran = Array.from({ length: 30 }, (_, i) => ran(on("2026-12-22", -i), "1")); await connect();
    let calls = 0; meta.instead.push(({ path }) => (path.endsWith("insights") && ++calls > 2 ? { status: 500, body: "" } : undefined));
    const first = await readMeta(site, { now: NOW }); expect(first).toMatchObject({ minutes: 5, problem: { why: "later" }, reading: { until: "2026-12-19" } }); expect(await stored()).toHaveLength(3);
    meta.instead.length = 0; meta.asked.length = 0; expect(await readMeta(site, { now: new Date(NOW.getTime() + 5 * 60_000), reading: first.reading })).toMatchObject({ reading: null, problem: null }); expect(await stored()).toHaveLength(30); expect(meta.asked.some(({ params }) => (params.get("time_range") ?? "").includes("2026-12-22"))).toBe(false);
  });
});

describe("the connection", () => {
  it("begins anew when somebody chooses other accounts in the middle of it", async () => {
    meta.accounts.set("99999", { name: "Second", currency: "SEK", zone: "UTC", ran: [ran("2026-12-21", "3", "120000000000000002", "Second one")] }); meta.tokens.set(TOKEN, ["1234567890", "99999"]); await connect(); await setMetaAccounts(site, ME, ["1234567890"]);
    let done = false; meta.instead.push(({ path }) => { if (path.endsWith("insights") && !done) { done = true; void setMetaAccounts(site, ME, ["1234567890", "99999"]); return { body: { data: [] }, after: 200 }; } return undefined; });
    const first = await readMeta(site, { now: NOW }); expect(first).toMatchObject({ reading: null, minutes: 0 }); expect((await settings()).next).toBeUndefined(); await readAll(); expect(await stored()).toHaveLength(5);
    // The costs of an account that was chosen by mistake can go with it.
    await setMetaAccounts(site, ME, ["1234567890"], { amounts: true }); expect(await stored()).toHaveLength(4); expect(Object.keys((await settings()).campaigns)).toEqual(["1234567890"]);
  });
  it("counts only the campaigns that somebody ticks, on the days before as well, until all count again", async () => {
    const OTHER = "120000000000000777"; ours().ran.push(ran("2026-12-22", "9", OTHER, "Another product"), ran("2026-12-21", "2", "120000000000000999", "Gone", { gone: true })); await connect(); await readAll();
    const all = await brief(), others = all.filter(([, name]) => name !== "spring-launch"); expect(others.map(([, name]) => name)).toEqual(["retargeting,-all", null, "another-product", "retargeting,-all"]); expect(await metaState("s1", ME)).toMatchObject({ every: true, rest: { days: 1 } }); expect((await metaState("s1", ME)).campaigns.map(({ name, chosen }) => [name, chosen])).toContainEqual(["Another product", true]);
    await setMetaAccounts(site, ME, ["1234567890"], { only: [SPRING, "5"] }); expect((await settings()).only).toEqual([SPRING]); expect(await metaState("s1", ME)).toMatchObject({ every: false, reading: true });
    // Neither the other one nor what belongs to no campaign is left, and a new campaign waits until somebody ticks it.
    ours().ran.push(ran("2026-12-22", "7", "120000000000000888", "Brand new")); await readAll(); expect(await brief()).toEqual(all.filter(([, name]) => name === "spring-launch")); expect((await metaState("s1", ME)).rest).toBeNull();
    expect((await metaState("s1", ME)).campaigns).toContainEqual({ id: "120000000000000888", name: "Brand new", account: "Acme", chosen: false }); expect((await metaState("s1")).campaigns).toEqual([]);
    // Whoever saves the accounts alone, or gives a new token, changes nothing about it.
    await setMetaAccounts(site, ME, ["1234567890"]); await connect(); expect((await settings()).only).toEqual([SPRING]);
    await expect(setMetaAccounts(site, ME, ["1234567890"], { only: ["5"] })).rejects.toThrow("Choose at least one campaign of the accounts that count, or let all of them count.");
    await setMetaAccounts(site, ME, ["1234567890"], { only: null }); await readAll(); expect(await brief()).toHaveLength(all.length + 1); expect((await settings()).only).toBeUndefined();
  });
  it("begins anew when somebody chooses other campaigns in the middle of it", async () => {
    ours().ran.push(ran("2026-12-22", "9", "120000000000000777", "Another product")); await connect(); await readAll(); await readMetaSoon("s1");
    let done = false; meta.instead.push(({ path }) => { if (path.endsWith("insights") && !done) { done = true; void setMetaAccounts(site, ME, ["1234567890"], { only: [SPRING] }); return { body: { data: [] }, after: 200 }; } return undefined; });
    const first = await readMeta(site, { now: NOW }); expect(first).toMatchObject({ reading: null, minutes: 0 }); await readAll(); expect(new Set((await stored()).map(row => row.number))).toEqual(new Set([SPRING]));
  });
  it("changes nothing at all when no ticked campaign belongs to an account that stays", async () => {
    const SECOND = "120000000000000002"; meta.accounts.set("99999", { name: "Second", currency: "SEK", zone: "UTC", ran: [ran("2026-12-21", "3", SECOND, "Second one")] }); meta.tokens.set(TOKEN, ["1234567890", "99999"]);
    await connect(); await setMetaAccounts(site, ME, ["1234567890", "99999"]); await readAll(); await setMetaAccounts(site, ME, ["1234567890", "99999"], { only: [SPRING] }); await readAll(); const was = [await stored(), await settings()]; expect(new Set((await stored()).map(row => row.number))).toEqual(new Set([SPRING]));
    // The first account goes, with its costs, and its campaign is the only one with a tick. Then nothing would be left that counts.
    await expect(setMetaAccounts(site, ME, ["99999"], { amounts: true, only: [SPRING] })).rejects.toThrow("Choose at least one campaign"); expect([await stored(), await settings()]).toEqual(was);
    await setMetaAccounts(site, ME, ["99999"], { amounts: true, only: [SPRING, SECOND] }); await readAll(); expect((await settings()).only).toEqual([SECOND]); expect(await brief()).toEqual([["2026-12-21", "second-one", 3]]);
  });
  it("saves nothing more once it was taken away, or got another token", async () => {
    await connect(); let done = false; meta.instead.push(({ path, params }) => { if (params.get("level") === "campaign" && !done) { done = true; void disconnectMeta(site); return { body: { data: [{ account_currency: "SEK", campaign_id: SPRING, campaign_name: "Spring launch", spend: "1", date_start: "2026-12-22", date_stop: "2026-12-22" }] }, after: 200 }; } return undefined; });
    expect(await readMeta(site, { now: NOW })).toMatchObject({ reading: null, minutes: 0, problem: null }); expect(await stored()).toEqual([]); expect(await sql("select 1 from frondsight.outside")).toEqual([]); expect(await why(readMetaSoon("s1"))).toBe("none"); expect(await readMeta(site)).toMatchObject({ problem: { why: "none" } });
  });
  it("deletes the token, and the amounts when somebody wants that, but nothing that came from elsewhere", async () => {
    const own = { from: "2026-10-01", to: "2026-10-01", channel: "Paid social", source: "facebook", campaign: "spring-launch", campaignId: SPRING, amount: 5 };
    await saveCosts("s1", [own, { ...own, from: "2026-12-21", to: "2026-12-21", campaign: "mine", campaignId: undefined }]); ours().ran.push(ran("2026-12-22", "9", "120000000000000999", "Gone", { gone: true })); await connect(); await readAll(); expect(await stored()).toHaveLength(7);
    expect(await disconnectMeta(site, { amounts: true })).toMatch(/^The token is deleted here\. The costs that came with it are deleted as well\./); expect(await brief()).toEqual([["2026-10-01", "spring-launch", 5], ["2026-12-21", "mine", 5]]);
    expect(await sql("select 1 from frondsight.outside")).toEqual([]); expect(await sql("select 1 from frondsight.chores")).toEqual([]); expect(await disconnectMeta(site)).toBe(META_SAID.none);
    await connect(); await readAll(); expect(await disconnectMeta(site)).toMatch(/The costs stay\./); expect(await stored()).toHaveLength(7);
  });
  it("outlives the person who made it, and not the site", async () => {
    await connect(); await sql("delete from frondsight.members"); expect(await readAll()).toMatchObject({ problem: null }); await sql("delete from frondsight.sites"); expect(await sql("select 1 from frondsight.outside")).toEqual([]);
  });
  it("says that a token cannot be read any more after the secret of the install changed", async () => {
    await connect(); await sql("update frondsight.outside set secret_enc = 'broken'"); expect(await readAll()).toMatchObject({ problem: "lost" }); expect((await metaState("s1")).problem?.why).toBe("lost");
  });
  it("sees an account that the user of the token got later, and when a token will end", async () => {
    await connectMeta(site, jo, ` ${TOKEN}\n`, { days: 60, now: NOW }); expect((await metaState("s1")).until).toEqual(new Date("2027-02-21T03:30:00Z")); await readAll();
    meta.accounts.set("99999", { name: "jo@example.com", currency: "NOK", zone: "Nowhere/Land", ran: [] }); meta.tokens.set(TOKEN, ["1234567890", "99999"]); await readAll();
    expect((await metaState("s1", ME)).accounts).toMatchObject([{ id: "1234567890", chosen: true }, { id: "99999", name: "Account 99999", currency: "NOK", zone: "UTC", chosen: false }]);
  });
  it("reads in the night, after the day is over where the account is", () => {
    for (const [zone, id] of [["Europe/Stockholm", "s1"], ["America/Los_Angeles", "another"], ["Asia/Kolkata", "x"], ["UTC", "s1"]] as const) {
      const next = nextNight(NOW, zone, id), hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit" }).format(next)); expect(next.getTime()).toBeGreaterThan(NOW.getTime()); expect(next.getTime() - NOW.getTime()).toBeLessThan(27 * 3_600_000); expect(hour).toBeGreaterThanOrEqual(3); expect(hour).toBeLessThan(6);
    }
    expect(new Set(Array.from({ length: 50 }, (_, i) => nextNight(NOW, "UTC", `site-${i}`).getTime())).size).toBeGreaterThan(20);
  });
});
