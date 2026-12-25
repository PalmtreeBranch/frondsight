import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { resolveRange } from "../lib/query/range.ts";
import { at, makeSite, reset, sql, stop } from "./helpers.ts";
import { came, NOW, site, world, ZONE } from "./totals-days.ts";

const { dropOldData } = await import("../lib/core/scheduler.ts");
const { makeAhead } = await import("../lib/history/totals.ts"), { breakdown, webOverview } = await import("../lib/query/web.ts"), { visitorsBy } = await import("../lib/query/returning.ts");
const { aheadTo, LONG, toldBy } = await import("../lib/history/read.ts"), { gapsOf, linesOf, missingText, turnPoints, undrawnPoints } = await import("../lib/history/words.ts"), { boardOf } = await import("../lib/query/board.ts"), { outcomes, ratedOf } = await import("../lib/query/outcomes.ts"), { periodOf } = await import("../lib/query/period.ts"), { reports } = await import("../lib/reports/registry.ts");
type Key = import("../lib/query/web.ts").BreakdownKey;

const MEMBER = { kind: "member" as const, accounts: true };
const LISTS: Key[] = ["channel", "referrer", "utm_campaign", "entry", "exit", "country", "device", "browser", "os", "page", "event"];
beforeEach(async () => { await reset(); });
afterAll(stop);

/** From the first of September to today: more than `LONG` days. */
const long = async (over: Record<string, string> = {}) => periodOf(await site(), { from: "2026-09-01", to: "2026-12-23", versus: "none", ...over }, NOW), short = async () => periodOf(await site(), { from: "2026-10-01", to: "2026-12-23", versus: "none" }, NOW);
const far = async () => { while (await makeAhead("s1", NOW)); };
const lists = async () => { const s = await site(), period = await long(); return Object.fromEntries(await Promise.all(LISTS.map(async key => [key, (await breakdown(s, period, key, {}, 1_000, [], MEMBER)).map(({ value, visitors, extra, imported }) => ({ value, visitors, extra, imported }))] as const))); };
const go = async (now: string, months = 1) => { await sql("update frondsight.sites set retention_months = $1", [months]); await dropOldData(await site(), at(now)); };
const report = (name: string) => reports.find(one => one.name === name)!;

describe("a long period of a large site", () => {
  it("is read from the days that were added up ahead, and says the same but for people who come on several days", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world();
    const before = await webOverview(await site(), await long()), comers = await visitorsBy(await site(), await long()), channels = await lists();
    expect(await aheadTo(await site(), await long())).toBeNull();
    await far();
    const s = await site(), period = await long(), after = await webOverview(s, period), told = await toldBy(s, period);
    expect(await aheadTo(s, period)).toBe("2026-12-19"); expect(await aheadTo(s, await short())).toBeNull();
    const { visitors: once, ...rest } = before.totals, { visitors: daily, ...same } = after.totals;
    expect(same).toEqual(rest); expect(daily).toBeGreaterThan(once); expect(same.imported).toBe(0);
    const by = await visitorsBy(s, period, {}, Promise.resolve(after)), { unknown: _, ...known } = comers.totals;
    expect(known.new + known.returning).toBeGreaterThan(0); expect(by.totals).toEqual({ ...known, unknown: daily - known.new - known.returning }); expect(by.pages).toEqual(comers.pages); expect(by.points.map(all => all.new + all.returning + all.unknown)).toEqual(after.series.map(({ visitors }) => visitors));
    // No visit is counted twice, and none is lost where the totals end.
    await came("2026-12-19T22:30:00Z"); await came("2026-12-19T23:30:00Z"); await far();
    expect((await webOverview(await site(), period)).totals.visits).toBe(before.totals.visits + 2);
    for (const [key, rows] of Object.entries(await lists())) if (key !== "page" && key !== "event") expect(new Set(rows.map(({ value }) => value)), key).toEqual(new Set([...channels[key].map(({ value }) => value), ...(key === "channel" ? ["Direct"] : key === "entry" || key === "exit" ? ["/"] : key === "referrer" || key === "utm_campaign" ? [] : ["(others)", "(none)"].filter(value => rows.some(row => row.value === value)))]));
    expect(told).toMatchObject({ counted: [], missing: [], ahead: [["2026-09-01", "2026-12-19"]] });
    expect(linesOf({ now: told, was: null, filters: {}, per: "month" }).map(({ text }) => text)).toEqual(["Visitors are counted by day, because this period is long. Somebody who came on three days counts three times, also in rates."]);
    // Whoever came since has been seen, so a rate counts all of them.
    const cameOf = await outcomes(s, period, {}); expect(await ratedOf(s, period, {}, cameOf)).toMatchObject({ since: expect.any(Date) });
  });
  it("counts visits again from the day on which something changed, and older ones that were brought in later", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world(); await far();
    const visits = async () => (await webOverview(await site(), await long())).totals.visits, had = await visits();
    await came("2026-10-25T10:00:00Z"); expect(await aheadTo(await site(), await long())).toBe("2026-10-23"); expect(await visits()).toBe(had + 1);
    await far(); expect(await visits()).toBe(had + 1);
    // Before the first day that has totals. They are not whole any more, so they stay out until the days before are there as well.
    await came("2026-09-10T10:00:00Z"); expect(await aheadTo(await site(), await long())).toBeNull(); expect(await visits()).toBe(had + 2);
    await far(); expect(await aheadTo(await site(), await long())).toBe("2026-12-19"); expect(await visits()).toBe(had + 2);
  });
  it("asks the visits for what totals cannot say", async () => {
    await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world();
    const both = { country: "SE", device: "Mobile" }, count = async () => (await webOverview(await site(), await long(), both)).totals, before = await count(), cities = await breakdown(await site(), await long(), "city");
    await far(); const s = await site(), period = await long();
    expect(await count()).toEqual(before); expect(await breakdown(s, period, "city")).toEqual(cities); expect(await aheadTo(s, period, { filters: { country: "SE" } })).toBe("2026-12-19");
    for (const asked of [{ filters: both }, { list: "city" as const }, { list: "host" as const }, { filters: { page: "/" } }]) expect(await aheadTo(s, period, asked)).toBeNull();
    expect((await toldBy(s, period, { filters: both })).missing).toEqual([]);
    expect(LONG).toBe(92);
  });
});

