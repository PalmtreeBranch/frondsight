import { randomUUID } from "node:crypto";
import { Agent, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openChats } from "./chat-services.ts";
import { admin, from, hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { POST as openE } from "../app/api/e/route.ts";
import { POST as openErase } from "../app/api/v1/erase/route.ts";
import { POST as openEvents } from "../app/api/v1/events/route.ts";
import { POST as openIdentify } from "../app/api/v1/identify/route.ts";
import { POST as openLeads } from "../app/api/v1/leads/route.ts";
import { GET as openReport } from "../app/api/v1/reports/[name]/route.ts";
import { POST as openSpend } from "../app/api/v1/spend/route.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { evaluateAlerts, listRules, waitingRules } from "../lib/alerts/rules.ts";
import { sendWeeklyIfDue, weeklyMessage } from "../lib/alerts/weekly.ts";
import { createKey } from "../lib/auth/keys.ts";
import { gapsIn, gapText, whatIsMissing } from "../lib/usage/gaps.ts";
import { EVENT_BYTES, countUsage, firstOfAll, overPlan, refusal, storing, tally, usageOf, written, type From } from "../lib/usage/meter.ts";
import { pool, tx, type Queryable } from "../lib/core/db.ts";
import { Busy } from "../lib/core/gate.ts";
import type { Outside } from "../lib/core/outside.ts";
import { rememberPeers } from "../lib/core/peer.ts";
import { encrypt } from "../lib/core/secret.ts";
import type { Site } from "../lib/core/sites.ts";
import { dropEvents, insertEvent, tooOld, type StoredEvent } from "../lib/ingest/event.ts";
import { Touches, touchAccount, touchUser } from "../lib/ingest/identity.ts";
import { inLine } from "../lib/ingest/lines.ts";
import { dropLeads, recordLeads, saveLead } from "../lib/ingest/leads.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { dropSubscriptions, saveSubscription, type Subscription } from "../lib/ingest/subscriptions.ts";
import { resolveRange } from "../lib/query/range.ts";
import { reportByName, reports } from "../lib/reports/registry.ts";
import { saveCosts } from "../lib/ads/save.ts";
import { parseSpend, saveSpend } from "../lib/spend.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

/** What a route leaves for after its answer. Next waits for it before it stops. */
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", () => ({ after: (run: () => unknown) => { later.push(run); } }));
vi.mock("../lib/ads/save.ts", async load => { const real = await load<typeof import("../lib/ads/save.ts")>(); return { ...real, saveCosts: vi.fn(real.saveCosts) }; });

let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };
beforeEach(async () => { await written(true); await reset(); service(); later.length = 0; });
afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); });
afterAll(stop);

const now = new Date(), month = now.toISOString().slice(0, 7), M = 1_000_000;
/** A row of `usage`, such as one that another process wrote. */
const used = (workspace: string, day: Date, amount: Record<string, number>) => insert("usage", { workspace_id: workspace, day: day.toISOString().slice(0, 10), ...amount });
/** Another process wrote something, and this one has forgotten what it knew. */
const forgetRooms = () => (globalThis as any).__frondsightMeter.seen.clear();
/** Waits for something that comes sooner or later, on a busy computer too. */
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
/** How many questions stand before a lock. */
const blocked = async () => (await sql("select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"))[0].n;
const at = (iso: string) => new Date(iso), gapOn = (days: number, refused: number) => ({ day: inDays(days).toISOString().slice(0, 10), refused, slowed: 0 });
/** The next Monday at ten in the morning in Stockholm, or at nine in winter. */
const at8 = () => { const day = new Date(); day.setUTCHours(8, 0, 0, 0); while (day.getUTCDay() !== 1) day.setUTCDate(day.getUTCDate() + 1); return day; };
const event = (over: Partial<StoredEvent> = {}): StoredEvent => ({ siteId: "s1", ts: now, name: "order", source: "server", accountId: "acme", ...over });

describe("counting", () => {
  it("adds up in memory and writes it together", async () => {
    const workspace = await workspaceIn("active"), other = await workspaceIn("active"), asked = vi.spyOn(pool(), "query");
    for (let i = 0; i < 100; i++) countUsage(workspace, now, { events: 1, browser: 1, bytes: 50, browserBytes: 50 });
    countUsage(other, now, { refused: 3 }); countUsage(other, inDays(-45), { slowed: 2 });
    expect(asked).not.toHaveBeenCalled();
    await written(); expect(asked).toHaveBeenCalledTimes(1); asked.mockRestore();
    expect(await usageOf(workspace)).toMatchObject({ month, events: 100, browser: 100, bytes: 5_000, browserBytes: 5_000, refused: 0 }); expect(await usageOf(other)).toMatchObject({ events: 0, refused: 3 });
    countUsage(workspace, now, { events: 1 }); await written(true); expect(await usageOf(workspace)).toMatchObject({ events: 101 });
    expect(await sql("select slowed from frondsight.usage where slowed > 0")).toEqual([{ slowed: 2 }]);
  });
  it("is written at once where the host puts the process to sleep after each answer", async () => {
    const workspace = await workspaceIn("active"), took = async () => { countUsage(workspace, now, { events: 1 }); const began = performance.now(); await written(); return performance.now() - began; };
    vi.stubEnv("VERCEL", "1"); try { expect(await took()).toBeLessThan(1_500); expect(await usageOf(workspace)).toMatchObject({ events: 1 }); } finally { vi.unstubAllEnvs(); }
    const meter = (globalThis as any).__frondsightMeter; countUsage(workspace, now, { events: 1 }); const stored = written(); expect(meter.timer._idleTimeout).toBeGreaterThan(1_000); await written(true); await stored;
  });
  it("goes by the day in UTC", async () => {
    const workspace = await workspaceIn("open");
    countUsage(workspace, new Date("2026-12-31T23:59:59.999Z"), { events: 1 }); countUsage(workspace, new Date("2027-01-01T00:00:00+01:00"), { events: 1 }); countUsage(workspace, new Date("2027-01-01T00:00:00Z"), { events: 1 });
    await written(true); expect(await sql("select day, events from frondsight.usage order by day")).toEqual([{ day: "2026-12-31", events: 2 }, { day: "2027-01-01", events: 1 }]);
  });
  it("loses nothing while the database is away, and lets nobody wait who counted nothing", async () => {
    const workspace = await workspaceIn("active"), said = vi.spyOn(console, "error").mockImplementation(() => {});
    await sql("alter table frondsight.usage rename to away");
    try {
      countUsage(workspace, now, { events: 2 });
      const stored = written(); await until(() => expect(said).toHaveBeenCalledTimes(1));
      countUsage(workspace, now, { events: 3 }); await sql("alter table frondsight.away rename to usage");
      await stored; expect(await usageOf(workspace)).toMatchObject({ events: 5 });
    } finally { await sql("alter table if exists frondsight.away rename to usage"); }
    await written(); expect(said.mock.calls.join()).toContain("could not be written down yet");
  }, 15_000);
  it("lets nobody wait for longer than a minute, and still loses nothing", async () => {
    const workspace = await workspaceIn("active"), meter = (globalThis as any).__frondsightMeter; vi.spyOn(console, "error").mockImplementation(() => {});
    await sql("alter table frondsight.usage rename to away");
    try {
      countUsage(workspace, now, { events: 2 }); let over = false; const stored = written(true).then(() => { over = true; });
      await until(() => expect(meter.failing).toBeDefined()); expect(over).toBe(false); meter.failing -= 61_000; await stored;
      // It ended without them, and nobody holds the process for them any longer.
      expect(meter.timer.hasRef()).toBe(false); await sql("alter table frondsight.away rename to usage");
    } finally { await sql("alter table if exists frondsight.away rename to usage"); }
    await written(true); expect(await usageOf(workspace)).toMatchObject({ events: 2 }); expect(meter.failing).toBeUndefined();
  }, 15_000);
  it("is not held up for everybody by a count that is no number", async () => {
    const workspace = await workspaceIn("active"); countUsage(workspace, now, { events: 1, bytes: NaN }); countUsage(workspace, now, { events: undefined, bytes: 5 });
    await written(true); expect(await usageOf(workspace)).toMatchObject({ events: 1, bytes: 5 });
  });
  it("keeps a process that ends alive until everything is written, also what came in during a write", async () => {
    const workspace = await workspaceIn("active"), meter = (globalThis as any).__frondsightMeter; let all: Promise<void> | undefined;
    await tx(async db => {
      await db.query("lock table frondsight.usage in exclusive mode"); countUsage(workspace, now, { events: 1 }); expect(meter.timer.hasRef()).toBe(false);
      await until(() => expect(meter.writing).toBeDefined()); countUsage(workspace, now, { events: 1 }); all = written();
    });
    await until(() => expect(meter.writing).toBeUndefined()); expect(meter.timer.hasRef()).toBe(true); await all; expect((await usageOf(workspace)).events).toBe(2);
  });
  it("is not stopped by a workspace that is gone", async () => {
    const workspace = await workspaceIn("active"), gone = await workspaceIn("active");
    countUsage(gone, now, { events: 1 }); countUsage(workspace, now, { events: 1 }); await sql("delete from frondsight.workspaces where id = $1", [gone]);
    await written(true); expect(await sql("select workspace_id, events from frondsight.usage")).toEqual([{ workspace_id: workspace, events: 1 }]);
  });
  it("costs an install of one's own nothing", async () => {
    off(); off = () => {}; await makeSite(); const asked = vi.spyOn(pool(), "query"), site = { id: "s1", workspace_id: "w" };
    countUsage("w", now, { events: 1 }); await written(); expect(await refusal(site, "browser")).toBeUndefined(); expect(asked).not.toHaveBeenCalled(); asked.mockRestore();
    await storing(site, async db => { await insertEvent(db, event()); tally(db, now, { events: 1 }); expect(await dropEvents(db, "site_id = $1", ["s1"])).toBe(1); }); await written();
    expect(await sql("select * from frondsight.usage")).toEqual([]);
  });
});

