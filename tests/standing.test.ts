import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostedOn, inDays, insert, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { ceilingIn, forgetStanding, lockedText, standing, standingOf, type Standing, type State, type BillingRow } from "../lib/workspace/standing.ts";
import type { Workspace } from "../lib/workspace/workspaces.ts";
import { refusal, refusedDays, usageByMonth, usageOf } from "../lib/usage/meter.ts";

const now = new Date("2026-12-22T12:00:00Z"), days = (n: number, from = now) => new Date(from.getTime() + n * 86_400_000), M = 1_000_000;
/** Made in January with a trial that is over, and nothing since. */
const workspace = (over: Partial<Workspace> = {}): Workspace => ({ id: "w", name: "Acme", created_at: new Date("2026-01-01T00:00:00Z"), free_plan: false, trial_ends_at: new Date("2026-01-15T00:00:00Z"), gift_plan: null, gift_until: null, lifted_until: null, suspended_at: null, suspended_for: null, ended_at: null, closed_at: null, delete_after: null, ...over });
const subscription = (over: Partial<BillingRow> = {}): BillingRow => ({ workspace_id: "w", customer_id: "cus_1", subscription_id: "sub_1", checkout_id: null, plan: "growth", interval: "month", events: 500_000, status: "active", period_end: days(20), cancel_at: null, past_due_since: null, checked_at: now, ...over });

const everything = { reports: true, collects: true }, nothing = { reports: false, collects: false }, noLimit = { limit: null, ceiling: null, past: null, history: null }, noEnd = { endedAt: null, stopsAt: null, deletesAt: null };
const starter: Partial<Standing> = { plan: "starter", limit: 100_000, ceiling: 300_000, past: 2.4 * M, history: 24 }, growth: Partial<Standing> = { plan: "growth", limit: 500_000, ceiling: 1.5 * M, past: 12 * M, history: 24 }, scale: Partial<Standing> = { plan: "scale", limit: M, ceiling: 3 * M, past: 24 * M, history: 24 };
const onFree: Partial<Standing> = { plan: null, limit: 10_000, ceiling: 10_000, past: 10_000, history: 6 };
const inTrial = { trial_ends_at: days(3) }, never = { trial_ends_at: null }, noTrial = { trial_ends_at: new Date("2026-01-01T00:00:00Z") }, freePlan = { free_plan: true, trial_ends_at: null };

