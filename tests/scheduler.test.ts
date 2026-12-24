import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, at, hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { GET as cron } from "../app/api/cron/route.ts";
import { GET as health } from "../app/api/health/route.ts";
import { evaluateAlerts } from "../lib/alerts/rules.ts";
import { sendWeeklyIfDue } from "../lib/alerts/weekly.ts";
import { getToKnow } from "../lib/core/db.ts";
import { Gate } from "../lib/core/gate.ts";
import { makeIndexes } from "../lib/core/indexes.ts";
import { withLease } from "../lib/core/lease.ts";
import { applyRules, saveRules } from "../lib/core/rules.ts";
import { dropOldData, lastRound, startScheduler, tick } from "../lib/core/scheduler.ts";
import { tooOld } from "../lib/ingest/event.ts";
import { dropOldSalts } from "../lib/ingest/identity.ts";
import { settlePlanned } from "../lib/ingest/subscriptions.ts";
import { ask } from "../lib/query/ask.ts";
import { runChores } from "../lib/chores/run.ts";
import { readDueStripe } from "../lib/stripe/due.ts";
import { readDueSources } from "../lib/sync/due.ts";
import { syncSource } from "../lib/sync/run.ts";
import { storing } from "../lib/usage/meter.ts";
import { careForWorkspaces } from "../lib/workspace/care.ts";

// Others read databases, ask Stripe and look after workspaces. Here it only counts when they are called, and what comes of it when they are slow or fail.
vi.mock("../lib/sync/due.ts", () => ({ readDueSources: vi.fn(async () => {}) }));
vi.mock("../lib/stripe/due.ts", () => ({ readDueStripe: vi.fn(async () => {}) }));
vi.mock("../lib/workspace/care.ts", () => ({ careForWorkspaces: vi.fn(async () => {}) }));
vi.mock("../lib/chores/run.ts", () => ({ runChores: vi.fn(async () => 0) }));
vi.mock("../lib/sync/run.ts", () => ({ syncSource: vi.fn(async () => ({ events: 2, subscriptions: 1, leads: 0 })) }));
// These are the real ones, and a test can put something else in their place for a moment.
vi.mock("../lib/alerts/rules.ts", async original => { const real = await original<typeof import("../lib/alerts/rules.ts")>(); return { ...real, evaluateAlerts: vi.fn(real.evaluateAlerts) }; });
vi.mock("../lib/alerts/weekly.ts", async original => { const real = await original<typeof import("../lib/alerts/weekly.ts")>(); return { ...real, sendWeeklyIfDue: vi.fn(real.sendWeeklyIfDue) }; });
vi.mock("../lib/ingest/identity.ts", async original => { const real = await original<typeof import("../lib/ingest/identity.ts")>(); return { ...real, dropOldSalts: vi.fn(real.dropOldSalts) }; });
vi.mock("../lib/ingest/subscriptions.ts", async original => { const real = await original<typeof import("../lib/ingest/subscriptions.ts")>(); return { ...real, settlePlanned: vi.fn(real.settlePlanned) }; });
vi.mock("../lib/core/db.ts", async original => { const real = await original<typeof import("../lib/core/db.ts")>(); return { ...real, getToKnow: vi.fn(real.getToKnow) }; });
vi.mock("../lib/usage/meter.ts", async original => { const real = await original<typeof import("../lib/usage/meter.ts")>(); return { ...real, storing: vi.fn(real.storing) }; });

const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(what: () => Promise<unknown> | unknown) { for (const end = Date.now() + 20_000; !(await what()); await wait(2)) if (Date.now() > end) throw new Error(`Waited in vain for ${what}`); }

/**
 * The scheduler goes by this clock, which moves only when a test says so. The database and all others keep the real one, or a
 * question would seem to take as long as the test lets pass.
 */