describe("a transaction that stores", () => {
  let workspace: string, site: Site;
  beforeEach(async () => { workspace = await workspaceIn("active"); site = await makeSite("s1", { workspace_id: workspace }); });
  const counted = async () => { await written(true); return (await usageOf(workspace)).events; };

  it("counts once it has gone through, and nothing when it fails", async () => {
    await storing(site, async db => { await insertEvent(db, event()); await written(true); expect((await usageOf(workspace)).events).toBe(0); }); expect(await counted()).toBe(1);
    await expect(storing(site, async db => { await insertEvent(db, event()); throw new Error("no"); })).rejects.toThrow("no"); expect(await counted()).toBe(1); await expectCounted(workspace);
  });
  it("counts once when it is run again after a deadlock", async () => {
    let tries = 0;
    await storing(site, async db => { await insertEvent(db, event()); if (!tries++) throw Object.assign(new Error("deadlock detected"), { code: "40P01" }); }); expect(tries).toBe(2);
    expect(await counted()).toBe(1); await expectCounted(workspace);
  });
  it("lets those that write many rows of a site take turns, so no two of them wait for each other in a circle", async () => {
    const met = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], touch = (db: Queryable, id: string) => touchAccount(db, "s1", { id, trusted: true });
    let runs = 0;
    // A page of a database and a page of Stripe, which come upon the same two accounts from both ends.
    const page = (mine: number, ids: [string, string]) => storing(site, async db => { runs++; await touch(db, ids[0]); met[mine].resolve(); await Promise.race([met[1 - mine].promise, new Promise(resolve => setTimeout(resolve, 300))]); await touch(db, ids[1]); }, { together: true });
    await Promise.all([page(0, ["acme", "globex"]), page(1, ["globex", "acme"])]); expect(runs).toBe(2);
    // Another site does not wait for it.
    const other = await makeSite("s2", { workspace_id: workspace }); await storing(site, () => storing(other, db => touchAccount(db, "s2", { id: "acme", trusted: true }), { together: true }), { together: true });
  });
  it("counts what is new, and not what was there or only changed", async () => {
    const pay = (over: Partial<StoredEvent> = {}, replace = true) => storing(site, db => insertEvent(db, event({ name: "payment", revenue: 10, dedupe: "st:1", ...over }), replace));
    expect(await pay()).toBe(true); expect(await pay({}, false)).toBe(false); expect(await pay()).toBe(false); expect(await pay({ props: { plan: "a much longer name than before" } })).toBe(true); await expectCounted(workspace);
    // It turns out to have happened in another month.
    expect(await pay({ ts: inDays(-32) })).toBe(true); expect(await expectCounted(workspace)).toMatchObject({ events: 0, bytes: 0 }); expect(await sql("select sum(events) as events from frondsight.usage")).toEqual([{ events: 1 }]);
  });
  it("counts something once that two write at the same moment", async () => {
    // The first one has written it and is not done yet. So the second one waits, and then comes upon something that was not there when it began.
    const both = async (first: (db: Queryable) => Promise<unknown>, second: typeof first) => {
      const wrote = Promise.withResolvers<void>(), go = Promise.withResolvers<void>(), one = storing(site, async db => { await first(db); wrote.resolve(); await go.promise; }); await wrote.promise; const two = storing(site, second);
      await vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(1)); go.resolve(); await Promise.all([one, two]);
    };
    await both(db => touchAccount(db, "s1", { id: "acme", trusted: true }), db => touchAccount(db, "s1", { id: "acme", trusted: true, first: new Date() })); expect((await sql("select first_seen_at is not null as seen from frondsight.accounts"))).toEqual([{ seen: true }]); await expectCounted(workspace);
    const pay = (revenue: number) => (db: Queryable) => insertEvent(db, event({ name: "payment", revenue, dedupe: "st:1" }), true); await both(pay(10), pay(20)); expect((await sql("select revenue::float8 as revenue from frondsight.events"))).toEqual([{ revenue: 20 }]); expect(await expectCounted(workspace)).toMatchObject({ events: 1 });
  });
  it("takes off what is written anew, in the same transaction", async () => {
    await storing(site, async db => { for (let i = 0; i < 5; i++) await insertEvent(db, event({ dedupe: `y:${i}`, props: { i } })); }); await expectCounted(workspace);
    // One less than before, and a crash right after the commit would change nothing about it.
    await storing(site, async db => { expect(await dropEvents(db, "site_id = $1", ["s1"])).toBe(5); for (let i = 0; i < 4; i++) await insertEvent(db, event({ dedupe: `y:${i}` })); });
    expect((await usageOf(workspace)).events).toBe(4); await expectCounted(workspace);
    await expect(storing(site, async db => { await dropEvents(db, "site_id = $1", ["s1"]); throw new Error("no"); })).rejects.toThrow("no"); expect(await counted()).toBe(4);
    // Somebody asked for it to be erased. That it was taken in stays true.
    await tx(db => dropEvents(db, "site_id = $1", ["s1"])); expect(await counted()).toBe(4);
  });
  it("writes the counts of a large read together with its rows", async () => {
    const read = (more: { together?: boolean }, fail = false) => storing(site, async db => { for (let i = 0; i < 3; i++) await insertEvent(db, event({ ts: inDays(-i * 40) })); if (fail) throw new Error("no"); }, more), stored = async () => (await sql("select coalesce(sum(events), 0) as events from frondsight.usage"))[0].events;
    await refusal(site, "key"); await read({ together: true }); expect(await stored()).toBe(3); await expect(read({ together: true }, true)).rejects.toThrow("no"); expect(await stored()).toBe(3);
    await read({}); expect(await stored()).toBe(3); await expectCounted(workspace); expect(await stored()).toBe(6);
  });
  it("counts whatever comes in, by every way there is", async () => {
    const hit = (more: object = {}, headers = from()) => recordBrowserHit(site, { n: "$pageview", u: "https://acme.com/pricing", ...more }, headers), stamp = (id: string) => ({ k: `${id}-0000-0000` });
    await hit(stamp("a")); await hit(stamp("a")); await hit({ n: "$ping" }); await hit({ n: "Plan chosen", p: { plan: "pro" }, uid: "u1", aid: "acme" }); await hit({ n: "$identify", uid: "u1", aid: "acme", p: { plan: "pro" } });
    await hit({ n: "lead", p: { kind: "Demo" } }); await hit({ n: "lead", p: { kind: "Demo" } }); await hit({}, from("9.9.9.9", "Googlebot/2.1"));
    const browser = await expectCounted(workspace); expect(browser).toMatchObject({ events: 3 + 0, browser: 3 }); expect(browser.browserBytes).toBe(browser.bytes);

    const sent = { event: "order", accountId: "acme", id: 7, revenue: 5 };
    expect(await recordServerEvents(site, [sent, sent, { event: "login", userId: "u2", accountId: "other" }, { event: "$no" }, { event: "lead", accountId: "acme", props: { kind: "Call" }, id: "l1" }])).toMatchObject({ accepted: 3, duplicates: 1 });
    await recordIdentify(site, { accountId: "acme", accountProps: { plan: "enterprise", seats: 12 }, userId: "u1", userProps: { role: "owner" } }); await recordIdentify(site, { accountId: "acme", accountProps: { plan: "a" } });
    await recordLeads(site, [{ id: 1, kind: "Demo", props: { size: 10 } }, { id: 1, status: "won", accountId: "acme" }, { id: "l1", status: "lost" }]);
    const all = await expectCounted(workspace); expect(all).toMatchObject({ browser: 3, events: 3 + 3 + 1 }); expect(all.browserBytes).toBe(browser.browserBytes);
  });
  it("takes up room for an account and for a person: all of a new one, and then by what it grew or shrank", async () => {
    const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000), room = async (run: (db: Queryable) => Promise<unknown>) => { const { bytes } = await usageOf(workspace); await storing(site, run); await written(true); return (await usageOf(workspace)).bytes - bytes; };
    const account = (over: object = {}) => room(db => touchAccount(db, "s1", { id: "acme", trusted: true, first: now, last: now, ...over })), user = (over: object = {}) => room(db => touchUser(db, "s1", { id: "u1", accountId: "acme", trusted: true, first: now, ...over }));
    // 100 for the row, then its texts: acme, {"plan": "pro"} and {plan}.
    expect(await account({ props: { plan: "pro" } })).toBe(125); expect(await account({ props: { plan: "pro" } })).toBe(0);
    // It is written again, because it was active later, but takes up no more room.
    expect(await account({ last: later(5) })).toBe(0); expect((await sql("select last_seen_at from frondsight.accounts"))[0].last_seen_at).toEqual(later(5));
    expect(await account({ props: { note: "x".repeat(1_000) } })).toBe(1_000 + '"note": "", '.length + "note,".length); expect(await account({ props: { note: "x" } })).toBe(-999);
    expect(await user()).toBe(100 + "u1acme{}".length); expect(await user({ last: later(5) })).toBe(0); expect(await user({ props: { name: "å" } })).toBe('"name": "å"'.length + 1);
    const touches = new Touches(); touches.add("acme", "u1", later(6)); touches.add("other", "u2", later(6)); expect(await room(db => touches.save(db, "s1"))).toBe(100 + "other{}{}".length + 100 + "u2other{}".length); await expectCounted(workspace);
  });
  it("takes up room for costs, and none for costs that are sent again", async () => {
    const save = async (...rows: object[]) => { await saveSpend("s1", rows.map(row => parseSpend({ date: "2026-12-01", channel: "Paid search", amount: 5, ...row }, site))); await written(true); return (await usageOf(workspace)).bytes; };
    const there = async () => (await sql("select coalesce(sum(100 + octet_length(concat(auto_channel, utm_source, title, campaign_id, external_id))), 0) as bytes from frondsight.spend"))[0].bytes;
    const first = await save({ campaign: "Spring" }, { campaign: "Summer", campaignId: "17" }, { id: "mine" }); expect(first).toBe(300 + "Paid search".length * 3 + "SpringSummer17api:mine".length); expect(await there()).toBe(first);
    expect(await save({ campaign: "Spring", amount: 9 }, { campaign: "Summer", campaignId: "17" }, { id: "mine", campaign: "Autumn" })).toBe(first + "Autumn".length); expect(await save({ id: "mine", campaign: "A" })).toBe(await there()); expect(await usageOf(workspace)).toMatchObject({ events: 0, browserBytes: 0 });
  });
  it("counts a lead once, whatever becomes of it", async () => {
    const lead = { id: "y:x:Leads:1", source: "sync" as const, at: now, kind: "Demo", status: null, path: null, props: {}, userId: null, accountId: null, visit: null, attribution: null };
    await storing(site, db => saveLead(db, site, lead, now)); await storing(site, db => saveLead(db, site, { ...lead, status: "won", accountId: "acme", props: { size: "large" } }, now)); expect(await expectCounted(workspace)).toMatchObject({ events: 1 });
    await storing(site, async db => { expect(await dropLeads(db, "s1", ["y:x:"])).toBe(1); }); expect(await expectCounted(workspace)).toMatchObject({ events: 0 });
  });
  it("counts what is told of a subscription, and only the difference when its story changes", async () => {
    const sub: Subscription = { id: "sub_1", source: "stripe", accountId: "acme", customerId: "cus_1", plan: "Pro", status: "active", currency: "EUR", monthly: 50, startedAt: now, props: { interval: "month" } }, save = (over: Partial<Subscription> = {}, at = now) => storing(site, db => saveSubscription(db, "s1", { ...sub, ...over }, at));
    await save(); const first = await expectCounted(workspace); expect(first.events).toBeGreaterThan(0); await save(); expect(await expectCounted(workspace)).toEqual(first);
    await save({ monthly: 80, plan: "Business" }, new Date(now.getTime() + 1)); await expectCounted(workspace); await save({ status: "ended", endedAt: new Date(now.getTime() + 2) }, new Date(now.getTime() + 2)); await expectCounted(workspace);
    await storing(site, db => dropSubscriptions(db, "s1", ["sub_1"])); expect(await expectCounted(workspace)).toMatchObject({ events: 0 });
  });
});

