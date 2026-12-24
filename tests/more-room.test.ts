/**
 * The best day of a site: once a year a month goes on far beyond its plan by itself. Everything here is about what is stored
 * and what is turned away, because a mistake in it loses the visits of a customer, or lets one of them fill the disk of all.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { POST } from "../app/api/e/route.ts";
import { planView } from "../lib/billing/plan-view.ts";
import { tx } from "../lib/core/db.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { launching } from "../lib/usage/launch.ts";
import { EVENT_BYTES, refusal, written, type From } from "../lib/usage/meter.ts";
import { forgetStanding, standing } from "../lib/workspace/standing.ts";

vi.mock("next/server", () => ({ after: () => {} }));
const disk = vi.hoisted(() => ({ shares: [10], asked: 0 }));
vi.mock("../lib/core/disks.ts", () => ({ disks: async () => { disk.asked++; return disk.shares.map(share => ({ place: ".data", size: 1e12, share })); } }));

let off = () => {};
beforeEach(async () => { await written(true); await reset(); forgetAll(); off = hostedOn(); Object.assign(disk, { shares: [10], asked: 0 }); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { off(); off = () => {}; vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(stop);

const M = 1_000_000, STARTER = { plan: "starter", events: 100_000 }, FROMS: From[] = ["browser", "key", "database", "payments"];
const monthOfNow = () => new Date().toISOString().slice(0, 7), dayOfNow = () => new Date().toISOString().slice(0, 10);
/** As if this were another process, which knows nothing of what this one was told a moment ago. */
function forgetAll() { const holder = globalThis as any; holder.__frondsightMeter?.seen.clear(); holder.__frondsightLaunches?.clear(); }
/** A workspace with a plan that is paid and no launch yet, and its site. */
async function open(plan: Record<string, unknown> = STARTER, extra: Record<string, unknown> = {}, state: Parameters<typeof workspaceIn>[0] = "active") {
  const workspace = await workspaceIn(state, { trial_ends_at: inDays(-90), created_at: inDays(-100), self_lifted_at: null, ...extra }, plan), site = `s-${workspace.slice(0, 8)}`;
  await makeSite(site, { workspace_id: workspace, hostnames: ["acme.com", "com.example.shop"] });
  return { workspace, site };
}
/** What this month has taken in so far. */
async function used(workspace: string, events: number, browser = events, bytes = 0, day = dayOfNow()) {
  await sql(`insert into frondsight.usage (workspace_id, day, events, browser, bytes, browser_bytes) values ($1, $2, $3, $4, $5, $6)
    on conflict (workspace_id, day) do update set events = excluded.events, browser = excluded.browser, bytes = excluded.bytes, browser_bytes = excluded.browser_bytes`, [workspace, day, events, browser, bytes, browser ? bytes : 0]);
  (globalThis as any).__frondsightMeter.seen.clear();
}
const hit = (site: string, more: object = {}) => ({ s: site, n: "$pageview", u: "https://acme.com/", k: randomUUID(), ...more });
const post = async (body: object, ip = 1) => { const answer = await POST(new Request("http://localhost/api/e", { method: "POST", headers: from(`10.0.${ip >> 8}.${ip & 255}`), body: JSON.stringify(body) })); return `${answer.status} ${answer.headers.get("x-frondsight")}`; };
const stored = async (site: string) => (await sql("select count(*)::int as n from frondsight.events where site_id = $1", [site]))[0].n;
const refusedOf = async (workspace: string) => { await written(true); return (await sql("select coalesce(sum(refused), 0)::int as n from frondsight.usage where workspace_id = $1", [workspace]))[0].n; };
const liftedAt = async (workspace: string) => (await sql("select self_lifted_at as at from frondsight.workspaces where id = $1", [workspace]))[0].at as Date | null;
const notes = async () => (await sql("select text from frondsight.operator_notes where key like 'launch %' order by key")).map(({ text }) => text as string);
const turnedAway = async (site: { workspace: string; site: string }, way: From, at?: Date) => !!(await refusal({ id: site.site, workspace_id: site.workspace }, way, at));