const cases: [name: string, workspace: Partial<Workspace> | undefined, subscription: Partial<BillingRow> | undefined, expected: Partial<Standing>][] = [
  ["no such workspace", undefined, undefined, { state: "closed", ...nothing, ...noEnd }],
  ["closed, whatever else is true", { closed_at: days(-1), suspended_at: days(-1), ...never }, {}, { state: "closed", ...nothing, ...noEnd }],

  ["suspended during the trial", { suspended_at: days(-1), ...inTrial }, undefined, { state: "suspended", ...nothing, until: days(3), ...noEnd }],
  ["suspended on the Free plan", { suspended_at: days(-1), ...freePlan }, undefined, { state: "suspended", ...nothing, ...onFree, until: null, ...noEnd }],
  ["suspended with a plan", { suspended_at: days(-1) }, {}, { state: "suspended", ...nothing, ...growth, until: days(20), ...noEnd }],
  ["suspended, and the end came all the same", { suspended_at: days(-1), ended_at: days(-5) }, undefined, { state: "suspended", ...nothing, endedAt: days(-5), stopsAt: days(9), deletesAt: days(55) }],
  ["suspended before anything was bought", { suspended_at: days(-1), ended_at: days(-5), ...noTrial }, undefined, { state: "suspended", ...nothing, stopsAt: null, deletesAt: days(55) }],
  ["suspended, and nobody's customer", { suspended_at: days(-1), ...never }, undefined, { state: "suspended", ...nothing, ...noEnd }],

  ["a plan", {}, {}, { state: "active", ...everything, ...growth, gift: false, until: days(20), cancels: false, ...noEnd }],
  ["a plan bought during the trial, which Stripe calls trialing", inTrial, { status: "trialing", period_end: days(3) }, { state: "active", ...growth, until: days(3), cancels: false }],
  ["a plan bought on a Free workspace", freePlan, {}, { state: "active", ...everything, ...growth, gift: false, until: days(20), cancels: false, ...noEnd }],
  ["a plan that was cancelled and still runs", {}, { cancel_at: days(7) }, { state: "active", until: days(7), cancels: true }],
  ["a plan of its own size", {}, { plan: "scale", events: 5 * M }, { state: "active", plan: "scale", limit: 5 * M, ceiling: 15 * M, past: 120 * M }],
  ["a plan without a number", {}, { events: null }, { state: "active", ...growth }],
  ["a plan that nobody knows, without a number", {}, { plan: "huge", events: null }, { state: "active", ...scale, plan: null }],
  ["a gift without an end", { gift_plan: "scale" }, undefined, { state: "active", ...everything, ...scale, gift: true, until: null, cancels: false, ...noEnd }],
  ["a gift with an end", { gift_plan: "starter", gift_until: days(9) }, undefined, { state: "active", ...starter, gift: true, until: days(9), cancels: true }],
  ["a gift that is larger than the plan", { gift_plan: "scale", gift_until: days(9) }, {}, { state: "active", ...scale, gift: true, until: days(9), cancels: true }],
  ["a gift that is smaller than the plan", { gift_plan: "starter" }, {}, { state: "active", ...growth, gift: false, until: days(20) }],
  ["a gift as large as the plan", { gift_plan: "growth", gift_until: days(9) }, {}, { state: "active", ...growth, gift: false, until: days(20), cancels: false }],
  ["a gift while a payment is open", { gift_plan: "starter" }, { status: "past_due", past_due_since: days(-1) }, { state: "active", ...starter, gift: true }],
  ["a gift that nobody knows", { gift_plan: "huge" }, undefined, { state: "ended" }],

  ["an open payment", {}, { status: "past_due", past_due_since: days(-3) }, { state: "past_due", ...everything, ...growth, until: days(11), cancels: false, ...noEnd }],
  ["an open payment that Stripe calls unpaid", {}, { status: "unpaid", past_due_since: days(-3) }, { state: "past_due", until: days(11) }],
  ["an open payment that Stripe calls paused", {}, { status: "paused", past_due_since: days(-3) }, { state: "past_due", until: days(11) }],
  ["an open payment that was found just now", {}, { status: "past_due" }, { state: "past_due", until: days(14) }],
  ["an open payment on its last day", {}, { status: "past_due", past_due_since: days(-14) }, { state: "past_due", until: now }],
  ["a payment that never came", {}, { status: "past_due", past_due_since: days(-14.001) }, { state: "ended", reports: false, collects: true, ...growth, endedAt: now, stopsAt: days(14), deletesAt: days(60) }],
  ["a payment that never came on a Free workspace returns to Free", freePlan, { status: "past_due", past_due_since: days(-14.001) }, { state: "free", ...everything, ...onFree, until: null, ...noEnd }],

  ["nobody's customer", never, undefined, { state: "open", ...everything, ...noLimit, until: null, ...noEnd }],
  ["nobody's customer, after a plan it had", { ...never, ended_at: days(-100) }, { status: "canceled" }, { state: "open", ...everything, ...noLimit, ...noEnd }],

  ["the Free plan", freePlan, undefined, { state: "free", ...everything, ...onFree, until: null, ...noEnd }],
  ["the Free plan after a cancelled paid plan", freePlan, { status: "canceled" }, { state: "free", ...everything, ...onFree, until: null, ...noEnd }],
  ["the Free plan after a gift ended", { ...freePlan, gift_plan: "starter", gift_until: days(-1) }, undefined, { state: "free", ...everything, ...onFree, until: null, ...noEnd }],
  ["the Free plan whose ceiling was lifted", { ...freePlan, lifted_until: days(1) }, undefined, { state: "free", limit: 10_000, ceiling: 100_000, past: 10_000, history: 6 }],

  ["the trial", inTrial, undefined, { state: "trial", ...everything, plan: null, limit: M, ceiling: M, past: M, history: 24, until: days(3), ...noEnd }],
  ["the trial, and a checkout that nobody finished", inTrial, { status: "none", plan: null, events: null }, { state: "trial", until: days(3) }],
  ["the trial, and a first payment that failed", inTrial, { status: "incomplete_expired" }, { state: "trial", until: days(3) }],
  ["the trial, and a plan that is over already", inTrial, { status: "canceled" }, { state: "trial", ceiling: M }],

  ["no trial, and nothing bought", { ...noTrial, ended_at: days(-5) }, undefined, { state: "new", ...nothing, ...noLimit, until: null, endedAt: days(-5), stopsAt: null, deletesAt: days(55) }],
  ["no trial, and a checkout that nobody finished", noTrial, { status: "incomplete" }, { state: "new", endedAt: now, deletesAt: days(60) }],
  ["no trial, and a first payment that failed", noTrial, { status: "incomplete_expired" }, { state: "new", plan: null }],
  ["no trial, but a plan before", { ...noTrial, ended_at: days(-5) }, { status: "canceled" }, { state: "ended", collects: true, ...growth, stopsAt: days(9) }],
  ["no trial, but a gift before", { ...noTrial, ended_at: days(-5), gift_plan: "starter", gift_until: days(-5) }, undefined, { state: "ended", collects: true, ...starter }],

  ["the moment the trial is over", { trial_ends_at: now }, undefined, { state: "ended", reports: false, collects: true, plan: null, limit: M, ceiling: M, past: M, history: 24, endedAt: now, stopsAt: days(14), deletesAt: days(60) }],
  ["an old end that was found just now, which gets its full time", {}, undefined, { state: "ended", collects: true, endedAt: now, stopsAt: days(14), deletesAt: days(60) }],
  ["an end 13 days ago", { ended_at: days(-13) }, undefined, { state: "ended", collects: true, stopsAt: days(1), deletesAt: days(47) }],
  ["an end 14 days ago", { ended_at: days(-14) }, undefined, { state: "ended", ...nothing, stopsAt: now, deletesAt: days(46) }],
  ["the end of a trial, after a first payment that failed", { ended_at: days(-1) }, { status: "incomplete_expired" }, { state: "ended", plan: null, limit: M, ceiling: M }],
  ["the end of a plan and of a larger gift", { gift_plan: "scale", gift_until: days(-1) }, { status: "canceled" }, { state: "ended", ...scale, gift: true }],

  ["a plan whose ceiling was lifted", { lifted_until: days(1) }, {}, { limit: 500_000, ceiling: 5 * M, past: 12 * M }],
  ["a trial whose ceiling was lifted", { ...inTrial, lifted_until: days(1) }, undefined, { limit: M, ceiling: 10 * M, past: M }],
  ["a ceiling that was lifted until yesterday", { lifted_until: days(-1) }, {}, growth],
];