describe("a month that is full", () => {
  const at = (days: number) => inDays(days), site = (workspace_id: string) => ({ id: "s1", workspace_id });
  const refused = async (workspace: string, kind: Parameters<typeof refusal>[1], day?: Date) => (await refusal(site(workspace), kind, day))?.reason;

  it("stops at the ceiling, and knows it at once from what it took in itself", async () => {
    const workspace = await workspaceIn("active"); await used(workspace, now, { events: 1.5 * M - 2, browser: 0, bytes: 100 });
    expect(await refused(workspace, "browser")).toBeUndefined(); countUsage(workspace, now, { events: 1 }); expect(await refused(workspace, "browser")).toBeUndefined(); countUsage(workspace, now, { events: 1 });
    expect(await refused(workspace, "browser")).toBe("full"); expect(await refused(workspace, "key")).toBe("full"); expect(await refused(workspace, "database")).toBe("full");
    // Payments get some room beyond it.
    expect(await refused(workspace, "payments")).toBeUndefined(); countUsage(workspace, now, { events: 10_000 }); expect(await refused(workspace, "payments")).toBe("full");
    // Every other month has room of its own, and nobody else is concerned.
    expect(await refused(workspace, "browser", at(-32))).toBeUndefined(); expect(await refused(await workspaceIn("active"), "browser")).toBeUndefined();
  });
  it("knows at once what a large read took in, or gave back", async () => {
    const workspace = await workspaceIn("active"), here = await makeSite("s1", { workspace_id: workspace }); await used(workspace, now, { events: 1.5 * M - 2 }); expect(await refused(workspace, "database")).toBeUndefined();
    await storing(here, async db => { for (let i = 0; i < 2; i++) await insertEvent(db, event()); }, { together: true }); expect(await refused(workspace, "database")).toBe("full");
    await storing(here, db => dropEvents(db, "site_id = $1", ["s1"])); expect(await refused(workspace, "database")).toBeUndefined();
  });
  it("is not full for what comes with a key when it was the script that filled it", async () => {
    const workspace = await workspaceIn("active"); await used(workspace, now, { events: 1.6 * M, browser: 1.5 * M, bytes: 0 });
    expect(await refused(workspace, "browser")).toBe("full"); for (const kind of ["key", "database", "payments"] as const) expect(await refused(workspace, kind)).toBeUndefined();
  });
  it("is full with a few events that are far too large, too", async () => {
    const workspace = await workspaceIn("active"), most = 1.5 * M * EVENT_BYTES; await used(workspace, now, { events: 10, browser: 5, bytes: most, browser_bytes: 1_000 });
    expect(await refused(workspace, "browser")).toBe("full"); expect(await refused(workspace, "key")).toBeUndefined(); countUsage(workspace, now, { bytes: 1_000 }); expect(await refused(workspace, "key")).toBe("full");
    const why = async (from: From) => (await refusal(site(workspace), from))!.text, size = /^This workspace has taken in far more data than its plan has room for, which is 2 kB for each event, so nothing more is taken in until 1 \w+\. An admin can choose a larger plan\.$/, number = /^This workspace has taken in far more than its plan holds, so nothing more is taken in until 1 \w+\. An admin can choose a larger plan\.$/;
    expect(await why("browser")).toMatch(size); countUsage(workspace, now, { events: 1.5 * M, browser: 1.5 * M }); expect(await why("browser")).toMatch(number); expect(await why("key")).toMatch(size);
  });
  it("has one room for everything from before the workspace was made", async () => {
    const workspace = await workspaceIn("trial"); await used(workspace, at(-100), { events: 600_000 }); await used(workspace, at(-800), { events: 399_999 });
    expect(await refused(workspace, "database", at(-400))).toBeUndefined(); countUsage(workspace, at(-30), { events: 1 }); for (const days of [-5, -40, -2_000]) expect(await refused(workspace, "database", at(days))).toBe("full");
    expect(await refused(workspace, "database")).toBeUndefined(); expect((await refusal(site(workspace), "database", at(-400)))!.text).toBe("The trial of this workspace has no more room for events from before it was made. An admin can choose a plan.");
  });
  it("lets a first purchase shut out nothing that the trial let in", async () => {
    const workspace = await workspaceIn("active", { trial_ends_at: now }, { plan: "starter", events: 100_000 }); await used(workspace, now, { events: 900_000 }); expect(await refused(workspace, "key")).toBeUndefined();
    await sql("update frondsight.workspaces set trial_ends_at = $1", [at(-32)]); forgetRooms(); expect(await refused(workspace, "key")).toBe("full");
  });
  it("says what to do, in words for the plan", async () => {
    const text = async (workspace: string, day?: Date) => (await refusal(site(workspace), "key", day))!.text, trial = await workspaceIn("trial"), scale = await workspaceIn("active", {}, { plan: "scale", events: M });
    await used(trial, now, { events: M }); await used(scale, now, { events: 3 * M }); await used(scale, at(-31), { events: 3 * M });
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    expect(await text(trial)).toBe(`This workspace has taken in far more than its trial holds, so nothing more is taken in until ${next}. An admin can choose a plan.`);
    expect(await text(scale, at(-31))).toBe(`This workspace has taken in far more than its plan holds, so nothing more is taken in for ${at(-31).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}. Write to support@example.com for a larger one.`);
    expect((await refusal(site(await workspaceIn("suspended")), "key"))!.text).toBe("This workspace is suspended, so nothing is taken in. Write to support@example.com to sort it out.");
  });
  it("asks the database once for many, and never again within a few seconds", async () => {
    const workspace = await workspaceIn("active"); await refused(workspace, "key"); forgetRooms();
    const asked = vi.spyOn(pool(), "query"); await Promise.all(Array.from({ length: 50 }, () => refused(workspace, "browser"))); expect(asked).toHaveBeenCalledTimes(1); await refused(workspace, "key"); expect(asked).toHaveBeenCalledTimes(1);
  });
  it("asks once for either part of the month in which the workspace was made", async () => {
    const workspace = await workspaceIn("active", { created_at: new Date("2026-12-10T15:00:00Z") }), many = (day: string) => Array.from({ length: 20 }, () => refused(workspace, "key", new Date(day))); await refused(workspace, "key", at(-400)); forgetRooms();
    const asked = vi.spyOn(pool(), "query"); await Promise.all([...many("2026-12-12"), ...many("2026-12-09")]); expect(asked).toHaveBeenCalledTimes(2);
  });
  it("tells the two parts of the month in which the workspace was made apart", async () => {
    const workspace = await workspaceIn("trial", { created_at: new Date("2026-12-10T15:00:00Z"), trial_ends_at: inDays(400) }); await used(workspace, new Date("2026-12-09"), { events: M });
    const day = (text: string) => refused(workspace, "key", new Date(text)); expect(await Promise.all([day("2026-12-09T23:00:00Z"), day("2026-12-10T00:00:00Z"), day("2026-12-31T23:00:00Z"), day("2026-11-01T00:00:00Z")])).toEqual(["full", undefined, undefined, "full"]);
  });
  it("begins anew with the first moment of the next month in UTC, whatever was known a moment before", async () => {
    const workspace = await workspaceIn("active", { created_at: new Date("2026-10-05T12:00:00Z") }), here = await makeSite("s1", { workspace_id: workspace, timezone: "Pacific/Auckland" }); await used(workspace, new Date("2026-12-03"), { events: 1.5 * M });
    const view = (iso: string, ip: string) => recordBrowserHit(here, { s: "s1", n: "$pageview", u: "https://acme.com/" }, from(ip), new Date(iso)), days = () => sql("select day, events, refused from frondsight.usage order by day");
    // In Auckland it has been January for hours, and in New York it stays December for hours. Neither matters.
    await view("2026-12-31T12:00:00+00:00", "1.1.1.1"); await view("2026-12-31T23:59:59.999Z", "1.1.1.2"); await view("2027-01-01T00:00:00.000Z", "1.1.1.2"); await view("2026-12-31T19:00:01-05:00", "1.1.1.3"); await view("2027-01-01T00:59:59+01:00", "1.1.1.4");
    await written(true); expect(await days()).toEqual([{ day: "2026-12-03", events: 1.5 * M, refused: 0 }, { day: "2026-12-31", events: 0, refused: 3 }, { day: "2027-01-01", events: 2, refused: 0 }]);
    expect(await usageOf(workspace, new Date("2026-12-31T23:59:59.999Z"))).toMatchObject({ month: "2026-12", events: 1.5 * M, refused: 3 }); expect(await usageOf(workspace, new Date("2027-01-01T00:00:00Z"))).toMatchObject({ month: "2027-01", events: 2, refused: 0 });
    // What comes late still belongs to the month in which it happened, and so does what comes a little too early.
    const { accepted, errors } = await recordServerEvents(here, ["2026-12-30T10:00:00Z", "2026-11-30T23:59:59.999Z", "2027-01-01T00:04:00Z"].map(timestamp => ({ event: "order", accountId: "acme", timestamp })), new Date("2026-12-31T23:58:00Z"));
    expect([accepted, errors.map(error => [error.index, error.message])]).toEqual([2, [[0, expect.stringContaining("nothing more is taken in")]]]); await written(true); expect(await usageOf(workspace, new Date("2027-01-01"))).toMatchObject({ events: 3 }); expect(await usageOf(workspace, new Date("2026-11-01"))).toMatchObject({ events: 1 });
  });
  it("knows when a month goes on beyond its plan", async () => {
    const over = async (events: number, bytes = 0, more: Record<string, unknown> = {}, day = now) => { const workspace = await workspaceIn("active", more); await used(workspace, day, { events, bytes }); return overPlan(site(workspace), day); }, half = M / 2;
    expect([await over(half - 1), await over(half), await over(3, half * EVENT_BYTES - 1), await over(3, half * EVENT_BYTES)]).toEqual([false, true, false, true]);
    // What was there before the workspace was made uses up no month. And whoever pays in the middle of a month does not start it beyond the plan because of the trial.
    expect([await over(half, 0, {}, at(-50)), await over(half, 0, { trial_ends_at: now }), await over(M, 0, { trial_ends_at: now })]).toEqual([false, false, true]);
    expect(await overPlan(site(await workspaceIn("open")))).toBe(false); off(); off = () => {}; expect(await overPlan(site("w"))).toBe(false);
  });
  it("is forgotten when the plan changes", async () => {
    const workspace = await workspaceIn("active", {}, { plan: "starter", events: 100_000 }); await used(workspace, now, { events: 300_000 }); expect(await refused(workspace, "key")).toBe("full");
    await sql("update frondsight.billing set plan = 'growth', events = 500000"); forgetStanding(workspace); expect(await refused(workspace, "key")).toBeUndefined();
  });
});

