import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, makeSite, reset, stop } from "./helpers.ts";
import type { Site } from "../lib/core/sites.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { moneyReport, sourceReport } from "../lib/query/attribution.ts";
import { boardOf } from "../lib/query/board.ts";
import { eventList, eventReport } from "../lib/query/events.ts";
import { leadReport } from "../lib/query/leads.ts";
import { outcomes } from "../lib/query/outcomes.ts";
import { before, resolveRange, slotsOf, type RangeInput } from "../lib/query/range.ts";
import { recurringReport } from "../lib/query/recurring.ts";
import { visitorsBy } from "../lib/query/returning.ts";
import { webOverview } from "../lib/query/web.ts";

/** A point of a chart is a stretch of time that really was. The hour that a night in October has twice is two of them, and the one that March leaves out is none. */
beforeEach(reset);
afterAll(stop);

/** Each of them comes, asks for a demo, signs up and pays, all within the same minute. */
async function come(site: Site, times: string[]) {
  for (const [n, time] of times.entries()) {
    const hit = (extra: Record<string, unknown>) => recordBrowserHit(site, { u: "https://x.se/", vid: `visitor${n}xxxxxxxxxxxxx`, aid: `org${n}`, uid: `u${n}`, ...extra } as any, from(), at(time));
    await hit({ n: "$pageview" }); await hit({ n: "lead", p: { kind: "Demo" } }); await hit({ n: "demo" });
    await recordIdentify(site, { accountId: `org${n}`, accountCreatedAt: at(time).toISOString() }, at(time));
    await recordServerEvents(site, [{ event: "paid", accountId: `org${n}`, revenue: 100, timestamp: at(time).toISOString() }], at(time));
  }
}
/** What every report draws over time. One visit brings one of everything, and a payment of 100. */
async function drawn(site: Site, range: ReturnType<typeof resolveRange>): Promise<Record<string, number[]>> {
  const lines = async (of: "visitors" | "leads" | "signups" | "customers" | "payments" | "revenue") => (await sourceReport(site, range, { lines: { of, values: ["Direct"] } })).lines!.points.map(({ values }) => values[0] / (of === "revenue" ? 100 : 1));
  const [web, comers, came, money, event, events, leads] = await Promise.all([webOverview(site, range), visitorsBy(site, range), outcomes(site, range, { goal: "demo" }), moneyReport(site, range), eventReport(site, range, "demo"), eventList(site, range), leadReport(site, range)]);
  return {
    visitors: web.series.map(point => point.visitors), comers: comers.points.map(point => point.new + point.returning + point.unknown), money: money.series.map(point => point.revenue / 100), event: event!.points.map(point => point.count), "list of events": events.rows.find(row => row.name === "demo")!.trend,
    ...Object.fromEntries((["leads", "signups", "goals", "customers", "payments"] as const).map(figure => [`outcomes: ${figure}`, came.points.map(point => point[figure])])), "outcomes: revenue": came.points.map(point => point.revenue / 100),
    ...Object.fromEntries(await Promise.all((["visitors", "leads", "signups", "customers", "payments", "revenue"] as const).map(async of => [`sources: ${of}`, await lines(of)]))), "page of leads": leads.points.map(point => point.leads),
  };
}

describe("a night in which the clocks change", () => {
  const ZONE = "Europe/Stockholm", TIMES = { October: ["2026-10-25T00:50:10Z", "2026-10-25T00:55:10Z", "2026-10-25T01:05:10Z", "2026-10-25T01:09:10Z"], March: ["2026-03-29T00:50:10Z", "2026-03-29T00:55:10Z", "2026-03-29T01:05:10Z", "2026-03-29T01:09:10Z"] };
  const now = { October: at("2026-10-25T01:10:30Z"), March: at("2026-03-29T01:10:30Z") };
  it.each([
    ["October", { range: "30m" }, 30, ["02:41", "02:10"], { 9: 1, 14: 1, 24: 1, 28: 1 }], ["March", { range: "30m" }, 30, ["01:41", "03:10"], { 9: 1, 14: 1, 24: 1, 28: 1 }],
    ["October", { range: "24h" }, 24, ["04:00", "02:00"], { 22: 2, 23: 2 }], ["March", { range: "24h" }, 24, ["03:00", "03:00"], { 22: 2, 23: 2 }],
    ["October", { range: "today" }, 4, ["00:00", "02:00"], { 2: 2, 3: 2 }], ["March", { range: "today" }, 3, ["00:00", "03:00"], { 1: 2, 2: 2 }],
    ["October", { from: "2026-10-25T00:00Z", to: "2026-10-25T02:00Z", per: "minute" }, 71, ["02:00", "02:10"], { 50: 1, 55: 1, 65: 1, 69: 1 }],
  ] satisfies [keyof typeof TIMES, RangeInput, number, [string, string], Record<number, number>][])("in %s, %j: %i points, from and to %j", async (month, input, many, [first, last], where) => {
    const site = await makeSite(); await come(site, TIMES[month]);
    const range = resolveRange(input, ZONE, now[month]), labels = (await webOverview(site, range)).series.map(point => point.at.slice(11)), found = await drawn(site, range), want = Array.from({ length: many }, (_, i) => (where as Record<number, number>)[i] ?? 0);
    expect([labels.length, labels[0], labels.at(-1)]).toEqual([many, first, last]); expect(labels).toEqual(slotsOf(range, ZONE).map(slot => slot.at.slice(11)));
    expect(found).toEqual(Object.fromEntries(Object.keys(found).map(name => [name, want])));
    // What it is held against has points of its own, and may have one more or one less.
    expect((await webOverview(site, range)).previousSeries).toHaveLength(slotsOf(before(range), ZONE).length); expect((await recurringReport(site, range)).points).toHaveLength(many);
  });
});

describe("a day that begins at one o'clock", () => {
  // In Chile the clocks jump over midnight on 6 September 2026.
  it("has in its chart what it brought", async () => {
    const site = await makeSite("s1", { timezone: "America/Santiago" }); await come(site, ["2026-09-05T15:00:00Z", "2026-09-06T04:10:00Z", "2026-09-06T15:00:00Z", "2026-09-07T03:10:00Z"]);
    const range = resolveRange({ from: "2026-09-05", to: "2026-09-07" }, site.timezone, at("2026-09-08T12:00:00Z")), [web, came] = await Promise.all([webOverview(site, range), outcomes(site, range)]), board = boardOf(range, web, came, null);
    expect(board.points.map(({ day, values: { visitors, leads, signups, customers, revenue } }) => [day, visitors, leads, signups, customers, revenue])).toEqual([["2026-09-05", 1, 1, 1, 1, 100], ["2026-09-06", 2, 2, 2, 2, 200], ["2026-09-07", 1, 1, 1, 1, 100]]);
    expect(await drawn(site, range)).toEqual(Object.fromEntries(Object.keys(await drawn(site, range)).map(name => [name, [1, 2, 1]])));
  });
});