describe("standingOf", () => {
  it.each(cases)("%s", (_, row, bought, expected) => { expect(standingOf(row && workspace(row), bought && subscription(bought), true, now)).toMatchObject(expected); });

  it("is open for everybody while nothing is sold", () => {
    for (const [, row, bought] of cases) if (row && !row.closed_at && !row.suspended_at) expect(standingOf(workspace(row), bought && subscription(bought), false, now)).toMatchObject({ state: "open", ...everything, ...noLimit, ...noEnd });
  });

  it("keeps its promises for everything that can come together", () => {
    const every = <T extends object>(options: { [K in keyof T]: T[K][] }): T[] => (Object.entries(options) as [keyof T, T[keyof T][]][]).reduce<T[]>((rows, [name, values]) => rows.flatMap(row => values.map(value => ({ ...row, [name]: value }))), [{} as T]);
    const workspaces = every<Partial<Workspace>>({ free_plan: [false, true], trial_ends_at: [null, workspace().created_at, days(-100), now, days(3)], gift_plan: [null, "starter", "huge"], gift_until: [null, days(-1), days(9)], lifted_until: [null, days(1)], ended_at: [null, days(-3), days(-30)], suspended_at: [null, days(-1)], closed_at: [null, days(-1)] }).map(workspace);
    const bought = [undefined, ...every<Partial<BillingRow>>({ status: ["none", "incomplete", "incomplete_expired", "trialing", "active", "past_due", "unpaid", "paused", "canceled", "something_new"], plan: [null, "growth"], events: [null, 100_000, 5 * M], past_due_since: [null, days(-3), days(-30)], cancel_at: [null, days(2)] }).map(subscription)];
    const broken = new Set<string>(), seen = new Set<State>(); let row: Workspace, sub: BillingRow | undefined, checked = 0;
    const holds = (promise: string, kept: boolean) => { if (!kept) broken.add(`${promise}: ${JSON.stringify([row, sub])}`); };
    const time = (date: Date | null) => date?.getTime();
    for (row of workspaces) for (sub of bought) for (const billing of [true, false]) {
      const s = standingOf(row, sub, billing, now), free = standingOf({ ...row, suspended_at: null }, sub, billing, now); seen.add(s.state); checked++;
      holds("collecting without a ceiling only when open", s.state === "open" || !s.collects || (s.limit !== null && s.ceiling !== null && s.past !== null));
      holds("open has everything and no end", s.state !== "open" || (s.reports && s.collects && s.limit === null && s.ceiling === null && s.past === null && s.history === null && !s.until && !s.endedAt && !s.deletesAt));
      holds("free has 6-month history and never ends", s.state !== "free" || (s.reports && s.collects && s.limit === 10_000 && s.history === 6 && !s.until && !s.endedAt && !s.deletesAt));
      holds("a ceiling is never below the plan", s.ceiling === null || (s.limit !== null && s.ceiling >= s.limit));
      holds("nobody without a trial date or on Free ever ends", (row.trial_ends_at !== null && !row.free_plan) || (!s.endedAt && !s.stopsAt && !s.deletesAt && !["ended", "new"].includes(s.state)));
      holds("nothing ends while nothing is sold", billing || (!s.deletesAt && ["open", "suspended", "closed"].includes(s.state)));
      holds("only what is over is ever deleted", !s.deletesAt || ["ended", "new"].includes(free.state));
      holds("what is over is deleted 60 days after its end", s.state === "closed" || !["ended", "new"].includes(free.state) || (time(s.endedAt) === time(row.ended_at ?? now) && time(s.deletesAt) === time(days(60, s.endedAt!))));
      holds("collecting stops 14 days after the end", free.state !== "ended" || (time(free.stopsAt) === time(days(14, free.endedAt!)) && free.collects === free.stopsAt! > now));
      holds("reports only while something runs", s.reports === ["open", "free", "trial", "active", "past_due"].includes(s.state));
      holds("closed and suspended take in nothing", !["closed", "suspended"].includes(s.state) || !s.collects);
      holds("a suspension moves no date", s.state !== "suspended" || (time(s.until) === time(free.until) && time(s.stopsAt) === time(free.stopsAt) && time(s.deletesAt) === time(free.deletesAt)));
      if (broken.size > 5) break;
    }
    expect([...broken]).toEqual([]);
    expect([...seen].sort()).toEqual(["active", "closed", "ended", "free", "new", "open", "past_due", "suspended", "trial"]); expect(checked).toBeGreaterThan(500_000);
  });
});