describe("a launch that goes well", () => {
  it("stores the very page view that would have been turned away, and goes on up to ten times the plan", async () => {
    const { workspace, site } = await open(); await used(workspace, 299_999);
    expect(await post(hit(site), 1)).toBe("202 ok"); expect(await stored(site)).toBe(1); expect(await liftedAt(workspace)).toBeNull(); expect(disk.asked).toBe(0);
    expect(await post(hit(site), 2)).toBe("202 ok"); expect(await stored(site)).toBe(2); expect(Date.now() - +(await liftedAt(workspace))!).toBeLessThan(60_000);
    expect(await notes()).toEqual([`Workspace ${workspace} went far beyond its plan in ${monthOfNow()}, so visits to its sites are counted up to 1,000,000 events in that month. This happens by itself once a year, and there is nothing to do unless the visits look made up.`]);
    await written(true); await used(workspace, 999_999); await post(hit(site), 3); expect(await stored(site)).toBe(3); await post(hit(site), 4); await post(hit(site), 5); expect(await stored(site)).toBe(3);
    expect(await refusedOf(workspace)).toBe(2); expect(await notes()).toHaveLength(1);
  });
  it("stores a whole list from an app that arrives in that moment", async () => {
    const { workspace, site } = await open(); await used(workspace, 299_999);
    const list = Array.from({ length: 5 }, (_, i) => hit(site, { u: "app://com.example.shop/home", vid: "a".repeat(20), ago: i * 1_000 }));
    expect(await post(list)).toMatch(/^202 /); expect(await stored(site)).toBe(5); expect(await liftedAt(workspace)).not.toBeNull();
  });
  it("counts the room that large events take in the same way", async () => {
    const { workspace, site } = await open(); await used(workspace, 1_000, 1_000, 300_000 * EVENT_BYTES);
    await post(hit(site)); expect(await stored(site)).toBe(1); expect(await liftedAt(workspace)).not.toBeNull();
    await written(true); await used(workspace, 1_000, 1_000, M * EVENT_BYTES); await post(hit(site), 2); expect(await stored(site)).toBe(1);
  });
  it("leaves everything else at three times the plan, however far the visits go", async () => {
    // Each of these fills the month by itself: visits for the browser, and events of servers for the rest.
    const table = async (roomy: boolean) => {
      const rows: string[] = [];
      for (const times of [2.99, 3, 3.1, 9.99, 10]) for (const way of FROMS) {
        disk.shares = [roomy ? 10 : 90]; const one = await open(); await used(one.workspace, times * 100_000, way === "browser" ? times * 100_000 : 0);
        if (way !== "browser" && roomy) await turnedAway(one, "browser");
        rows.push(`${times} ${way} ${(await turnedAway(one, way)) ? "no" : "yes"}`);
      }
      return rows;
    };
    const servers = ["key yes", "database yes", "payments yes"], gone = ["key no", "database no", "payments no"], at = (times: number, browser: string, rest: string[]) => [`browser ${browser}`, ...rest].map(what => `${times} ${what}`);
    // Payments have room for ten thousand more.
    expect(await table(true)).toEqual([...at(2.99, "yes", servers), ...at(3, "yes", ["key no", "database no", "payments yes"]), ...at(3.1, "yes", gone), ...at(9.99, "yes", gone), ...at(10, "no", gone)]);
    expect(await table(false)).toEqual([...at(2.99, "yes", servers), ...at(3, "no", ["key no", "database no", "payments yes"]), ...at(3.1, "no", gone), ...at(9.99, "no", gone), ...at(10, "no", gone)]);
  });
  it("gives every plan its own room, and is not used up where it would give none", async () => {
    const most = async (events: number) => {
      const one = await open({ plan: events > M ? null : "scale", events }); let low = events * 3, high = events * 12;
      await used(one.workspace, low); if (await turnedAway(one, "browser")) return [low, !!(await liftedAt(one.workspace))];
      while (high - low > 1) { const middle = Math.floor((low + high) / 2); await used(one.workspace, middle); if (await turnedAway(one, "browser")) high = middle; else low = middle; }
      return [high, !!(await liftedAt(one.workspace))];
    };
    expect(await Promise.all([100_000, 500_000, M, 2 * M].map(most))).toEqual([[M, true], [5 * M, true], [10 * M, true], [10 * M, true]]);
    expect([await most(5 * M), await most(10 * M)]).toEqual([[15 * M, false], [30 * M, false]]);
    // The operator has made as much room already, and in the month of the trial there is as much without a launch.
    for (const extra of [{ lifted_until: inDays(3) }, { trial_ends_at: new Date() }]) { const one = await open(STARTER, extra); await used(one.workspace, M); expect(await turnedAway(one, "browser")).toBe(true); expect(await liftedAt(one.workspace)).toBeNull(); }
  });
  it("lets the sites send ten thousand page views a minute, and says it when even that is too much", async () => {
    const { workspace, site } = await open(STARTER, { self_lifted_at: new Date() }), said = vi.mocked(console.warn), empty = (name: "siteHits" | "launchHits") => (limits[name] as any).buckets.set(workspace, { tokens: -M, at: Date.now() });
    expect([(limits.siteHits as any).perMinute, (limits.launchHits as any).perMinute]).toEqual([6_000, 10_000]);
    empty("siteHits"); expect(await post(hit(site))).toBe("202 ok"); expect(await launching(workspace)).toBe(true);
    empty("launchHits"); expect(await post(hit(site))).toBe("429 site-full"); expect(await post([hit(site, { u: "app://com.example.shop/home", vid: "a".repeat(20) })])).toMatch(/^429 /); expect(said.mock.calls.flat().join("\n")).toContain(`${site}: more than 10,000 browser events in a minute`);
    const other = await open(); expect(await launching(other.workspace)).toBe(false); (limits.siteHits as any).buckets.set(other.workspace, { tokens: -M, at: Date.now() }); expect(await post(hit(other.site))).toBe("429 site-full");
  });
  it("says on the pages what is true: before it, during it, and at its end", async () => {
    const { workspace, site } = await open(), says = async () => { const { month, banner } = await planView(workspace, "admin"); return [month!.text, month!.full, banner?.step?.label]; }, end = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    const made = `This month went far beyond the plan, so we made room: up to 1,000,000 events until ${end}. That happens by itself once a year. For more, choose a larger plan.`;
    await used(workspace, 299_999); expect(await says()).toEqual(["299,999 events this month, and the plan holds 100,000. Up to 300,000 are taken in, and nothing costs extra.", false, "Choose a larger plan"]);
    // The next page view makes the room, so nothing has stopped.
    await used(workspace, 300_000); expect(await says()).toEqual([made, false, "Choose a larger plan"]); await post(hit(site)); expect(await liftedAt(workspace)).not.toBeNull(); expect(await says()).toEqual([made, false, "Choose a larger plan"]);
    await written(true); await used(workspace, M); expect((await says())[0]).toMatch(/^1,000,000 events this month, and the plan holds 100,000\. Visits are turned away until 1 /);
  });
});