describe("the lines in front of what comes with a key", () => {
  const site = (workspace_id: string) => ({ workspace_id }), ok = () => new Response("ok");
  /** Work that ends when it is told to. */
  const slow = (site: { workspace_id: string }, line: "short" | "long" = "short") => { let end = () => {}, runs = false; const answer = inLine(line, site, () => { runs = true; return new Promise(resolve => { end = () => resolve(ok()); }); }); return { answer, end: () => end(), get runs() { return runs; } }; };

  it("lets three of one customer through, and others past the rest", async () => {
    const first = Array.from({ length: 5 }, () => slow(site("a"))), other = slow(site("b")); expect([...first.map(one => one.runs), other.runs]).toEqual([true, true, true, false, false, true]);
    first[0].end(); await first[0].answer; expect(first[3].runs).toBe(true); expect(first[4].runs).toBe(false);
    first[1].end(); await first[1].answer; for (const one of [...first, other]) one.end(); expect((await Promise.all([...first, other].map(one => one.answer))).every(answer => answer.status === 200)).toBe(true);
  });
  it("tells who finds it full to come again later", async () => {
    const all = Array.from({ length: 22 }, () => slow(site("a"), "long")), answer = await all[21].answer; expect([answer.status, answer.headers.get("retry-after")]).toEqual([503, "5"]); expect(await answer.json()).toEqual({ error: "There is a lot going on right now. Try again in a few seconds." });
    for (const one of all.slice(0, 21)) { one.end(); await one.answer; }
  });
  it("passes an error on, and frees the place", async () => {
    for (let i = 0; i < 4; i++) await expect(inLine("long", site("a"), async () => { throw new Error("broken"); })).rejects.toThrow("broken"); expect((await inLine("long", site("a"), async () => ok())).status).toBe(200);
  });
  it("does not stand on an install of one's own", async () => {
    off(); off = () => {}; const all = Array.from({ length: 10 }, () => slow(site("a"), "long")); expect(all.every(one => one.runs)).toBe(true); for (const one of all) { one.end(); await one.answer; }
  });
});