const clock = { now: 0, once: new Set<{ at: number; run: () => void }>(), every: new Set<{ at: number; ms: number; run: () => void }>() };
/** Lets time pass, and waits after each timer until so many loops lie still again. One that hangs does not. */
async function pass(ms: number, still = 6) {
  for (const end = clock.now + ms; ;) {
    await until(() => clock.once.size >= still);
    const next = Math.min(...[...clock.once, ...clock.every].map(timer => timer.at));
    if (next > end) { clock.now = end; return; }
    clock.now = next;
    for (const timer of clock.once) if (timer.at <= next) { clock.once.delete(timer); timer.run(); }
    for (const timer of clock.every) if (timer.at <= next) { timer.at += timer.ms; timer.run(); }
  }
}
const world = globalThis as unknown as Record<string, unknown>, said: string[] = [];
const undo: (() => void)[] = [];
beforeEach(async () => {
  await reset();
  // Far from every test before, so nothing of theirs is still fresh.
  clock.now += 24 * HOUR; clock.once.clear(); clock.every.clear(); said.length = 0;
  for (const name of ["__frondsightTimer", "__frondsightRound", "__frondsightAsk", "__frondsightFunnel", "__frondsightSteps"]) delete world[name];
  const real = { setTimeout, setInterval }, mine = () => new Error().stack!.split("\n")[3].includes("/core/scheduler.ts"), handle = { unref: () => handle };
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  vi.stubGlobal("setTimeout", (run: () => void, ms: number, ...rest: unknown[]) => (mine() ? (clock.once.add({ at: clock.now + ms, run }), handle) : real.setTimeout(run, ms, ...rest)));
  vi.stubGlobal("setInterval", (run: () => void, ms: number, ...rest: unknown[]) => (mine() ? (clock.every.add({ at: clock.now + ms, ms, run }), handle) : real.setInterval(run, ms, ...rest)));
  vi.spyOn(console, "error").mockImplementation((...parts) => { said.push(parts.join(" ")); });
});
afterEach(() => { for (const back of undo.splice(0)) back(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks(); });
afterAll(stop);

/** How often each loop has come to its work. */
const came = () => ({ sources: vi.mocked(readDueSources).mock.calls.length, stripe: vi.mocked(readDueStripe).mock.calls.length, sites: vi.mocked(dropOldSalts).mock.calls.length, care: vi.mocked(careForWorkspaces).mock.calls.length });
/** Work that goes on until the test ends it. */
function endless() { let end!: () => void; const promise = new Promise<void>(resolve => { end = resolve; }); return { work: () => promise, end }; }
const noted = async () => Object.fromEntries((await sql("select substr(name, 7) as loop, until from frondsight.leases where name like 'round:%' order by name")).map(row => [row.loop, row.until as Date]));

describe("the loops of a hosted install", () => {
  beforeAll(() => hostedOn());

  it("begin after five seconds, and each comes round in its own time", async () => {
    startScheduler(); startScheduler();
    await pass(4 * SECOND); expect(came()).toEqual({ sources: 0, stripe: 0, sites: 0, care: 0 }); expect(await noted()).toEqual({});
    const before = Date.now();
    await pass(1 * SECOND); expect(came()).toEqual({ sources: 1, stripe: 1, sites: 1, care: 1 });
    expect(vi.mocked(readDueSources).mock.calls[0][0].getTime()).toBeGreaterThanOrEqual(before);
    const rounds = await noted(); expect(Object.keys(rounds)).toEqual(["calls", "care", "chores", "sites", "sources", "stripe"]);
    for (const time of Object.values<Date>(rounds)) expect(Math.abs(time.getTime() - Date.now())).toBeLessThan(10 * SECOND);
    await pass(59 * SECOND); expect(came()).toEqual({ sources: 12, stripe: 12, sites: 1, care: 1 });
    await pass(1 * SECOND); expect(came()).toEqual({ sources: 13, stripe: 13, sites: 2, care: 1 });
    await pass(4 * MINUTE); expect(came()).toEqual({ sources: 61, stripe: 61, sites: 6, care: 2 });
    expect(said).toEqual([]); expect(await sql("select name from frondsight.leases where name not like 'round:%'")).toEqual([]);
  });

  it("look for small work every ten seconds, and what calls somebody goes round by itself", async () => {
    const slow = endless(), asked = (lane: string) => vi.mocked(runChores).mock.calls.filter(call => call[0] === lane).length;
    vi.mocked(runChores).mockImplementation(async lane => { if (lane === "outside") await slow.work(); return 0; });
    startScheduler(); await pass(65 * SECOND, 5); expect([asked("quick"), asked("outside")]).toEqual([7, 1]); expect(Object.keys(await noted())).toEqual(["care", "chores", "sites", "sources", "stripe"]);
    slow.end(); await pass(0); expect(Object.keys(await noted())).toContain("calls");
  });

  it("do not wait for each other, and a slow one begins again soon, but never twice at once", async () => {
    const slow = endless();
    vi.mocked(readDueSources).mockImplementationOnce(slow.work);
    startScheduler();
    await pass(65 * SECOND, 5); expect(came()).toEqual({ sources: 1, stripe: 13, sites: 2, care: 1 }); expect(Object.keys(await noted())).toEqual(["calls", "care", "chores", "sites", "stripe"]);
    slow.end(); await pass(0); expect(Object.keys(await noted())).toContain("sources");
    // Its time was long over, so it takes a breath and goes on.
    await pass(999); expect(came().sources).toBe(1); await pass(1); expect(came().sources).toBe(2);
  });

  it("leave the work to whoever holds the lease, and look again after half a minute", async () => {
    const other = endless(), theirs = withLease("loop:stripe", other.work);
    await until(async () => (await sql("select 1 from frondsight.leases where name = 'loop:stripe'")).length);
    startScheduler();
    await pass(30 * SECOND); expect(came()).toEqual({ sources: 6, stripe: 0, sites: 1, care: 1 });
    // Only who did the work says so.
    expect(Object.keys(await noted())).not.toContain("stripe");
    other.end(); await theirs;
    await pass(4 * SECOND); expect(came().stripe).toBe(0); await pass(1 * SECOND); expect(came().stripe).toBe(1); await pass(5 * SECOND); expect(came().stripe).toBe(2);
    // One that died leaves its lease behind, and that runs out by itself.
    await sql("insert into frondsight.leases values ('loop:care', 'somebody who crashed', now() - interval '1 second')");
    await pass(5 * MINUTE); expect(came().care).toBe(2); expect(said).toEqual([]);
  });

  it("go on after a round that failed, which nobody takes for one that came round", async () => {
    vi.mocked(careForWorkspaces).mockRejectedValueOnce(new Error("the \u001b[2Jdatabase\nis gone"));
    startScheduler();
    await pass(5 * SECOND); expect(said).toEqual(['[frondsight] the round of "care" failed: the  [2Jdatabase is gone']); expect(Object.keys(await noted())).toEqual(["calls", "chores", "sites", "sources", "stripe"]);
    await pass(29 * SECOND); expect(came().care).toBe(1); await pass(1 * SECOND); expect(came().care).toBe(2); expect(Object.keys(await noted())).toContain("care");
  });

  it("wait where a page would hear that the reports are busy", async () => {
    // Whoever does not get in at once is turned away here, and somebody is in already.
    const slow = endless(), site = await makeSite("s1"), gate = new Gate({ each: 1, all: 1, line: 0 }), first = gate.run("somebody", slow.work); world.__frondsightAsk = gate;
    vi.mocked(readDueSources).mockImplementationOnce(async () => { await ask(site.id, "select 1"); });
    startScheduler(); await pass(5 * SECOND, 5); await expect(ask(site.id, "select 1")).rejects.toThrow("The reports are busy right now."); expect(Object.keys(await noted())).toEqual(["calls", "care", "chores", "sites", "stripe"]);
    slow.end(); await first; await pass(0); expect(Object.keys(await noted())).toContain("sources"); expect(said).toEqual([]);
  });

  it("end the process when one of them has not come round for thirty minutes", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never), stuck = endless();
    vi.mocked(readDueStripe).mockImplementation(stuck.work);
    startScheduler();
    await pass(30 * MINUTE, 5); expect(exit).not.toHaveBeenCalled(); expect(said).toEqual([]);
    await pass(1 * MINUTE, 5); expect(exit).toHaveBeenCalledExactlyOnceWith(1); expect(said).toEqual(["[frondsight] background work has not come round for 30 minutes (stripe), so this process ends and has to be started again"]);
    vi.mocked(readDueStripe).mockReset(); stuck.end(); await pass(0);
  });

  it("end it as well when every round fails, but not while another process does the work", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never), other = endless(), theirs = withLease("loop:sources", other.work);
    await until(async () => (await sql("select 1 from frondsight.leases where name = 'loop:sources'")).length);
    startScheduler();
    await pass(65 * MINUTE); expect(came().sources).toBe(0); expect(exit).not.toHaveBeenCalled(); expect(said).toEqual([]);
    vi.mocked(careForWorkspaces).mockRejectedValue(new Error("no")); await pass(36 * MINUTE); expect(exit).toHaveBeenCalled(); expect(said.at(-1)).toContain("(care)");
    other.end(); await theirs;
  }, 300_000);

  it("do not start where the timer is off", async () => {
    undo.push(hostedOn({ SCHEDULER: "off" })); startScheduler(); expect([clock.once.size, clock.every.size]).toEqual([0, 0]);
  });
});