describe("no room is made", () => {
  const NO: [string, () => Promise<{ workspace: string; site: string }>][] = [
    ["in a trial", () => open({}, { trial_ends_at: inDays(5), created_at: inDays(-9) }, "trial")],
    ["for a plan that is a gift", () => open({ status: "canceled" }, { gift_plan: "starter" })],
    ["for a gift that is larger than the plan", () => open(STARTER, { gift_plan: "growth" })],
    ["while a payment is open", () => open({ ...STARTER, past_due_since: inDays(-2) }, {}, "past_due")],
    ["before the first payment", () => open({ ...STARTER, status: "trialing" })],
    ["while somebody floods one of the sites", async () => { const one = await open(); await makeSite("flooded", { workspace_id: one.workspace, shield: "auto", shield_until: inDays(1) }); return one; }],
    ["while the protection of one of the sites is on", async () => { const one = await open(); await sql("update frondsight.sites set shield = 'on' where id = $1", [one.site]); return one; }],
    ["when the disk of the server is getting full", async () => { disk.shares = [12, 71]; return open(); }],
    ["a second time in the same year", () => open(STARTER, { self_lifted_at: inDays(-100) })],
  ];
  it.each(NO)("%s", async (_, make) => {
    const one = await make(), before = await liftedAt(one.workspace), { ceiling } = await standing(one.workspace); await used(one.workspace, ceiling!);
    await post(hit(one.site)); expect(await stored(one.site)).toBe(0); expect(await refusedOf(one.workspace)).toBe(1); expect(await liftedAt(one.workspace)).toEqual(before); expect(await notes()).toEqual([]);
    const { month } = await planView(one.workspace, "admin"); expect([month!.full, month!.text]).toEqual([true, expect.stringMatching(/(Visits are turned away|Nothing more is taken in) until 1 /)]);
  });
  it("and nothing of that lasts longer than it has to", async () => {
    for (const shield of [{ shield: "auto", shield_until: inDays(-1) }, { shield: "off", shield_until: inDays(1) }, { shield: "on", closed_at: inDays(-1) }]) {
      const one = await open(); await makeSite(`other-${one.site}`, { workspace_id: one.workspace, ...shield }); await used(one.workspace, 300_000); expect(await turnedAway(one, "browser"), JSON.stringify(shield)).toBe(false);
    }
    // A disk that nobody can see, such as one of a database elsewhere, does not hold it up.
    disk.shares = []; const one = await open(); await used(one.workspace, 300_000); expect(await turnedAway(one, "browser")).toBe(false);
  });
  it("on an install that somebody runs for themselves, where there is no limit", async () => {
    const { workspace, site } = await open(); await used(workspace, 5 * M); off(); off = () => {}; await post(hit(site)); expect(await stored(site)).toBe(1); expect([await liftedAt(workspace), await launching(workspace), disk.asked]).toEqual([null, false, 0]);
  });
  it("is asked about once a minute, however many are turned away", async () => {
    disk.shares = [90]; const one = await open(); await used(one.workspace, 300_000);
    for (let i = 0; i < 30; i++) await post(hit(one.site), i); expect([await stored(one.site), disk.asked]).toEqual([0, 1]);
    // Somebody has made room on the disk, and a minute later it goes on.
    disk.shares = [40]; vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 }); expect(await turnedAway(one, "browser")).toBe(false); expect(disk.asked).toBe(2);
  });
});