describe("the script at the door of a hosted install", () => {
  const post = async (hit: object, headers = from()) => { const answer = await openE(new Request("http://localhost/api/e", { method: "POST", headers, body: JSON.stringify(hit) })); return `${answer.status} ${answer.headers.get("x-frondsight")}`; };
  const view = (more: object = {}) => ({ s: "s1", n: "$pageview", u: "https://acme.com/", k: randomUUID(), ...more }), ip = (n: number, ua?: string) => from(`10.${n >> 16}.${(n >> 8) & 255}.${n & 255}`, ua);
  const stored = async () => (await sql("select (select count(*) from frondsight.events) as events, (select count(*) from frondsight.sessions) as visits"))[0];
  const seen = async (workspace: string) => { await written(true); return (await sql("select coalesce(sum(events), 0) as events, coalesce(sum(refused), 0) as refused, coalesce(sum(slowed), 0) as slowed from frondsight.usage where workspace_id = $1", [workspace]))[0]; };
  const open = async (...args: Parameters<typeof workspaceIn>) => { const workspace = await workspaceIn(...args); await makeSite("s1", { workspace_id: workspace, hostnames: ["acme.com"] }); return workspace; };
  /** Everything that writes a visit has to wait until `run` is over. */
  const held = (run: () => Promise<void>) => tx(async db => { await db.query("lock table frondsight.events, frondsight.sessions in exclusive mode"); await run(); });

  it("takes a page view, counts it, and leaves it to Next to wait until that is written", async () => {
    const workspace = await open("active"); expect(await post(view())).toBe("202 ok"); expect(later).toHaveLength(1); expect(await sql("select * from frondsight.usage")).toEqual([]);
    await later[0](); expect(await sql("select events, browser from frondsight.usage")).toEqual([{ events: 1, browser: 1 }]); await expectCounted(workspace);
    off(); off = () => {}; expect(await post(view())).toBe("202 ok"); expect(later).toHaveLength(1);
  });
  it("has Next wait once for all that is written together, and for what comes while that is written", async () => {
    const workspace = await open("active"); for (let i = 0; i < 5; i++) await post(view(), ip(i)); expect(later).toHaveLength(1); let all: Promise<unknown>;
    await tx(async db => {
      await db.query("lock table frondsight.usage in exclusive mode"); all = Promise.all([later[0](), written(true)]); await until(async () => expect(await blocked()).toBe(1));
      for (let i = 0; i < 3; i++) await post(view(), ip(i)); expect(later).toHaveLength(2);
    });
    await all!; await later[1](); expect((await seen(workspace)).events).toBe(8); await expectCounted(workspace);
    // Something that is counted is never without somebody who waits for it, also when it is on its way to the database already.
    countUsage(workspace, now, { events: 1 }); const writing = written(true); await Promise.resolve(); expect((globalThis as any).__frondsightMeter.writing).toBeDefined(); expect([firstOfAll(), firstOfAll()]).toEqual([true, false]); await writing; expect(firstOfAll()).toBe(false);
  });
  it("can stop although a proxy goes on sending over the connections that are open, or it would be ended with counts in memory", async () => {
    rememberPeers(); let seen = 0; const over = Promise.withResolvers<void>(), agent = new Agent({ keepAlive: true, maxSockets: 3 });
    // It is told to stop while it works on a request, so at least this connection stays.
    const server = createServer((_, answer) => { if (++seen === 10) server.close(() => over.resolve()); setTimeout(() => answer.end(), 5); }); await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); const { port } = server.address() as AddressInfo;
    const send = () => new Promise<boolean>(done => request({ port, host: "127.0.0.1", agent }, answer => answer.resume().on("end", () => done(true))).on("error", () => done(false)).end());
    await Promise.all([1, 2, 3].map(async () => { for (let i = 0; i < 200 && (await send()); i++); })); await over.promise; agent.destroy();
    // Each of the three had one more to send.
    expect(seen).toBeLessThanOrEqual(13);
  });
  it("answers as always when it takes nothing in, so nobody can read there how a customer stands", async () => {
    const all: [workspace: string, name: string][] = [[await open("ended", { ended_at: inDays(-30) }), "ended"]];
    for (const [workspace, name] of [...all, [await workspaceIn("suspended"), "suspended"], [await workspaceIn("active"), "full"]] as [string, string][]) {
      await sql("update frondsight.sites set workspace_id = $1", [workspace]); if (name === "full") await used(workspace, now, { events: 1.5 * M }); (globalThis as any).__frondsightSites.clear();
      const { refused } = await seen(workspace);
      for (const hit of [view(), view({ n: "Plan chosen" }), view({ n: "lead" }), view({ n: "$ping" }), view({ n: "$identify", uid: "u1" })]) expect(await post(hit), name).toBe("202 ok");
      expect(await post(view(), from("1.2.3.4", "Googlebot/2.1"))).toBe("202 bot"); expect(await post(view({ u: "https://elsewhere.example/" }))).toBe("202 host"); expect(await post(view({ n: "" }))).toBe("400 invalid");
      expect(await stored(), name).toEqual({ events: 0, visits: 0 }); expect((await seen(workspace)).refused - refused, name).toBe(3);
    }
    expect(await post(view({ s: "nobody" }))).toBe("404 unknown-site"); expect(await post({ n: "$pageview" })).toBe("400 invalid"); expect(await post(view({ p: { text: "x".repeat(17_000) } }))).toBe("413 too-large");
  });
  it("slows down one address while the month is beyond its plan, and nobody else", async () => {
    const workspace = await open("active"); await used(workspace, now, { events: M / 2 });
    const begun = Date.now(); for (let i = 0; i < 20; i++) await post(view({ n: "$ping" })); for (let i = 0; i < 120; i++) expect(await post(view())).toBe("202 ok");
    // Twenty more a minute, however long this takes here.
    const { events } = await stored(); expect(events).toBeGreaterThanOrEqual(100); expect(events).toBeLessThanOrEqual(100 + Math.ceil((Date.now() - begun) / 3_000)); expect(await seen(workspace)).toEqual({ events: M / 2 + events, refused: 0, slowed: 120 - events });
    expect(await post(view(), ip(1))).toBe("202 ok"); expect((await stored()).events).toBe(events + 1); await sql("update frondsight.usage set events = 5"); forgetRooms(); await post(view()); expect((await stored()).events).toBe(events + 2);
  });
  it("says for a site with far too many a minute that there is a gap, and counts no robots for that", async () => {
    const workspace = await open("active"), said = vi.spyOn(console, "warn").mockImplementation(() => {}); (limits.siteHits as any).buckets.set(workspace, { tokens: -1_000_000, at: Date.now() });
    expect(await post(view())).toBe("429 site-full"); expect(await post(view(), from("1.2.3.4", "Googlebot/2.1"))).toBe("429 site-full"); expect(await post(view({ n: "$ping" }))).toBe("429 site-full"); expect(await post(view({ u: "https://elsewhere.example/" }))).toBe("429 site-full");
    expect(await seen(workspace)).toEqual({ events: 0, refused: 0, slowed: 1 }); expect(said).toHaveBeenCalledTimes(1);
    // The sites of one customer share it, and nobody else does.
    await makeSite("s2", { workspace_id: workspace }); await makeSite("s3"); expect(await post(view({ s: "s2" }))).toBe("429 site-full"); expect(await post(view({ s: "s3" }))).toBe("202 ok");
  });
  it("counts the room of a visit that begins with nothing but who somebody is", async () => {
    const workspace = await open("active"); await post(view({ n: "$identify", uid: "u1" })); await written(true); const { events, browserBytes, bytes } = await usageOf(workspace); expect(events).toBe(0); expect(browserBytes).toBeGreaterThan(500); expect(bytes).toBe(browserBytes);
    await post(view({ n: "$identify", uid: "u1" })); await written(true); expect(await usageOf(workspace)).toMatchObject({ bytes }); expect(await stored()).toEqual({ events: 0, visits: 1 });
  });
  it("lets four of one site at the database at once, one of each visitor, and others past the rest", async () => {
    const workspace = await open("active"); await makeSite("s2"); const all: Promise<string>[] = [];
    await held(async () => {
      for (let i = 0; i < 30; i++) all.push(post(view(), ip(i))); await until(async () => expect(await blocked()).toBe(4));
      for (let i = 0; i < 10; i++) all.push(post(view({ s: "s2" }))); await until(async () => expect(await blocked()).toBe(5)); await new Promise(resolve => setTimeout(resolve, 50)); expect(await blocked()).toBe(5);
    });
    expect(new Set(await Promise.all(all))).toEqual(new Set(["202 ok"])); expect(await stored()).toEqual({ events: 40, visits: 31 }); await expectCounted(workspace);
  });
  it("turns away what comes on top of a thousand that wait for one site, and says so in the log", async () => {
    const workspace = await open("active"), said = vi.spyOn(console, "error").mockImplementation(() => {}); await makeSite("s2"); const all: Promise<string>[] = []; let other: Promise<string>;
    await held(async () => {
      // Four are at the database. The rest are robots: they wait like everybody else, and cost nothing afterwards.
      for (let i = 0; i < 1_000; i++) all.push(post(view(), ip(i, i < 4 ? undefined : "Googlebot/2.1"))); await until(async () => expect(await blocked()).toBe(4));
      expect(await Promise.all([post(view(), ip(1_001)), post(view(), ip(1_002))])).toEqual(["503 busy", "503 busy"]); other = post(view({ s: "s2" }));
      // Only what would have been an event is missing from the reports.
      for (const [hit, headers] of [[view(), ip(1_003, "Googlebot/2.1")], [view({ n: "$ping" }), ip(1_004)], [view({ u: "https://elsewhere.example/" }), ip(1_005)]] as const) expect(await post(hit, headers)).toBe("503 busy");
    });
    const answers = await Promise.all(all); expect([answers.filter(answer => answer === "202 ok").length, answers.filter(answer => answer === "202 bot").length]).toEqual([4, 996]); expect(await other!).toBe("202 ok"); expect(await stored()).toEqual({ events: 5, visits: 5 }); expect(await expectCounted(workspace)).toMatchObject({ events: 4 }); expect(await seen(workspace)).toEqual({ events: 4, refused: 0, slowed: 2 });
    expect(said.mock.calls).toEqual([["[frondsight] page views are turned away, because too many wait or the database does not answer."]]); expect(await post(view(), ip(1_003))).toBe("202 ok");
  });
  it("tries again when the connection was lost, and stores and counts everything once", async () => {
    const workspace = await open("active"); vi.spyOn(console, "error").mockImplementation(() => {}); await post(view()); const all: Promise<string>[] = [];
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 60; i++) all.push(post(view(), ip(i))); await new Promise(resolve => setTimeout(resolve, 20));
      await admin(`select pg_terminate_backend(pid) from unnest('{${(pool() as any)._clients.map((client: any) => client.processID ?? 0)}}'::int[]) pid where pid > 0`);
    }
    expect(new Set(await Promise.all(all))).toEqual(new Set(["202 ok"])); expect((await stored()).events).toBe(241); expect(await expectCounted(workspace)).toMatchObject({ events: 241 });
  });
  it("counts what was stored without anybody hearing of it", async () => {
    const workspace = await open("active"); await post(view()); const connect = pool().connect.bind(pool()) as (told?: unknown) => Promise<any>; let lost = 0;
    // The commit goes through, and then the connection is gone.
    vi.spyOn(pool(), "connect").mockImplementation((async (told?: unknown) => {
      if (told) return connect(told);
      const client = await connect(), query = client.query.bind(client);
      client.query = (text: any, ...rest: unknown[]) => text === "commit" && lost++ % 2 === 0 ? query(text).then(() => { throw new Error("Connection terminated unexpectedly"); }) : query(text, ...rest);
      const { release } = client; client.release = (broken?: Error) => { client.query = query; client.release = release; release.call(client, broken); }; return client;
    }) as any);
    for (const hit of [view(), view({ k: undefined })]) expect(await post(hit)).toBe("202 ok"); expect(lost).toBe(4); expect(await stored()).toEqual({ events: 3, visits: 1 }); expect((await expectCounted(workspace)).events).toBe(3);
    expect(await post(view({ n: "lead", p: { kind: "Demo" } }))).toBe("202 ok"); expect(lost).toBe(6); expect(await stored()).toEqual({ events: 4, visits: 1 }); expect(await sql("select pageviews from frondsight.sessions")).toEqual([{ pageviews: 3 }]); expect((await seen(workspace)).events).toBe(4);
  });
  it("does not know a site any more that is deleted while its page views wait", async () => {
    const workspace = await open("active"), other = await workspaceIn("active"); await makeSite("s2", { workspace_id: other }); await post(view()); const all: Promise<string>[] = []; let stays: Promise<string>, gone: Promise<unknown>;
    await held(async () => {
      for (let i = 0; i < 12; i++) all.push(post(view(), ip(i))); stays = post(view({ s: "s2" })); await until(async () => expect(await blocked()).toBe(5));
      gone = sql("delete from frondsight.workspaces where id = $1", [workspace]); await until(async () => expect(await blocked()).toBe(6));
    });
    await gone!; expect(new Set(await Promise.all(all))).toEqual(new Set(["404 unknown-site"])); expect(await stays!).toBe("202 ok"); expect(await stored()).toEqual({ events: 1, visits: 1 }); expect((globalThis as any).__frondsightSites.get("s1")?.site).toBeUndefined();
    await written(true); expect(await sql("select workspace_id, events from frondsight.usage")).toEqual([{ workspace_id: other, events: 1 }]);
  });
  it("waits for a database that is away, gives up after a minute, and says later what is missing", async () => {
    const workspace = await open("active"); vi.spyOn(console, "error").mockImplementation(() => {}); const gone = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }); let tries = 0;
    /** Sends one when everything that is remembered for ten seconds is out of date, and lets the minute pass at the third try. */
    const away = async () => {
      const real = Date.now; let later = 11_000; tries = 0; const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + later), failing = vi.spyOn(pool(), "query").mockImplementation((async () => { if (++tries > 2) later = 72_000; throw gone; }) as any);
      const answer = await post(view()); failing.mockRestore(); clock.mockRestore(); return [answer, tries];
    };
    // Nobody knows yet whose site this is.
    (globalThis as any).__frondsightSites.clear(); expect(await away()).toEqual(["503 busy", 3]); expect(await seen(workspace)).toEqual({ events: 0, refused: 0, slowed: 0 });
    // It is back after two tries, and nothing else ever makes it try again.
    tries = 0; const query = pool().query.bind(pool()) as (...args: unknown[]) => unknown; vi.spyOn(pool(), "query").mockImplementation((async (...args: unknown[]) => { if (++tries <= 2) throw gone; return query(...args); }) as any); expect(await post(view())).toBe("202 ok"); expect((await stored()).events).toBe(1); vi.mocked(pool().query).mockRestore();
    expect(await away()).toEqual(["503 busy", 3]); expect(await seen(workspace)).toEqual({ events: 1, refused: 0, slowed: 1 });
    tries = 0; vi.spyOn(pool(), "connect").mockImplementation((async () => { tries++; throw Object.assign(new Error("syntax error"), { code: "42601" }); }) as any); await expect(post(view())).rejects.toThrow("syntax error"); expect(tries).toBe(1);
  });
  it("says later what is missing, too, when the database gave up on it because something held a whole table", async () => {
    const workspace = await open("active"); vi.spyOn(console, "error").mockImplementation(() => {}); await post(view()); let answer: Promise<string>;
    await held(async () => { answer = post(view(), ip(1)); await until(async () => expect(await blocked()).toBe(1)); await sql("select pg_cancel_backend(pid) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"); expect(await answer).toBe("503 busy"); });
    expect(await stored()).toEqual({ events: 1, visits: 1 }); expect(await seen(workspace)).toEqual({ events: 1, refused: 0, slowed: 1 });
  });
});