describe("a round over the sites of a hosted install", () => {
  beforeAll(() => hostedOn());
  const alerts = vi.mocked(evaluateAlerts), nothing = { fired: 0, delivered: 0 };
  /** One round of every loop, as /api/cron asks for it. */
  const round = async () => (await tick()).sites;

  it("settles, sorts and tidies for everybody, and sends alerts and summaries only where the reports are open", async () => {
    const states = ["open", "trial", "active", "past_due", "ended", "new", "suspended"] as const, sites: Record<string, string> = {};
    for (const state of states) { sites[state] = (await makeSite(state.replace("_", "-"), { workspace_id: await workspaceIn(state), retention_months: 12, signup_event: "signup" })).id; await insert("events", { site_id: sites[state], ts: inDays(-800), name: "old", source: "server" }); }
    expect((await round()).map(entry => entry.errors)).toEqual(states.map(() => []));
    const asked = (mock: typeof alerts | ReturnType<typeof vi.mocked<typeof sendWeeklyIfDue>>) => mock.mock.calls.map(([site]) => site.id).sort();
    expect(asked(alerts)).toEqual(["active", "open", "past-due", "trial"]); expect(asked(vi.mocked(sendWeeklyIfDue))).toEqual(asked(alerts));
    expect(await sql("select 1 from frondsight.events")).toEqual([]);
    // What was planned long ago and has come now is an event like any other, so it counts for the workspace. That and who brought an account take turns with a read of the same site.
    expect(vi.mocked(storing).mock.calls.map(([site, , options]) => [site.id, options?.together]).sort()).toEqual(Object.values(sites).flatMap(id => [[id, true], [id, true]]).sort()); expect(vi.mocked(settlePlanned)).toHaveBeenCalledTimes(states.length);
  });

  it("goes on with the next part and the next site when something fails", async () => {
    for (const id of ["a1", "b1"]) { await makeSite(id, { retention_months: 12 }); await insert("events", { site_id: id, ts: inDays(-800), name: "old", source: "server" }); }
    alerts.mockImplementation(async site => { if (site.id === "a1") throw new Error("a rule\nthat fails"); return { fired: 1, delivered: 1 }; });
    vi.mocked(settlePlanned).mockRejectedValue(new Error("a plan that fails")); vi.mocked(dropOldSalts).mockRejectedValueOnce(new Error("no salts"));
    const entries = (await round()).sort((a, b) => a.id.localeCompare(b.id));
    expect(entries).toEqual([{ id: "a1", synced: 0, fired: 0, delivered: 0, weekly: false, errors: ["a plan that fails", "a rule\nthat fails"] }, { id: "b1", synced: 0, fired: 1, delivered: 1, weekly: false, errors: ["a plan that fails"] }]);
    expect(vi.mocked(sendWeeklyIfDue)).toHaveBeenCalledTimes(2); expect(await sql("select 1 from frondsight.events")).toEqual([]);
    expect([...said].sort()).toEqual(["[frondsight] a1: a plan that fails", "[frondsight] a1: a rule that fails", "[frondsight] b1: a plan that fails", "[frondsight] tidying: no salts"]);
  });

  it("ends when its time is up, and begins with the sites that waited longest", async () => {
    const turns: string[][] = [], ids = Array.from({ length: 20 }, (_, n) => `s${n}`);
    for (const id of ids) await makeSite(id);
    // Each takes five seconds, and 45 are there for three at once.
    alerts.mockImplementation(async site => { turns.at(-1)!.push(site.id); clock.now += 5 * SECOND; return nothing; });
    for (let n = 0; n < 6; n++) {
      turns.push([]); await round(); clock.now += MINUTE;
      expect(turns[n].length).toBeGreaterThanOrEqual(9); expect(turns[n].length).toBeLessThanOrEqual(11);
      // Nobody has a second turn before everybody had one.
      const each = ids.map(id => turns.flat().filter(turn => turn === id).length); expect(Math.max(...each) - Math.min(...each)).toBeLessThanOrEqual(1);
    }
    expect(new Set(turns.flat()).size).toBe(20);
  });

  it("does not begin with the same sites after every start", async () => {
    const ids = Array.from({ length: 12 }, (_, n) => `s${n}`), firsts = new Set<string>();
    for (const id of ids) await makeSite(id);
    alerts.mockImplementation(async () => nothing);
    for (let n = 0; n < 12; n++) { vi.resetModules(); const fresh = await import("../lib/core/scheduler.ts"); alerts.mockClear(); firsts.add((await fresh.tick()).sites[0].id); }
    expect(firsts.size).toBeGreaterThan(2);
  });

  it("does one site of a customer at a time, so many heavy ones leave room for everybody else", async () => {
    const heavy = await workspaceIn("open"), slow = Array.from({ length: 5 }, () => endless()), done: string[] = []; let going = 0, most = 0, n = 0;
    for (let i = 0; i < 5; i++) await makeSite(`a${i}`, { workspace_id: heavy });
    for (let i = 0; i < 5; i++) await makeSite(`b${i}`);
    // Whatever goes wrong here, the round has to end, or the next test finds it still at work.
    const end = () => { for (const one of slow) one.end(); }; undo.push(end);
    alerts.mockImplementation(async site => {
      if (site.workspace_id !== heavy) { done.push(site.id); return nothing; }
      most = Math.max(most, ++going); await slow[n++].work(); going--; return nothing;
    });
    const all = round();
    await until(() => done.length === 5 && going); expect([going, most]).toEqual([1, 1]);
    end();
    expect(await all).toHaveLength(10); expect(most).toBe(1);
  });

  it("gives a customer with too much to look through no more answers after five minutes", async () => {
    await makeSite("a1"); await makeSite("b1"); let answers = 0;
    alerts.mockImplementation(async site => { for (; site.id === "a1"; answers++) { await ask(site.id, "select 1"); clock.now += MINUTE; } return nothing; });
    const entries = await round();
    expect(answers).toBe(6); expect(entries.find(entry => entry.id === "a1")!.errors).toEqual(["There was too much to look through for one round. The rest has to wait for the next one."]); expect(entries.find(entry => entry.id === "b1")?.errors ?? []).toEqual([]);
  });

  it("looks for old data every ten minutes, and goes on in the next round where ten seconds were not enough", async () => {
    const old = async (n: number) => { await sql("insert into frondsight.events (site_id, ts, name, source) select 's1', now() - interval '800 days', 'old', 'server' from generate_series(1, $1::int)", [n]); }, left = async () => (await sql("select count(*)::int as n from frondsight.events"))[0].n;
    await makeSite("s1", { retention_months: 12 }); alerts.mockImplementation(async () => nothing);
    await old(1); await round(); expect(await left()).toBe(0);
    await old(1); clock.now += 9 * MINUTE; await round(); expect(await left()).toBe(1); clock.now += 2 * MINUTE; await round(); expect(await left()).toBe(0);
    // Every look that this function takes at the clock takes four seconds now, so a round is over after two or three steps.
    await old(30_000); clock.now += 11 * MINUTE;
    const now = vi.mocked(performance.now), steps = async () => { now.mockImplementation(() => { clock.now += /dropOldData/.test(new Error().stack!.split("\n").find(line => line.includes("/lib/"))!) ? 4 * SECOND : 0; return clock.now; }); await round(); now.mockImplementation(() => clock.now); return left(); };
    const first = await steps(); expect(first).toBeLessThan(30_000); expect(first).toBeGreaterThan(0);
    clock.now += MINUTE; expect(await steps()).toBeLessThan(first);
    clock.now += MINUTE; await round(); expect(await left()).toBe(0);
  });

  it("goes on where sorting a history was broken off, and the next round does not wait for that", async () => {
    alerts.mockImplementation(async () => nothing);
    for (const id of ["s1", "s2"]) {
      await makeSite(id); await insert("sessions", { site_id: id, id: `00000000-0000-4000-8000-00000000000${id[1]}`, visitor_id: "v", started_at: inDays(-3), last_at: inDays(-3), channel: "Referral", auto_channel: "Referral", referrer_host: "news.example.com" });
      await saveRules(id, [{ field: "referrer_host", op: "is", value: "news.example.com", channel: "Friends" }]);
    }
    const channel = async (id = "s1") => (await sql("select s.channel, x.unsorted_at as note from frondsight.sessions s join frondsight.sites x on x.id = s.site_id where x.id = $1", [id]))[0];
    // In the first minute somebody is at it already.
    await round(); expect((await channel()).channel).toBe("Referral");
    await sql("update frondsight.sites set unsorted_at = now() - case id when 's1' then interval '71 seconds' else interval '61 seconds' end");
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); await client.query("begin; select 1 from frondsight.sessions where site_id = 's1' for update");
    startScheduler(); await pass(5 * SECOND);
    // The site that waits longest takes its time, and the other one is done before it.
    await until(async () => (await channel("s2")).note === null); expect(await channel("s2")).toEqual({ channel: "Friends", note: null });
    await until(async () => (await admin("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount);
    const before = came().sites; await pass(2 * MINUTE); expect(came().sites).toBe(before + 2); expect((await channel()).channel).toBe("Referral");
    await client.query("rollback"); await client.end();
    await until(async () => (await channel()).note === null); expect(await channel()).toEqual({ channel: "Friends", note: null }); expect(said).toEqual([]);
  });
});

describe("a site that is new among many others", () => {
  /** How many events Postgres believes that a site has. By that it decides how to answer. */
  const believed = async (id: string) => (await sql("explain (format json) select 1 from frondsight.events where site_id = $1", [id]))[0]["QUERY PLAN"][0].Plan["Plan Rows"] as number;
  const fill = (id: string, n: number) => sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id) select $1, now() - i * interval '1 minute', '$pageview', 'browser', 'v' || i, md5($1 || i / 4)::uuid from generate_series(1, $2::int) i", [id, n]);
  const others = async () => { await makeSite("old"); await fill("old", 20_000); await sql("analyze frondsight.events"); for (const [id, n] of [["s1", 6_000], ["s2", 400]] as const) { await makeSite(id); await fill(id, n); } expect(await believed("s2")).toBeLessThan(200); };

  it("is not taken for an empty one for long, and nobody looks again because of a small one", async () => {
    await others(); vi.mocked(evaluateAlerts).mockImplementation(async () => ({ fired: 0, delivered: 0 }));
    await getToKnow("s2"); expect(await believed("s2")).toBeLessThan(200);
    for (const go of [async () => { undo.push(hostedOn()); await tick(); }, async () => { undo.splice(0).forEach(back => back()); await tick(); }]) {
      await reset(); await others(); await go();
      expect(await believed("s1")).toBeGreaterThan(3_000); expect(await believed("s2")).toBeGreaterThan(50);
    }
  });

  it("has its history sorted all the same", async () => {
    await makeSite("old"); const visits = (id: string, n: number) => sql("insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, channel, auto_channel, referrer_host) select $1, md5($1 || i)::uuid, 'v' || i, now() - i * interval '1 minute', now(), 'Referral', 'Referral', 'news.example.com' from generate_series(0, $2::int - 1) i", [id, n]);
    await visits("old", 5_000); await fill("old", 20_000); await sql("analyze frondsight.events, frondsight.sessions"); await makeSite("s1"); await visits("s1", 7_500); await fill("s1", 30_000);
    await saveRules("s1", [{ field: "referrer_host", op: "is", value: "news.example.com", channel: "Friends" }]);
    // Even when nobody can look, because the tables belong to somebody else. A join of all visits with all events would take longer than a test may.
    vi.mocked(getToKnow).mockImplementationOnce(async () => {}); expect(await applyRules("s1")).toBe(7_500);
    expect(await sql("select site_id, channel, count(*)::int as n from frondsight.events group by 1, 2 order by 1, 2")).toEqual([{ site_id: "old", channel: null, n: 20_000 }, { site_id: "s1", channel: "Friends", n: 29_999 }, { site_id: "s1", channel: null, n: 1 }]);
  });
});

describe("what a site no longer keeps", () => {
  const NOW = at("2026-12-23T12:00:00Z"), OLD = "2025-12-20T12:00:00Z", KEPT = "2025-12-24T12:00:00Z", id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const session = (n: number, when: string, extra = {}) => insert("sessions", { site_id: "s1", id: id(n), visitor_id: `v${n}`, started_at: when, last_at: when, channel: "Friends", auto_channel: "Referral", referrer_host: "news.example.com", utm_campaign: "123456789", campaign_id: "123456789", auto_campaign: true, entry_path: "/p", ...extra });
  const event = (name: string, when: string, extra = {}) => insert("events", { site_id: "s1", ts: when, name, source: "browser", ...extra });
  const lead = (n: number, extra = {}) => insert("leads", { site_id: "s1", id: `s:${n}`, source: "server", at: OLD, kind: "Lead", kind_key: "lead", visitor_id: `v${n}`, session_id: id(n), ...extra }).then(() => event("lead", OLD, { visitor_id: `v${n}`, session_id: id(n), dedupe_key: `l:s:${n}` }));

  it("goes in steps, and a lead takes along where its visit came from", async () => {
    const site = await makeSite("s1", { retention_months: 12 }); await makeSite("s2");
    // More than fit into one step, of everything.
    await sql(`insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, channel, auto_channel, entry_path) select x, md5(x || i)::uuid, 'w' || i, $1, $1, 'Direct', 'Direct', '/' || i from generate_series(1, 5200) i, unnest(array['s1', 's2']) x`, [OLD]);
    await sql("insert into frondsight.leads (site_id, id, source, at, kind, kind_key, visitor_id, session_id) select site_id, 's:w' || visitor_id, 'server', started_at, 'Lead', 'lead', visitor_id, id from frondsight.sessions where substr(visitor_id, 2)::int <= 1100");
    await sql("insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, dedupe_key) select site_id, at, 'lead', 'server', visitor_id, session_id, 'l:' || id from frondsight.leads union all select site_id, started_at, '$pageview', 'browser', visitor_id, id, null from frondsight.sessions");
    await session(1, OLD); await lead(1); await session(2, KEPT); await lead(2); await event("$pageview", KEPT, { session_id: id(2) });
    // It was given an origin of its own, because the visit is somebody else's.
    await session(3, OLD); await lead(3, { channel: "Partner", auto_channel: "Partner", landing_path: "/own" });
    await event("paid", OLD, { revenue: 5, session_id: id(1), visitor_id: "v1" }); await event("paid", OLD, { revenue: 0 }); await event("subscription_ended", OLD, { source: "stripe" });
    const others = await sql("select name, count(*)::int as n from frondsight.events where site_id = 's2' group by 1 order by 1");
    expect(await dropOldData(site, NOW)).toBe(5_200 * 2 + 2);
    expect(await sql("select l.id, l.visitor_id, l.session_id, l.channel, l.auto_channel, l.referrer_host, l.utm_campaign, l.campaign_id, l.landing_path, e.visitor_id as event_visitor, e.session_id as event_session from frondsight.leads l join frondsight.events e on e.site_id = l.site_id and e.dedupe_key = 'l:' || l.id where l.site_id = 's1' and l.id not like 's:w%' order by 1")).toEqual([
      { id: "s:1", visitor_id: null, session_id: null, channel: "Friends", auto_channel: "Referral", referrer_host: "news.example.com", utm_campaign: "123456789", campaign_id: "123456789", landing_path: "/p", event_visitor: null, event_session: null },
      { id: "s:2", visitor_id: "v2", session_id: id(2), channel: null, auto_channel: null, referrer_host: null, utm_campaign: null, campaign_id: null, landing_path: null, event_visitor: "v2", event_session: id(2) },
      { id: "s:3", visitor_id: null, session_id: null, channel: "Partner", auto_channel: "Partner", referrer_host: null, utm_campaign: null, campaign_id: null, landing_path: "/own", event_visitor: null, event_session: null },
    ]);
    expect(await sql("select count(*)::int as n, count(session_id)::int as visits, count(distinct landing_path)::int as pages from frondsight.leads where site_id = 's1' and id like 's:w%'")).toEqual([{ n: 1_100, visits: 0, pages: 1_100 }]);
    expect(await sql("select name, count(*)::int as n from frondsight.events where site_id = 's1' group by 1 order by 1")).toEqual([{ name: "$pageview", n: 1 }, { name: "lead", n: 1_103 }, { name: "paid", n: 2 }, { name: "subscription_ended", n: 1 }]);
    expect(await sql("select visitor_id from frondsight.sessions where site_id = 's1'")).toEqual([{ visitor_id: "v2" }]);
    expect(await sql("select name, count(*)::int as n from frondsight.events where site_id = 's2' group by 1 order by 1")).toEqual(others); expect(await dropOldData(site, NOW)).toBe(0);
  });

  it("stops when its time is up, and no visit goes before its leads know where it came from", async () => {
    const site = await makeSite("s1", { retention_months: 12 });
    await sql("insert into frondsight.sessions (site_id, id, visitor_id, started_at, last_at, channel) select 's1', md5('s1' || i)::uuid, 'w' || i, $1, $1, 'Email' from generate_series(1, 2500) i", [OLD]);
    await sql("insert into frondsight.leads (site_id, id, source, at, kind, kind_key, visitor_id, session_id) select site_id, 's:' || visitor_id, 'server', started_at, 'Lead', 'lead', visitor_id, id from frondsight.sessions");
    const state = async () => (await sql("select (select count(*)::int from frondsight.sessions) as visits, count(session_id)::int as waiting, count(channel)::int as told from frondsight.leads"))[0], tick = () => vi.mocked(performance.now).mockImplementation(() => (clock.now += 1));
    tick(); expect(await dropOldData(site, NOW, 0)).toBe(0); expect(await state()).toEqual({ visits: 2_500, waiting: 1_500, told: 1_000 });
    await dropOldData(site, NOW, 0); expect(await state()).toEqual({ visits: 2_500, waiting: 500, told: 2_000 });
    expect(await dropOldData(site, NOW)).toBe(2_500); expect(await state()).toEqual({ visits: 0, waiting: 0, told: 2_500 });
  });

  it("does not lose where a lead came from that is tied to an old visit in the same moment", async () => {
    const site = await makeSite("s1", { retention_months: 12 }); await session(1, OLD); await session(2, OLD); await event("$pageview", OLD);
    // Somebody ties a lead to the visit after the leads were looked through, while the first event is being deleted.
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); await client.query("begin; select 1 from frondsight.events for update");
    const drop = dropOldData(site, NOW);
    await until(async () => (await admin("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount);
    await lead(1); await client.query("commit"); await client.end();
    expect(await drop).toBe(2); expect(await sql("select visitor_id from frondsight.sessions")).toEqual([{ visitor_id: "v1" }]);
    expect(await dropOldData(site, NOW)).toBe(1); expect(await sql("select channel, landing_path, session_id from frondsight.leads")).toEqual([{ channel: "Friends", landing_path: "/p", session_id: null }]);
  });

  it("does not take a day too many at the end of a month, and what comes in is turned away by the same day", async () => {
    const all = ["02-27", "02-28", "03-01", "03-02", "03-03", "03-04"], noon = (day: string) => `2026-${day}T12:00:00Z`;
    const days = async (months: number, now: string) => {
      await sql("delete from frondsight.events"); await sql("update frondsight.sites set gone_until = null"); for (const day of all) await event("x", noon(day)); await dropOldData({ id: "s1", retention_months: months }, at(now));
      const [{ first }] = await sql("select to_char(min(ts), 'MM-DD') as first from frondsight.events"); expect(all.find(day => !tooOld({ retention_months: months }, { ts: at(noon(day)), name: "x" }, at(now)))).toBe(first); return first;
    };
    undo.push(hostedOn()); await makeSite("s1");
    expect(await days(1, "2026-03-31T00:00:00Z")).toBe("02-28"); expect(await days(1, "2026-04-02T00:00:00Z")).toBe("03-02"); expect(await days(24, "2028-02-29T13:00:00Z")).toBe("02-28"); expect(await days(1, "2026-03-28T13:00:00Z")).toBe("02-28");
  });

  const person = (name: string, seen: string | null) => insert("users", { site_id: "s1", id: name, account_id: "acme", first_seen_at: "2024-01-01", last_seen_at: seen });
  const people = async () => (await sql("select site_id || ' ' || id as who from frondsight.users order by 1")).map(row => row.who);
  const left = async () => (await sql("select r.name, f.account_id, f.since from frondsight.alert_firings f join frondsight.alert_rules r on r.id = f.rule_id order by 1, 2, 3")).map(row => `${row.name} ${row.account_id} ${row.since.toISOString().slice(0, 10)}`);
  async function past() {
    const site = await makeSite("s1", { retention_months: 12 }); await makeSite("s2", { retention_months: 12 }); await insert("users", { site_id: "s2", id: "gone", last_seen_at: OLD });
    for (const [name, seen] of [["gone", OLD], ["seen", KEPT], ["paid", OLD], ["lead", OLD], ["unknown", null]] as const) await person(name, seen);
    await event("login", OLD, { user_id: "gone" }); await event("paid", OLD, { user_id: "paid", account_id: "acme", revenue: 5 }); await event("lead", OLD, { user_id: "lead" });
    for (const [account, extra] of [["acme", {}], ["quiet", {}]] as const) await insert("accounts", { site_id: "s1", id: account, created_at: "2025-01-01T12:00:00Z", ...extra });
    await event("login", OLD, { account_id: "quiet" });
    const rule = async (name: string, kind: string, config: unknown) => (await insert("alert_rules", { site_id: "s1", name, kind, config, created_at: "2024-01-01" })).id as string, fired = (rule_id: string, account_id: string, dedupe: string, since: string, fired_at = "2025-12-21") => insert("alert_firings", { rule_id, site_id: "s1", account_id, dedupe, since, fired_at });
    const stuck = await rule("stuck", "stuck", { after: "created", until: { name: "upgrade" }, hours: 24 }), none = await rule("no payment", "quiet", { event: { name: "paid" }, days: 1 }), idle = await rule("idle", "quiet", { event: "any", days: 1 });
    await fired(stuck, "acme", "once", "2025-01-01T12:00:00Z"); await fired(stuck, "erased", "once", "2025-01-01T12:00:00Z"); await fired(stuck, "quiet", "once", "2025-01-01T12:00:00Z", "2026-01-01");
    await fired(none, "acme", at(OLD).toISOString(), OLD); await fired(none, "acme", at("2025-06-01").toISOString(), "2025-06-01");
    await fired(idle, "acme", at(OLD).toISOString(), OLD); await fired(idle, "quiet", at(OLD).toISOString(), OLD); await fired(idle, "quiet", at("2025-12-22").toISOString(), "2025-12-22", "2025-12-24");
    return site;
  }

  it("is only visits and events on an install of your own", async () => {
    const site = await past(), before = [await people(), await left()];
    expect(await dropOldData(site, NOW)).toBe(2); expect([await people(), await left()]).toEqual(before);
  });

  it("is also people who were not seen since and alerts that went out on a hosted one, but no alert comes again for that", async () => {
    undo.push(hostedOn()); const site = await past();
    // The number is about visits and events. People stay with a payment, with a lead, and when nobody knows how long ago they were here.
    expect(await dropOldData(site, NOW)).toBe(2); expect(await people()).toEqual(["s1 lead", "s1 paid", "s1 seen", "s1 unknown", "s2 gone"]);
    // The event of an alert is still there, or the account was told about once and for all, or it is not that old. Everything else is forgotten.
    expect(await left()).toEqual(["idle acme 2025-12-20", "idle quiet 2025-12-22", "no payment acme 2025-12-20", "stuck acme 2025-01-01", "stuck quiet 2025-01-01"]);
    vi.mocked(evaluateAlerts).mockClear(); expect(await evaluateAlerts(site)).toEqual({ fired: 0, delivered: 0 });
  });

  it("is whoever was only named by a payment, once neither that nor a subscription of theirs is here", async () => {
    undo.push(hostedOn()); const site = await makeSite("s1", { retention_months: 12 }), named = (id: string, account_id: string | null) => insert("users", { site_id: "s1", id, account_id });
    for (const [id, account] of [["refunded", null], ["left", "acme"], ["paid", null], ["trial", "beta"]] as const) await named(id, account);
    await event("checkout_paid", OLD, { user_id: "paid", revenue: 5, source: "polar" }); await insert("subscriptions", { site_id: "s1", id: "po:sub", customer_id: "polar:c1", account_id: "beta", status: "trial", source: "polar", currency: "USD", monthly: 5, started_at: OLD });
    await dropOldData(site, NOW); expect(await people()).toEqual(["s1 paid", "s1 trial"]);
  });

  it("lets somebody stay who comes back in the same moment", async () => {
    undo.push(hostedOn()); const site = await makeSite("s1", { retention_months: 12 }); await person("back", OLD); await person("gone", OLD);
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); await client.query("begin; update frondsight.users set last_seen_at = '2026-12-23' where id = 'back'");
    const drop = dropOldData(site, NOW);
    await until(async () => (await admin("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount);
    await client.query("commit"); await client.end(); await drop; expect(await people()).toEqual(["s1 back"]);
  });
});

describe("what is asked from outside", () => {
  const ask = (path: string, headers: Record<string, string> = {}) => new Request(`http://localhost${path}`, { headers }), signed = { authorization: "Bearer cron-secret" };
  beforeEach(() => { vi.stubEnv("CRON_SECRET", "cron-secret"); undo.push(() => vi.unstubAllEnvs()); });

  it("cron does one round of every loop on a hosted install, and says when somebody else is at all of them", async () => {
    undo.push(hostedOn()); await makeSite("s1"); vi.mocked(evaluateAlerts).mockImplementation(async () => ({ fired: 2, delivered: 1 }));
    expect((await cron(ask("/api/cron"))).status).toBe(401); expect(came()).toEqual({ sources: 0, stripe: 0, sites: 0, care: 0 });
    const answer = await cron(ask("/api/cron", signed)); expect(answer.status).toBe(200); expect(await answer.json()).toEqual({ sites: [{ id: "s1", synced: 0, errors: [], fired: 2, delivered: 1, weekly: false }] });
    expect(came()).toEqual({ sources: 1, stripe: 1, sites: 1, care: 1 }); expect(vi.mocked(syncSource)).not.toHaveBeenCalled();
    for (const loop of ["sources", "stripe", "sites", "care", "chores", "calls"]) await sql("insert into frondsight.leases values ($1, 'x', now() + interval '1 minute')", [`loop:${loop}`]);
    expect(await (await cron(ask("/api/cron", signed))).json()).toEqual({ busy: true, sites: [] });
    await sql("delete from frondsight.leases where name = 'loop:care'"); vi.mocked(careForWorkspaces).mockRejectedValueOnce(new Error("no")); await expect(cron(ask("/api/cron", signed))).rejects.toThrow("no");
  });

  it("cron makes the indexes that a start leaves undone where the host puts it to sleep, and nowhere else", async () => {
    const there = async () => (await sql("select 1 from pg_indexes where schemaname = 'frondsight' and indexname = 'events_paid_account'")).length; vi.spyOn(console, "log").mockImplementation(() => {}); await sql("drop index frondsight.events_paid_account");
    try {
      await cron(ask("/api/cron", signed)); expect(await there()).toBe(0); vi.stubEnv("VERCEL", "1");
      await sql("insert into frondsight.leases values ('tick', 'x', now() + interval '1 minute')"); expect(await (await cron(ask("/api/cron", signed))).json()).toEqual({ busy: true, sites: [] }); expect(await there()).toBe(0);
      await sql("delete from frondsight.leases"); await cron(ask("/api/cron", signed)); expect(await there()).toBe(1);
    } finally { await makeIndexes(); }
  });

  it("health says when each loop last came round, and that one is late", async () => {
    const work = async (path = "/api/health?work") => { const answer = await health(ask(path)); return [answer.status, await answer.json()]; };
    // An install of your own answers as it always did.
    expect(await work()).toEqual([200, { ok: true }]);
    undo.push(hostedOn());
    expect(await work()).toEqual([503, { ok: false, work: { sources: null, stripe: null, sites: null, care: null, chores: null, calls: null } }]); expect(await work("/api/health")).toEqual([200, { ok: true }]);
    await makeSite("s1"); await tick();
    const [status, body] = await work(); expect([status, body.ok, Object.keys(body.work)]).toEqual([200, true, ["sources", "stripe", "sites", "care", "chores", "calls"]]);
    for (const time of Object.values(body.work as Record<string, string>)) expect(Math.abs(Date.parse(time) - Date.now())).toBeLessThan(10 * SECOND);
    await sql("update frondsight.leases set until = now() - interval '29 minutes' where name = 'round:care'"); expect((await work())[0]).toBe(200);
    await sql("update frondsight.leases set until = now() - interval '31 minutes' where name = 'round:care'"); expect(await work("/api/health?work&host")).toEqual([503, expect.objectContaining({ ok: false, host: null })]);
    // The answer without it is about this process, so Docker does not end the pages when the worker stands still.
    expect(await work("/api/health")).toEqual([200, { ok: true }]);
  });

  it("an install of your own still does everything in one round, and none of the loops", async () => {
    await makeSite("s1", { retention_months: 12 }); await makeSite("s2"); await insert("sources", { site_id: "s1", name: "DB", url_env: "ELSEWHERE", mapping: {} });
    await insert("events", { site_id: "s1", ts: inDays(-800), name: "old", source: "server" }); vi.mocked(evaluateAlerts).mockRejectedValueOnce(new Error("a rule that fails"));
    startScheduler(); expect([...clock.once].map(timer => timer.at - clock.now)).toEqual([5 * SECOND]); expect([...clock.every].map(timer => timer.ms)).toEqual([5 * MINUTE, 10 * SECOND]); expect(lastRound()).toBeUndefined();
    await pass(5 * SECOND, 0); await until(() => said.length); expect(lastRound()).toBeInstanceOf(Date);
    expect(said).toEqual(["[frondsight] s1: a rule that fails"]); expect(vi.mocked(syncSource)).toHaveBeenCalledTimes(1); expect(await sql("select 1 from frondsight.events")).toEqual([]);
    expect(came()).toEqual({ sources: 0, stripe: 0, sites: 1, care: 0 }); expect(await sql("select name from frondsight.leases")).toEqual([]);
    // Small work does not wait for the next round, and /api/cron does it for those who have no process that keeps running.
    vi.mocked(runChores).mockClear(); await pass(5 * SECOND, 0); await until(() => vi.mocked(runChores).mock.calls.length === 2); expect(vi.mocked(runChores).mock.calls).toEqual([["quick"], ["outside"]]);
    expect(await tick()).toEqual({ sites: [{ id: "s1", synced: 3, errors: [], fired: 0, delivered: 0, weekly: false }, { id: "s2", synced: 0, errors: [], fired: 0, delivered: 0, weekly: false }] });
    expect(vi.mocked(runChores)).toHaveBeenCalledTimes(2);
    expect((await (await cron(ask("/api/cron", signed))).json()).sites).toHaveLength(2); expect(vi.mocked(runChores).mock.calls.slice(2)).toEqual([["quick"], ["outside"]]);
    // Sorting that was broken off goes on in the round, and is done when the round is.
    await insert("sessions", { site_id: "s2", id: "00000000-0000-4000-8000-000000000001", visitor_id: "v", started_at: inDays(-3), last_at: inDays(-3), channel: "Referral", auto_channel: "Referral", referrer_host: "news.example.com" });
    await saveRules("s2", [{ field: "referrer_host", op: "is", value: "news.example.com", channel: "Friends" }]); await sql("update frondsight.sites set unsorted_at = now() - interval '61 seconds' where id = 's2'");
    await tick(); expect(await sql("select s.channel, x.unsorted_at from frondsight.sessions s join frondsight.sites x on x.id = s.site_id")).toEqual([{ channel: "Friends", unsorted_at: null }]);
  });
});