describe("days that have only totals", () => {
  const old = async () => { await makeSite("s1", { timezone: ZONE, retention_months: 24 }); await world(); await came("2026-12-01T10:00:00Z", { country: "SE", device: "Mobile" }); await go("2026-12-23T12:00:00Z"); return site(); };
  it("say which days are missing when a filter needs two of them at once, and never draw a zero there", async () => {
    const s = await old(), period = await long({ per: "week" }), filters = { country: "SE", device: "Mobile" }, web = await webOverview(s, period, filters), told = await toldBy(s, period, { filters });
    expect(web.totals.visits).toBe(1); expect(told).toMatchObject({ counted: [], ahead: [], missing: [["2026-10-20", "2026-11-22"]] });
    expect(missingText(told, filters)).toBe("Visitors of 20 October 2026 to 22 November 2026 are not in these numbers. Those days are kept only as totals by day, and those cannot be split by country and device at once.");
    const { points } = boardOf(period, web, null, null, { unknown: undrawnPoints(period, s, told, null) }), blank = points.filter(({ values }) => !("visitors" in values)).map(({ day }) => day);
    expect(blank).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"]);
    const plain = await toldBy(s, period); expect(plain.missing).toEqual([]); expect(turnPoints(period, s, plain).map(({ text }) => text)).toEqual(["Only totals by day before this"]);
    expect(gapsOf(plain, ["country", "city", "host"], {})).toEqual({ city: expect.stringContaining("20 October 2026 to 22 November 2026"), host: expect.any(String) });
    expect(Object.keys(gapsOf(await toldBy(s, period, { filters: { country: "SE" } }), ["country", "device"], { country: "SE" }))).toEqual(["device"]);
  });
  it("have visitors but no hours", async () => {
    const s = await old(), one = await periodOf(s, { from: "2026-10-21", to: "2026-10-21" }, NOW), hours = await periodOf(s, { from: "2026-10-21", to: "2026-10-22", per: "hour" }, NOW);
    expect(one).toMatchObject({ bucket: "day", usual: "day" }); expect(hours.bucket).toBe("hour");
    const { totals, series } = await webOverview(s, hours), told = await toldBy(s, hours);
    expect(totals.visits).toBeGreaterThan(20); expect(series.every(({ visits }) => visits === 0)).toBe(true); expect(undrawnPoints(hours, s, told, null).now.every(Boolean)).toBe(true);
    expect(linesOf({ now: told, was: null, filters: {}, per: "hour" }).at(-1)).toMatchObject({ byDay: true });
    expect((await visitorsBy(s, hours)).totals.unknown).toBeGreaterThan(0);
  });
  it("tell a program, and stay out when it names another time zone", async () => {
    await old();
    const ask = async (args: object) => await report("get_overview").run(await site(), { from: "2026-10-01", to: "2026-12-22", ...args }) as any;
    const all = await ask({}); expect(all).toMatchObject({ totals: [{ source: "own", from: "2026-10-20", to: "2026-11-22" }] }); expect(all.daysLeftOut).toBeUndefined();
    const there = await ask({ timezone: "America/New_York" }); expect(there).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" }); expect(there.totals).toBeUndefined(); expect(there.web.visits).toBe(1);
    expect(await ask({ filters: { country: "SE", device: "Mobile" } })).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" });
    expect(await report("get_breakdown").run(await site(), { from: "2026-10-01", to: "2026-12-22", by: "city" })).toMatchObject({ daysLeftOut: [{ from: "2026-10-20", to: "2026-11-22" }], since: "2026-11-23" });
    expect(JSON.stringify(await report("get_data_status").run(await site(), {}))).toContain("Visits since 23 November 2026, totals by day since 20 October 2026.");
  });
});