describe("the doors that want a key, on a hosted install", () => {
  const doors = { events: openEvents, leads: openLeads, identify: openIdentify, spend: openSpend, erase: openErase }, last = inDays(-32);
  /** A site whose workspace stands like this, and what sends to it. */
  const open = async (...args: Parameters<typeof workspaceIn>) => {
    const workspace = await workspaceIn(...args), site = await makeSite(`s${++sites}`, { workspace_id: workspace }), key = await createKey(site.id, "server", "write");
    const send = async (door: keyof typeof doors, body: unknown) => { const answer = await doors[door](new Request("http://localhost/", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) })); return { status: answer.status, retry: answer.headers.get("retry-after"), ...await answer.json() }; };
    return { workspace, site, send, refused: async () => { await written(true); return sql("select day, refused from frondsight.usage where workspace_id = $1 and refused > 0 order by day", [workspace]); } };
  };
  let sites = 0;
  const day = (at: Date) => at.toISOString().slice(0, 10), full = { events: 1.5 * M }, said = expect.stringMatching(/^This workspace has taken in far more than its plan holds, so nothing more is taken in (until|for) .+\. An admin can choose a larger plan\.$/);
  const order = (at: Date, more: object = {}) => ({ event: "order", accountId: "acme", timestamp: at.toISOString(), ...more });

  it("judge every event by the month in which it happened", async () => {
    const { workspace, send, refused } = await open("active"); await used(workspace, last, full);
    expect(await send("events", { events: [order(last), order(now), { event: "" }, order(last, { id: 1 })] })).toEqual({ status: 200, retry: null, accepted: 1, duplicates: 0, erased: 0, unknownVisits: 0, droppedProps: [], errors: [{ index: 0, message: said }, { index: 2, message: "event is required and cannot start with $." }, { index: 3, message: said }] });
    expect(await refused()).toEqual([{ day: day(last), refused: 2 }]); expect(await sql("select count(*) as n from frondsight.accounts")).toEqual([{ n: 1 }]);
    // None was taken in, and one of them only because there is no room.
    expect(await send("events", [order(last), { event: "" }])).toEqual({ status: 402, retry: null, error: said }); expect(await send("events", { event: "" })).toMatchObject({ status: 400, accepted: 0, errors: [{ index: 0 }] });
    expect(await send("events", { events: [order(new Date(now.getTime() + 3_600_000))] })).toMatchObject({ status: 400, errors: [{ message: "timestamp is in the future." }] }); expect(later).toHaveLength(4);
  });
  it("take in what is sent again, although the month is full now", async () => {
    const { workspace, send, refused } = await open("active"); expect(await send("events", order(now, { id: "a" }))).toMatchObject({ accepted: 1 }); await written(true); await sql("update frondsight.usage set events = $1", [full.events]); forgetRooms();
    expect(await send("events", [order(now, { id: "a" })])).toMatchObject({ status: 200, accepted: 0, duplicates: 1, errors: [] }); expect(await refused()).toEqual([]);
    expect(await send("events", [order(now, { id: "a" }), order(now, { id: "b" }), order(now)])).toMatchObject({ status: 200, duplicates: 1, errors: [{ index: 1 }, { index: 2 }] }); expect((await refusal({ id: "s", workspace_id: workspace }, "key"))?.reason).toBe("full");
  });
  it("can always change a lead that is there, and take in no other", async () => {
    const { workspace, send, refused } = await open("active"); expect(await send("leads", { id: 1, kind: "Demo" })).toMatchObject({ status: 200, added: 1 }); await written(true); await sql("update frondsight.usage set events = $1", [full.events]); forgetRooms();
    expect(await send("leads", [{ id: 2, kind: "Demo" }, { id: 1, status: "won", accountId: "acme" }, { id: 4, kind: 5 }])).toMatchObject({ status: 200, added: 0, updated: 1, errors: [{ index: 0, message: said }, { index: 2, message: expect.stringMatching(/^kind must be /) }] });
    expect(await sql("select status from frondsight.leads")).toEqual([{ status: "won" }]); expect(await send("leads", { id: 2 })).toEqual({ status: 402, retry: null, error: said });
    // As an event it is the same lead.
    expect(await send("events", [order(now, { event: "lead", id: 1 }), order(now, { event: "lead", id: 3 })])).toMatchObject({ status: 200, duplicates: 1, errors: [{ index: 1 }] }); expect(await refused()).toEqual([{ day: day(now), refused: 3 }]);
    expect(await sql("select count(*) as n from frondsight.leads")).toEqual([{ n: 1 }]); expect((await usageOf(workspace)).events).toBe(full.events);
  });
  it("are closed when nothing is taken in any more, apart from the one for erasing", async () => {
    for (const [state, extra, text] of [["ended", { ended_at: inDays(-30) }, "The trial of this workspace has ended, so nothing is taken in any more. An admin can choose a plan."], ["suspended", {}, "This workspace is suspended, so nothing is taken in. Write to support@example.com to sort it out."]] as const) {
      const { site, send, refused } = await open(state, extra); await tx(db => insertEvent(db, event({ siteId: site.id }))); await tx(db => saveLead(db, site, { id: "s:1", source: "server", at: now, kind: null, status: null, path: null, props: {}, userId: null, accountId: null, visit: null, attribution: null }, now));
      const connect = vi.spyOn(pool(), "connect") as any;
      for (const [door, body] of [["events", [order(now), order(now, { event: "lead", id: 1 }), {}]], ["leads", [{ id: 1, status: "won" }, { kind: 5 }]], ["identify", { accountId: "acme", accountProps: { plan: "pro" } }], ["spend", { date: day(now), channel: "Paid search", amount: 5 }]] as const) expect(await send(door, body), door).toEqual({ status: 402, retry: null, error: text });
      // Without a callback it is asked for a transaction, and none of the four begins one.
      expect(connect.mock.calls.filter(([told]: [unknown]) => !told)).toEqual([]); connect.mockRestore();
      expect(await send("spend", { amount: "?" })).toMatchObject({ status: 400 }); expect(await send("identify", {})).toEqual({ status: 400, retry: null, error: "Send accountId, userId or both." });
      expect(await refused()).toEqual([{ day: day(now), refused: 3 }]); expect(await sql("select status from frondsight.leads where site_id = $1", [site.id])).toEqual([{ status: null }]); expect(await send("erase", { accountId: "acme" })).toEqual({ status: 200, retry: null, ok: true, found: true, eventsDeleted: 1 });
    }
    const { workspace, site, send } = await open("active"); await sql("update frondsight.workspaces set closed_at = now(), delete_after = now() + interval '7 days' where id = $1", [workspace]); (globalThis as any).__frondsightSites.delete(site.id); expect((await send("erase", { accountId: "acme" })).status).toBe(401);
  });
  it("do not take in what the site would delete at once", async () => {
    const { site, send, refused } = await open("active"), old = inDays(-400); await sql("update frondsight.sites set retention_months = 12 where id = $1", [site.id]); (globalThis as any).__frondsightSites.delete(site.id);
    expect(await send("events", [order(old), order(old, { revenue: 0 }), order(old, { event: "lead" }), order(old, { event: "subscription_started" }), order(inDays(-300))])).toMatchObject({ status: 200, accepted: 4, errors: [{ index: 0, message: "timestamp is older than this site keeps events. An admin can keep them for longer under Settings, Site." }] });
    expect(await send("events", order(old))).toMatchObject({ status: 400, errors: [{ index: 0 }] }); expect(await send("leads", { id: 1, timestamp: old.toISOString() })).toMatchObject({ status: 200, added: 1 }); expect(await refused()).toEqual([]);
    off(); off = () => {}; expect(await recordServerEvents({ ...site, retention_months: 12 }, [order(old)])).toMatchObject({ accepted: 1, errors: [] });
  });
  it("go back to the last day of a month that is shorter than this one, like what deletes old data", () => {
    const now = at("2026-03-31T12:00:00Z"), site = { retention_months: 13 }, order = (iso: string) => ({ ts: at(iso), name: "order", revenue: null });
    expect([tooOld(site, order("2025-02-27T23:00:00Z"), now), tooOld(site, order("2025-02-28T00:00:00Z"), now), tooOld(site, order("2025-03-01T00:00:00Z"), now)]).toEqual([true, false, false]);
    // The day begins where the site is, and what went once is not taken in again.
    expect(tooOld({ ...site, timezone: "Europe/Stockholm" }, order("2025-02-27T23:00:00Z"), now)).toBe(false); expect(tooOld({ ...site, gone_until: at("2025-06-01T00:00:00Z") }, order("2025-05-31T23:00:00Z"), now)).toBe(true);
    expect(tooOld({ retention_months: null }, order("2001-01-01T00:00:00Z"), now)).toBe(false);
  });
  it("stay open for a customer whose script is being flooded", async () => {
    const { workspace, site, send } = await open("active"), hit = async () => (await openE(new Request("http://localhost/api/e", { method: "POST", headers: from(), body: JSON.stringify({ s: site.id, n: "$pageview", u: "https://acme.com/", k: randomUUID() }) }))).status;
    await used(workspace, now, { events: 1.5 * M - 1, browser: 1.5 * M - 1, bytes: 1.5 * M * 2_000, browser_bytes: 1.5 * M * 2_000 }); expect([await hit(), await hit()]).toEqual([202, 202]);
    expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 0 }]); expect(await send("events", order(now))).toMatchObject({ status: 200, accepted: 1 }); expect(await send("leads", { id: 1 })).toMatchObject({ added: 1 }); expect(await send("identify", { accountId: "acme", accountProps: { plan: "pro" } })).toMatchObject({ ok: true });
  });
  it("count for all sites of a customer together", async () => {
    const { workspace, send } = await open("active"), second = await makeSite("second", { workspace_id: workspace }), key = await createKey(second.id, "server", "write"), other = await open("active");
    for (const limiter of [limits.events, limits.identify, limits.spend, limits.erase]) (limiter as any).buckets.set(workspace, { tokens: -1_000, at: Date.now() });
    for (const door of ["events", "leads", "identify", "spend", "erase"] as const) { expect((await send(door, {})).status, door).toBe(429); expect((await doors[door](new Request("http://localhost/", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "{}" }))).status, door).toBe(429); expect((await other.send(door, {})).status, door).toBe(400); }
  });
  it("say it when a site has no room for more of something", async () => {
    const { send } = await open("active"), row = { date: day(now), channel: "Paid search", campaign: "Spring", campaignId: "1", amount: 5 }, text = "A site has room for 500 campaigns with a name. Remove what you no longer need, or write to support@example.com.";
    vi.mocked(saveCosts).mockRejectedValueOnce(new Error(text)); expect(await send("spend", row)).toEqual({ status: 400, retry: null, error: text }); expect(await send("spend", row)).toEqual({ status: 200, retry: null, saved: 1, errors: [] });
    // Everything else that goes wrong is for the log.
    for (const wrong of [new TypeError("x is not a function"), Object.assign(new Error("duplicate key"), { code: "23505" }), new Error("Connection terminated unexpectedly")]) { vi.mocked(saveCosts).mockRejectedValueOnce(wrong); await expect(send("spend", row)).rejects.toThrow(wrong.message); }
    off(); off = () => {}; vi.mocked(saveCosts).mockRejectedValueOnce(new Error("anything")); await expect(send("spend", row)).rejects.toThrow("anything");
  });
  it("say that a site is gone which is deleted while something waits to be stored", async () => {
    const { workspace, send } = await open("active"), said = { status: 404, retry: null, error: "This site no longer exists." }; await send("events", order(now)); let all: ReturnType<typeof send>[], gone: Promise<unknown>;
    await tx(async db => {
      await db.query("lock table frondsight.accounts, frondsight.events, frondsight.leads, frondsight.spend, frondsight.erased in exclusive mode");
      all = [send("events", order(now)), send("leads", { kind: "Demo" }), send("identify", { accountId: "other" }), send("spend", [{ date: day(now), channel: "Google Ads", amount: 5 }])]; await until(async () => expect(await blocked()).toBe(4));
      gone = sql("delete from frondsight.workspaces where id = $1", [workspace]); await until(async () => expect(await blocked()).toBe(5));
    });
    await gone!; expect(await Promise.all(all!)).toEqual([said, said, said, said]); expect((await send("events", order(now))).status).toBe(401); await written(true); expect(await sql("select * from frondsight.usage")).toEqual([]);
  });
  it("tell whoever sends far too much at once to come again later", async () => {
    const { send } = await open("active"), other = await open("active"), all: ReturnType<typeof send>[] = [];
    await tx(async db => {
      await db.query("lock table frondsight.events in exclusive mode"); for (let i = 0; i < 103; i++) all.push(send("events", order(now))); await until(async () => { expect(await blocked()).toBe(3); expect((globalThis as any).__frondsightLines.short.waiting).toBe(100); });
      expect(await send("events", order(now))).toEqual({ status: 503, retry: "5", error: "There is a lot going on right now. Try again in a few seconds." }); all.push(other.send("events", order(now)));
    });
    expect(new Set((await Promise.all(all)).map(answer => answer.status))).toEqual(new Set([200])); expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 104 }]);
  });
});