describe("the month of a launch", () => {
  const on = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) }); forgetAll(); };
  const early = { created_at: "2026-01-01T00:00:00Z", trial_ends_at: "2026-01-15T00:00:00Z" };

  it("is one in UTC, and what comes late from it still has its room", async () => {
    on("2027-03-31T23:59:50Z"); const one = await open(STARTER, early); await used(one.workspace, 300_000); expect(await turnedAway(one, "browser")).toBe(false); expect(await liftedAt(one.workspace)).toEqual(new Date("2027-03-31T23:59:50Z"));
    on("2027-04-01T00:00:10Z"); expect(await launching(one.workspace)).toBe(false); expect(await turnedAway(one, "browser")).toBe(false);
    const march = new Date("2027-03-31T23:59:55Z"); await used(one.workspace, 999_999, 999_999, 0, "2027-03-31"); expect(await turnedAway(one, "browser", march)).toBe(false); await used(one.workspace, M, M, 0, "2027-03-31"); expect(await turnedAway(one, "browser", march)).toBe(true);
    // April is an ordinary month.
    await used(one.workspace, 300_000); expect(await turnedAway(one, "browser")).toBe(true);
  });
  it("is never one that is over", async () => {
    on("2027-04-01T00:00:10Z"); const one = await open(STARTER, early); await used(one.workspace, 300_000, 300_000, 0, "2027-03-31"); expect(await turnedAway(one, "browser", new Date("2027-03-31T23:00:00Z"))).toBe(true); expect(await liftedAt(one.workspace)).toBeNull();
  });
  it("comes again in the same month of the next year, and not before", async () => {
    const again = async (last: string) => { on("2027-11-26T09:00:00Z"); const one = await open(STARTER, { ...early, self_lifted_at: last }); await used(one.workspace, 300_000); return !(await turnedAway(one, "browser")); };
    // A sale in November falls on another day every year, so it goes by the month.
    expect([await again("2026-12-01T00:00:00Z"), await again("2026-11-30T23:59:59Z"), await again("2026-11-27T09:00:00Z"), await again("2026-10-26T09:00:00Z")]).toEqual([false, true, true, true]);
  });
  it("goes on with a larger plan that is bought in it, at once and with the room of that plan", async () => {
    on("2027-03-10T09:00:00Z"); const one = await open(STARTER, early); await used(one.workspace, 300_000); await turnedAway(one, "browser"); await used(one.workspace, M); expect(await turnedAway(one, "browser")).toBe(true);
    await sql("update frondsight.billing set plan = 'growth', events = 500000 where workspace_id = $1", [one.workspace]); forgetStanding(one.workspace); expect(await turnedAway(one, "browser")).toBe(false);
    await used(one.workspace, 5 * M - 1); expect(await turnedAway(one, "browser")).toBe(false); await used(one.workspace, 5 * M); expect(await turnedAway(one, "browser")).toBe(true); expect(await notes()).toHaveLength(1);
  });
});