describe("ceilingIn", () => {
  const small = standingOf(workspace({ gift_plan: "starter" }), undefined, true, now), large = standingOf(workspace(), subscription(), true, now), trial = { trial_ends_at: new Date("2026-11-20T00:00:00Z") };
  it("keeps what the trial let in for the month in which it ended and the ones before", () => {
    expect(["2026-10", "2026-11", "2026-12", "2027-01"].map(month => ceilingIn(small, trial, month))).toEqual([M, M, 300_000, 300_000]);
    expect(["2026-11", "2026-12"].map(month => ceilingIn(large, trial, month))).toEqual([1.5 * M, 1.5 * M]);
  });
  it("is empty where there is no limit", () => {
    const open = standingOf(workspace(never), undefined, true, now);
    expect([ceilingIn(open, never, "2026-12"), ceilingIn(open, trial, "2026-11"), ceilingIn(small, never, "2026-12")]).toEqual([null, null, 300_000]);
  });
});

describe("standing", () => {
  let off = () => {};
  beforeEach(async () => { await reset(); off = hostedOn(); });
  afterEach(() => off());
  afterAll(stop);

  it("reads each of them from the database", async () => {
    for (const state of ["open", "free", "trial", "active", "past_due", "ended", "new", "suspended", "closed"] as const) expect((await standing(await workspaceIn(state))).state, state).toBe(state);
    expect(await standing(await workspaceIn("active", {}, { events: 7 * M, cancel_at: inDays(5) }))).toMatchObject({ plan: "growth", limit: 7 * M, cancels: true });
    expect((await standing("00000000-0000-4000-8000-000000000000")).state).toBe("closed");
  });
  it("remembers it for a moment, until somebody says that it changed", async () => {
    const id = await workspaceIn("trial"); await standing(id);
    await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [id]);
    expect((await standing(id)).state).toBe("trial"); expect((await standing(id, true)).state).toBe("suspended");
    await sql("update frondsight.workspaces set suspended_at = null where id = $1", [id]);
    expect((await standing(id)).state).toBe("suspended"); forgetStanding(id); expect((await standing(id)).state).toBe("trial");
  });
  it("asks nothing on an install of one's own", async () => {
    off(); off = () => {};
    // The database would refuse a question with an id like this.
    expect(await standing("no id at all")).toMatchObject({ state: "open", ...everything, ...noLimit }); expect(await standing("no id at all", true)).toMatchObject({ state: "open" });
  });
  it("says why the reports are closed and how they open", async () => {
    const say = async (state: State) => lockedText(await standing(await workspaceIn(state)));
    expect(await say("ended")).toBe("The trial of this workspace has ended. Its reports open as soon as an admin chooses a plan.");
    expect(await say("new")).toBe("This workspace has no plan yet. Its reports open as soon as an admin chooses a plan.");
    expect(await say("suspended")).toBe("This workspace is suspended. Write to support@example.com to sort it out.");
    expect(await say("closed")).toBe("This workspace no longer exists.");
    expect(lockedText(await standing(await workspaceIn("ended", {}, { status: "canceled", plan: "growth", events: 500_000 })))).toMatch(/^The plan of this workspace has ended/);
  });

  it("decides what is taken in, as long as nobody counts", async () => {
    const why = async (state: State, extra = {}) => (await refusal({ id: "s", workspace_id: await workspaceIn(state, extra) }, "browser"))?.reason;
    for (const state of ["open", "free", "trial", "active", "past_due", "ended"] as const) expect(await why(state), state).toBeUndefined();
    expect([await why("ended", { ended_at: inDays(-15) }), await why("new"), await why("suspended"), await why("closed")]).toEqual(["stopped", "stopped", "suspended", "stopped"]);
    off(); off = () => {};
    expect(await refusal({ id: "s", workspace_id: "no id at all" }, "key")).toBeUndefined();
  });
  it("reads what was counted, with the time before the workspace apart", async () => {
    const id = await workspaceIn("active", { created_at: new Date("2026-11-10T15:00:00Z") }), other = await workspaceIn("active");
    const day = (workspace_id: string, day: string, events: number, more = {}) => insert("usage", { workspace_id, day, events, bytes: events * 100, ...more });
    await day(id, "2025-03-01", 7); await day(id, "2026-11-09", 5, { refused: 2 }); await day(id, "2026-11-10", 30, { browser: 20, browser_bytes: 2_000, refused: 3 }); await day(id, "2026-11-30", 1, { slowed: 4 }); await day(id, "2026-12-01", 50, { refused: 1 }); await day(id, "2026-12-02", -8);
    await day(other, "2026-12-01", 999);
    expect(await usageOf(id, new Date("2026-11-30T23:59:59Z"))).toEqual({ month: "2026-11", events: 31, browser: 20, bytes: 3_100, browserBytes: 2_000, refused: 3, past: 12, pastBytes: 1_200 });
    expect(await usageOf(id, new Date("2026-12-01T00:00:00Z"))).toMatchObject({ month: "2026-12", events: 42, refused: 1, past: 12 });
    expect(await usageOf(id, new Date("2027-02-01T00:00:00Z"))).toMatchObject({ month: "2027-02", events: 0, past: 12 });
    expect(await refusedDays(id)).toEqual([{ day: "2026-11-09", refused: 2, slowed: 0 }, { day: "2026-11-10", refused: 3, slowed: 0 }, { day: "2026-11-30", refused: 0, slowed: 4 }, { day: "2026-12-01", refused: 1, slowed: 0 }]);
    expect(await usageOf("00000000-0000-4000-8000-000000000000", now)).toMatchObject({ events: 0, past: 0 });
  });
  it("gives one row for each month since the workspace was made", async () => {
    const months = async (id: string, count?: number) => (await usageByMonth(id, count)).map(row => [row.month, row.events]);
    const id = await workspaceIn("active", { created_at: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 2, 15)) }), name = (back: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - back, 1)).toISOString().slice(0, 7);
    await insert("usage", { workspace_id: id, day: `${name(2)}-14`, events: 9 }); await insert("usage", { workspace_id: id, day: `${name(2)}-15`, events: 4 }); await insert("usage", { workspace_id: id, day: `${name(0)}-01`, events: 6 });
    expect(await months(id)).toEqual([[name(2), 4], [name(1), 0], [name(0), 6]]); expect(await months(id, 1)).toEqual([[name(0), 6]]);
    off(); off = () => {};
    expect([await usageByMonth(id), await refusedDays(id), (await usageOf(id)).events]).toEqual([[], [], 0]);
  });
});