describe("what was turned away", () => {
  const gap = (day: string, refused = 1, slowed = 0) => ({ day, refused, slowed });
  /** A site whose workspace stands like this, and what reads its reports. */
  const open = async (...args: Parameters<typeof workspaceIn>) => {
    const workspace = await workspaceIn(...args), site = await makeSite("s1", { workspace_id: workspace }), key = await createKey("s1", "reader", "read");
    const read = async (name: string, query = "", bearer = key) => { const answer = await openReport(new Request(`http://localhost/api/v1/reports/${name}?${query}`, { headers: { authorization: `Bearer ${bearer}` } }), { params: Promise.resolve({ name }) }); return { status: answer.status, retry: answer.headers.get("retry-after"), body: await answer.json() }; };
    return { workspace, site, read };
  };

  it("lies in a report as soon as it shares an hour with it", () => {
    const days = [gap("2026-12-02"), gap("2026-12-03"), gap("2026-12-05")], within = (from: string, to: string) => gapsIn(days, [at(from), at(to)]).map(({ day }) => day.slice(8)).join();
    expect(within("2026-12-03T00:00:00Z", "2026-12-04T00:00:00Z")).toBe("03"); expect(within("2026-12-04T00:00:00Z", "2026-12-05T00:00:00Z")).toBe(""); expect(within("2026-12-04T00:00:00Z", "2026-12-05T00:00:00.001Z")).toBe("05"); expect(within("2026-12-02T23:59:59.999Z", "2026-12-03T00:00:00Z")).toBe("02");
    // The third of December in Stockholm begins an hour earlier, and in New York five hours later.
    const third = (timeZone: string) => { const { from, to } = resolveRange({ from: "2026-12-03", to: "2026-12-03" }, timeZone, at("2026-12-20T00:00:00Z")); return gapsIn(days, [from, to]).map(({ day }) => day.slice(8)).join(); };
    expect([third("Europe/Stockholm"), third("America/New_York"), third("UTC")]).toEqual(["02,03", "03", "03"]); expect(gapsIn(days, [at("2026-12-02T10:00:00Z"), at("2026-12-02T11:00:00Z")], [at("2026-12-05T10:00:00Z"), at("2026-12-06T00:00:00Z")])).toEqual([days[0], days[2]]);
  });
  it("is said by its days, and not by every one of a long stretch", () => {
    const now = at("2026-12-20T10:00:00Z"), said = (...days: ReturnType<typeof gap>[]) => whatIsMissing(days, now), one = { from: at("2026-12-01T00:00:00Z"), to: at("2026-12-04T00:00:00Z") };
    expect(said(gap("2026-12-03"))).toBe("1 event from 3 December (UTC) was not taken in"); expect(said(gap("2026-12-03", 1_200, 4))).toBe("1,204 events from 3 December (UTC) were not taken in"); expect(said(gap("2025-12-31"), gap("2026-01-01"))).toBe("2 events from 31 December 2025 to 1 January (UTC) were not taken in");
    expect(said(gap("2026-10-03"), gap("2026-12-12"), gap("2026-12-13"), gap("2026-12-14"), gap("2026-12-16"))).toBe("5 events from 3 October, 12 to 14 December and 16 December (UTC) were not taken in"); expect(said(gap("2026-10-30"), gap("2026-10-31"), gap("2026-11-01"))).toBe("3 events from 30 October to 1 November (UTC) were not taken in");
    expect(said(...[1, 3, 5, 7, 9].map(day => gap(`2026-12-0${day}`)))).toBe("5 events from 5 days between 1 December and 9 December (UTC) were not taken in");
    expect(gapText([gap("2026-12-03")], one)).toMatch(/not taken in, so that day shows too little\.$/); expect(gapText([gap("2026-12-02"), gap("2026-12-03")], one)).toMatch(/not taken in, so these days show too little\.$/); expect(gapText([gap("2026-12-04")], one)).toBeUndefined();
    // A period is compared with the one before, and the time between the two is in neither.
    const before = { previousFrom: at("2026-11-01T00:00:00Z"), previousTo: at("2026-11-04T00:00:00Z") }; expect(gapText([gap("2026-11-03")], { ...one, ...before })).toContain("3 November"); expect(gapText([gap("2026-11-04"), gap("2026-11-30")], { ...one, ...before })).toBeUndefined();
    // Nobody finds a day in a report that begins after it.
    expect(gapText([gap("2026-11-03")], { ...one, ...before })).toMatch(/so the period before shows too little\.$/); expect(gapText([gap("2026-11-03")], { ...one, ...before, versus: "year" })).toMatch(/so the year before shows too little\.$/); expect(gapText([gap("2026-11-03"), gap("2026-12-03")], { ...one, ...before })).toMatch(/so these days show too little\.$/);
  });
  it("is named by every report of a period, and by those of the last days", async () => {
    const { workspace, site, read } = await open("active"), [funnel] = await sql("insert into frondsight.funnels (site_id, name, steps) values ('s1', 'F', '[{\"event\":\"signup\"},{\"event\":\"live\"}]') returning id"), few = whatIsMissing([{ day: inDays(-40).toISOString().slice(0, 10), refused: 5, slowed: 2 }, { day: inDays(-10).toISOString().slice(0, 10), refused: 3, slowed: 0 }]);
    await insert("events", { site_id: "s1", ts: now, name: "signup", source: "server" });
    const query: Record<string, string> = { get_breakdown: "by=channel", get_event: "event=signup", list_events: "hidden=true", run_funnel: `funnel_id=${funnel.id}`, explain_funnel: `funnel_id=${funnel.id}`, get_stuck_accounts: `funnel_id=${funnel.id}&step=1` }, ranged = reports.filter(report => report.input.properties.range && !["list_accounts", "get_search_terms"].includes(report.name)).map(({ name }) => name); // The figures of accounts are of the last 30 days, whatever the period in which they were new.
    const whole = new Map<string, any>(); for (const name of ranged) { const { status, body } = await read(name, query[name]); expect(status, name).toBe(200); expect(body, name).not.toHaveProperty("gap"); whole.set(name, body); }
    await used(workspace, inDays(-10), { refused: 3 }); await used(workspace, inDays(-40), { refused: 5, slowed: 2 }); await used(workspace, inDays(-200), { refused: 9 }); await used(await workspaceIn("active"), inDays(-3), { refused: 100 });
    expect(ranged).toHaveLength(19); for (const name of ranged) { const { body } = await read(name, query[name]); expect(body, name).toMatchObject({ gap: `${few}, so these days show too little.` }); expect(Object.keys(body), name).toEqual(["gap", ...Object.keys(whole.get(name))]); expect((await read(name, `${query[name] ?? ""}&range=today`)).body, name).not.toHaveProperty("gap"); }
    for (const limiter of Object.values(limits)) (limiter as any).buckets.clear(); // All reports together are more questions than one key has in a minute.
    const last = whatIsMissing([{ day: inDays(-10).toISOString().slice(0, 10), refused: 3, slowed: 0 }]); expect((await read("get_retention")).body.gap).toContain(few); expect((await read("get_retention", "period=day")).body).not.toHaveProperty("gap"); expect((await read("list_accounts")).body.gap).toBe(`${last}, so that day shows too little.`);
    expect((await read("get_live")).body).not.toHaveProperty("gap"); expect((await read("get_data_status")).body).toEqual([expect.objectContaining({ name: "Events", warnings: [`${few}, so these days show too little.`] })]);
    await used(workspace, now, { slowed: 1 }); expect((await read("get_live")).body.gap).toContain("1 event from");
    // Nothing is turned away on an install of one's own, so nothing is asked and every answer has what it had.
    off(); off = () => {}; const asked = vi.spyOn(pool(), "query"); expect(await reportByName("get_overview")!.run(site, {})).not.toHaveProperty("gap"); expect(asked.mock.calls.map(([text]) => String((text as any).text ?? text)).join()).not.toContain("frondsight.usage"); asked.mockRestore(); expect((await read("get_data_status")).body).toEqual([]);
  });
  it("keeps the reports open, unlike a plan that has ended", async () => {
    for (const [state, text] of [["ended", "The trial of this workspace has ended. Its reports open as soon as an admin chooses a plan."], ["suspended", "This workspace is suspended. Write to support@example.com to sort it out."]] as const) { await reset(); expect(await (await open(state)).read("get_overview")).toEqual({ status: 402, retry: null, body: { error: text, code: "locked" } }); }
    await reset(); const { workspace, read } = await open("active"); await used(workspace, now, { events: 9 * M, refused: 5 }); expect((await read("get_overview")).status).toBe(200); expect((await read("nothing")).status).toBe(404); expect((await read("get_overview", "range=nonsense")).status).toBe(400);
  });
  it("is something else than a report that has to wait", async () => {
    const { workspace, read } = await open("active"); vi.spyOn(reportByName("get_live")!, "run").mockRejectedValueOnce(new Busy()); expect(await read("get_live")).toEqual({ status: 503, retry: "5", body: { error: "There is a lot going on right now. Try again in a few seconds.", code: "busy" } });
    // All sites of a customer share what they may ask.
    await makeSite("second", { workspace_id: workspace }); const second = await createKey("second", "reader", "read"); (limits.reports as any).buckets.set(workspace, { tokens: -1_000, at: Date.now() }); expect([(await read("get_live")).status, (await read("get_live", "", second)).status]).toEqual([429, 429]);
  });
});