it("is made once when several processes want it in the same moment, and all of them go on", async () => {
  const one = await open(); await used(one.workspace, 300_000); let all: Promise<boolean[]>;
  await tx(async db => {
    await db.query("select 1 from frondsight.workspaces where id = $1 for update", [one.workspace]);
    // The standing is known already. Each of these stands for a process of its own, which has asked nobody yet.
    const asks: Promise<boolean>[] = []; for (let i = 0; i < 4; i++) { (globalThis as any).__frondsightLaunches.clear(); asks.push(turnedAway(one, "browser")); await vi.waitFor(() => expect((globalThis as any).__frondsightLaunches.size).toBe(1), { timeout: 10_000 }); }
    all = Promise.all(asks);
    await vi.waitFor(async () => expect((await sql("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"))[0].n).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
  });
  expect(await all!).toEqual([false, false, false, false]); expect(await notes()).toHaveLength(1); expect(await liftedAt(one.workspace)).not.toBeNull();
});
it("is tried again at once when the database was away in that moment, and the page view is not lost", async () => {
  const one = await open(); await used(one.workspace, 300_000); await standing(one.workspace); const real = await import("../lib/core/db.ts"), broken = vi.spyOn(real.pool(), "query"); let failed = 0;
  const query = broken.getMockImplementation() ?? real.pool().query.bind(real.pool()); broken.mockRestore();
  const spy = vi.spyOn(real.pool(), "query").mockImplementation(((...args: unknown[]) => { const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text; if (/self_lifted_at = \$2/.test(text) && failed++ < 1) return Promise.reject(Object.assign(new Error("terminating connection"), { code: "57P01" })); return (query as any)(...args); }) as never);
  expect(await post(hit(one.site))).toBe("202 ok"); spy.mockRestore(); expect(failed).toBeGreaterThanOrEqual(1); expect(await stored(one.site)).toBe(1); expect(await liftedAt(one.workspace)).not.toBeNull();
});