describe("alerts on a hosted install", () => {
  const holder = globalThis as unknown as { __frondsightOutside?: Outside };
  let chats: Awaited<ReturnType<typeof openChats>>, slack: ReturnType<typeof chats.slack>;
  beforeAll(async () => { chats = await openChats(); }); beforeEach(() => { slack = chats.slack(); holder.__frondsightOutside = { instead: to => chats.instead(to) }; }); afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); });
  /** What went out so far, with whatever waits in the list. */
  const sent = async () => { await sendDue(async () => {}); return slack.seen.map(message => message.text); };
  const open = async (...args: Parameters<typeof workspaceIn>) => { const workspace = await workspaceIn(...args); return { workspace, site: await makeSite("s1", { workspace_id: workspace, slack_webhook_enc: encrypt(slack.url) }) }; };
  // Alerts come in the order in which they were made, so no two of them may be made in the same millisecond.
  let made = 0; const age = () => new Date(inDays(-30).getTime() + ++made * 1_000);
  const quiet = (name: string, days = 3, event = "call") => insert("alert_rules", { site_id: "s1", name, kind: "quiet", config: { event: { event }, days }, created_at: age() });
  const stuck = (name: string, hours = 24) => insert("alert_rules", { site_id: "s1", name, kind: "stuck", config: { after: { event: "signup" }, until: { event: "live" }, hours }, created_at: age() });
  const did = async (accountId: string, name: string, days: number) => { await insert("events", { site_id: "s1", ts: inDays(-days), name, source: "server", account_id: accountId }); await sql("insert into frondsight.accounts (site_id, id, created_at) values ('s1', $1, $2) on conflict do nothing", [accountId, inDays(-days)]); };
  const told = async () => (await sql("select account_id from frondsight.alert_firings order by 1")).map(row => row.account_id).join();

  it("wait while something is missing from the time they look at, and say until when", async () => {
    const { workspace, site } = await open("active"), week = await quiet("Quiet", 7), days = await quiet("Silent", 3); await did("a", "call", 10); await did("b", "call", 4);
    // The reports say the same number about the same day.
    await used(workspace, inDays(-5), { refused: 2, slowed: 3 }); const missing = whatIsMissing([{ ...gapOn(-5, 2), slowed: 3 }]), waiting = await waitingRules(site, await listRules("s1")), day = inDays(-5).toISOString().slice(0, 10), until = new Date(Date.parse(day) + 8 * 86_400_000);
    expect([...waiting]).toEqual([[week.id, `${missing}, so any account could look quiet. This alert waits until ${until.toLocaleString("en-GB", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, or longer if more is turned away.`]]); expect(waiting.has(days.id)).toBe(false);
    expect(await evaluateAlerts(site)).toEqual({ fired: 2, delivered: 2, skipped: "1 of 2 alerts wait, because events were turned away" }); expect(await sent()).toEqual([expect.stringMatching(/^Silent: 2 accounts\nNo "Call" for 3 days\./)]); expect(await told()).toBe("a,b");
    expect((await reportByName("get_alerts")!.run(site, {}) as any[]).map(rule => rule.waits)).toEqual([waiting.get(week.id), undefined]);
    // One that is off waits for nothing, but its list can be just as wrong.
    expect([...(await waitingRules(site, (await listRules("s1")).map(rule => ({ ...rule, enabled: false })))).values()]).toEqual([`${missing}, so any account could look quiet.`]);
    await sql("update frondsight.usage set day = day - 5"); expect((await waitingRules(site, await listRules("s1"))).size).toBe(0); expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1 }); expect((await sent())[1]).toMatch(/^Quiet: 1 account\n/);
  });
  it("do not wait for what was only slowed down, nor for anybody else", async () => {
    const { workspace, site } = await open("active"); await quiet("Quiet"); await did("a", "call", 4); await used(workspace, now, { slowed: 500 }); await used(await workspaceIn("active"), now, { refused: 500 });
    expect((await waitingRules(site, await listRules("s1"))).size).toBe(0); expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1 });
  });
  it("never name an account that may have got on while events were turned away", async () => {
    const { workspace, site } = await open("active"); await stuck("Not live"); await used(workspace, inDays(-5), { refused: 1 }); for (const [id, days] of [["before", 8], ["within", 5.5], ["then", 5], ["after", 3]] as const) await did(id, "signup", days);
    expect(await evaluateAlerts(site)).toEqual({ fired: 2, delivered: 2 }); expect(await told()).toBe("after,before"); expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 });
  });
  it("come in one message for each of them, however many accounts it is about", async () => {
    const { site } = await open("active"); await quiet("Quiet"); await stuck("Not live"); for (let i = 0; i < 25; i++) await did(`q${String(i).padStart(2, "0")}`, "call", 4); await did("new", "signup", 2);
    expect(await evaluateAlerts(site)).toEqual({ fired: 26, delivered: 26 }); expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 }); const [first, second] = (await sent()).map(text => text.split("\n"));
    expect(first.slice(0, 2)).toEqual(["Quiet: 25 accounts", 'No "Call" for 3 days.']); expect(first.filter(line => /q\d\d, since/.test(line))).toHaveLength(20); expect(first.slice(-2)).toEqual(["And 5 more.", "Open it in FrondSight"]); expect(second[0]).toBe("Not live: 1 account"); expect(second.join()).toContain("new, since");
  });
  it("send what was found although another one cannot be worked out", async () => {
    const { site } = await open("active"); await quiet("Quiet"); await did("a", "call", 4); await insert("alert_rules", { site_id: "s1", name: "Broken", kind: "quiet", config: { event: { event: "call" }, days: 1.5 }, created_at: inDays(-1) });
    await expect(evaluateAlerts(site)).rejects.toThrow(); expect(await sent()).toHaveLength(1); expect(await told()).toBe("a");
  });
  it("say nothing about reports that nobody can open, and go on when a plan was chosen", async () => {
    const { workspace } = await open("ended"), monday = at8(); await quiet("Quiet"); await did("a", "call", 4); await sql("update frondsight.sites set weekly_summary = true"); const site = (await import("../lib/core/sites.ts").then(({ siteById }) => siteById("s1", true)))!;
    expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 }); expect(await sendWeeklyIfDue(site, monday)).toBe(false); expect(await sent()).toEqual([]); expect(await sql("select last_weekly_on from frondsight.sites")).toEqual([{ last_weekly_on: null }]);
    await insert("billing", { workspace_id: workspace, plan: "growth", events: 500_000, status: "active", period_end: inDays(20) }); forgetStanding(workspace); expect(await evaluateAlerts(site)).toEqual({ fired: 1, delivered: 1 }); expect(await sendWeeklyIfDue(site, monday)).toBe(true); await sql("update frondsight.sent set try_at = now()"); expect(await sent()).toHaveLength(2);
  });
  it("leave a week with a gap as it is, and say so below", async () => {
    const { workspace, site } = await open("active"), monday = at("2026-12-21T08:00:00Z"); await quiet("Quiet", 3); await quiet("Long quiet", 90); await did("a", "call", 100); expect((await weeklyMessage(site, monday)).lines.map(line => line.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^Quiet: 1 account right now/), expect.stringMatching(/^Long quiet: 1 account right now/)]));
    expect((await weeklyMessage(site, monday)).footer).toBeUndefined(); for (const day of ["2026-12-09", "2026-12-16"]) await insert("usage", { workspace_id: workspace, day, refused: 4 }); await used(workspace, inDays(-20), { refused: 1 });
    const { lines, footer } = await weeklyMessage(site, monday); expect(footer).toBe("8 events from 9 December and 16 December (UTC) were not taken in, so these days show too little."); expect(lines.some(line => line.text.startsWith("Long quiet"))).toBe(false);
  });
});
