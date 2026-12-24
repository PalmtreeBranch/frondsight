import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import type { Filters } from "../lib/query/filters.ts";
import { resolveRange, type Bucket } from "../lib/query/range.ts";
import { BY_WEEK, CASES, FILES, FROM_NOON_TO_NOON } from "./history-example.ts";
import { at, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { zipOf } from "./zip.ts";

const { openFiles } = await import("../lib/history/files.ts"), { bringIn, takeBack } = await import("../lib/history/store.ts"), { Params } = await import("../lib/core/db.ts");
const { kindFor, OTHERS, pastSql, pastSums, whoCounted, wholeDays } = await import("../lib/history/read.ts"), { visitorsBy } = await import("../lib/query/returning.ts"), { webOverview } = await import("../lib/query/web.ts");
type ListKey = import("../lib/history/read.ts").ListKey;

const NOW = at("2026-12-23T12:00:00Z"), ZONE = "Europe/Stockholm", range = resolveRange({ from: "2026-11-01", to: "2026-11-05" }, ZONE, NOW);
let site: Site;
beforeAll(async () => { await reset(); });
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"] }); });
afterAll(stop);
const example = async () => bringIn(site, await openFiles([{ name: "export.zip", blob: zipOf(FILES) }]), { now: NOW, choice: { to: "2026-11-03" } });
/** An import with these rows, which counts for its days. */
const have = async (rows: Record<string, unknown>[], over: Record<string, unknown> = {}) => {
  const { id } = await insert("imports", { site_id: "s1", source: "csv", first_day: "2026-11-01", last_day: "2026-11-30", ready: true, ...over });
  for (const row of rows) await insert("imported", { import_id: id, site_id: "s1", day: "2026-11-01", ...row });
  return id as number;
};
const list = async (key: ListKey, filters = {}) => (await pastSums(site, range, { list: key, filters })).map(({ value, visitors }) => [value, visitors]);

describe("sums of days", () => {
  it("add what was worked out by hand, for every filter and every list", async () => {
    await example();
    for (const [name, { filters, totals, series, lists }] of Object.entries(CASES)) {
      const [all] = await pastSums(site, range, { filters }), days = await pastSums(site, range, { filters, chart: true });
      expect(all.visitors, name).toBe(totals.imported);
      // Up to the 3rd nothing in the chart is a visit of our own.
      expect(days.map(day => [day.at, day.visitors, day.visits, day.pageviews]), name).toEqual(series.slice(0, 3).flatMap(([visitors, visits, pageviews], i) => (visits && totals.imported ? [[`2026-11-0${i + 1}T00:00`, visitors, visits, pageviews]] : [])));
      for (const [key, rows] of Object.entries(lists)) {
        const mine = (await pastSums(site, range, { filters, list: key as ListKey })).filter(row => row.value !== null || !/^(referrer|utm_)/.test(key));
        expect(Object.fromEntries(mine.map(row => [row.value ?? "(none)", row.visitors])), `${name} ${key}`).toEqual(Object.fromEntries(rows.filter(row => row.imported).map(row => [row.value, row.imported])));
      }
    }
    const [none] = await pastSums(site, range);
    expect(none).toEqual({ visitors: 11, visits: 12, pageviews: 19, bounces: 6, seconds: 770, events: 0 });
    // 7 of 15 visits left at once, and one of those was our own.
    expect((none.bounces + 1) / (none.visits + 3)).toBeCloseTo(CASES.none.totals.bounceRate);
    expect((await pastSums(site, range, { per: "week", chart: true })).map(week => week.visitors)).toEqual(BY_WEEK.map(week => week.imported));
  });
  it("belong to nobody who can be called new or returning", async () => {
    await example();
    for (const [name, { filters }] of Object.entries(CASES)) {
      const [by, web] = await Promise.all([visitorsBy(site, range, filters), webOverview(site, range, filters)]), all = ({ new: fresh, returning, unknown }: { new: number; returning: number; unknown: number }) => fresh + returning + unknown;
      expect(all(by.totals), name).toBe(web.totals.visitors); expect(by.totals.unknown, name).toBeGreaterThanOrEqual(web.totals.imported);
      expect(web.series.map(point => [point.at, all(by.points.get(point.at) ?? { new: 0, returning: 0, unknown: 0 })]), name).toEqual(web.series.map(point => [point.at, point.visitors]));
    }
  });
  it("count only whole days, and never for an hour", async () => {
    await example();
    expect((await pastSums(site, { from: at("2026-11-01T11:00:00Z"), to: at("2026-11-03T11:00:00Z") }))[0]).toMatchObject({ visitors: FROM_NOON_TO_NOON.imported, visits: 5 });
    expect((await pastSums(site, range, { per: "hour" }))[0].visitors).toBe(0);
    expect(await pastSums(site, { from: at("2026-11-01T11:00:00Z"), to: at("2026-11-02T11:00:00Z") }, { chart: true })).toEqual([]);
    const days = (from: string, to: string, zone = ZONE) => wholeDays({ from: at(from), to: at(to) }, zone);
    expect(days("2026-10-31T23:00:00Z", "2026-11-05T23:00:00Z")).toEqual(["2026-11-01", "2026-11-05"]);
    expect(days("2026-10-31T23:00:00Z", "2026-11-05T22:59:59Z")).toEqual(["2026-11-01", "2026-11-04"]);
    expect(days("2026-10-31T23:00:01Z", "2026-11-05T23:00:00Z")).toEqual(["2026-11-02", "2026-11-05"]);
    // On 25 October the clocks go back, so that day has 25 hours. In Beirut and in Chile some days begin at one o'clock.
    expect(days("2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z")).toEqual(["2026-10-25", "2026-10-25"]);
    const chile = resolveRange({ from: "2026-09-06", to: "2026-09-06" }, "America/Santiago", NOW);
    expect(wholeDays(chile, "America/Santiago")).toEqual(["2026-09-06", "2026-09-06"]);
  });
  it("count only when an import is complete, and only its days", async () => {
    await have([{ kind: "all", visitors: 1 }, { kind: "all", visitors: 10, day: "2026-11-02" }], { days: "{[2026-11-01,2026-11-02)}" });
    await have([{ kind: "all", visitors: 100 }], { ready: false });
    // Our own sums have no days of their own: all of them count.
    await have([{ kind: "all", visitors: 1_000, day: "2026-11-04" }, { kind: "all", visitors: 10_000, day: "2026-11-05" }], { source: "own", first_day: "2026-11-04", last_day: "2026-11-05" });
    expect((await pastSums(site, range))[0].visitors).toBe(11_001);
    const other = await makeSite("s2", {});
    expect((await pastSums(other, range))[0].visitors).toBe(0);
    expect(await whoCounted(site, range)).toEqual([{ source: "csv", days: [["2026-11-01", "2026-11-01"]] }, { source: "own", days: [["2026-11-04", "2026-11-05"]] }]);
    expect(await whoCounted(site, resolveRange({ from: "2026-11-05", to: "2026-11-09" }, ZONE, NOW))).toEqual([{ source: "own", days: [["2026-11-05", "2026-11-05"]] }]);
    expect(await whoCounted(site, { from: at("2026-11-04T01:00:00Z"), to: at("2026-11-04T09:00:00Z") })).toEqual([]);
  });
  it("say what was too small to stand alone, and let no filter find it", async () => {
    await have([{ kind: "all", visitors: 100 }, { kind: "page", value: "/a", visitors: 5, pageviews: 6 }, { kind: "page", rest: true, visitors: 7, pageviews: 8 }, { kind: "country", value: "SE", visitors: 10 }, { kind: "country", visitors: 2 }, { kind: "country", rest: true, visitors: 4 }, { kind: "host", value: "example.com", visitors: 9 },
      { kind: "source", channel: "Email", auto_channel: "Email", utm_campaign: "news", visitors: 20 }, { kind: "source", channel: "Email", auto_channel: "Email", rest: true, visitors: 3 }, { kind: "source", channel: "Direct", auto_channel: "Direct", visitors: 50 }, { kind: "source", channel: "Referral", auto_channel: "Referral", referrer_host: "a.example.net", visitors: 8 }]);
    expect(await list("page")).toEqual([[OTHERS, 7], ["/a", 5]]);
    expect(await list("country")).toEqual([["SE", 10], [OTHERS, 4], [null, 2]]);
    expect(await list("host")).toEqual([["example.com", 9]]);
    expect(await list("channel")).toEqual([["Direct", 50], ["Email", 23], ["Referral", 8]]);
    // What another tool did not tell stands under no channel, and is none that somebody chose.
    await sql("insert into frondsight.imported (import_id, site_id, day, kind, rest, visitors) select import_id, site_id, day, kind, true, 6 from frondsight.imported where utm_campaign = 'news'");
    expect(await list("channel")).toEqual([["Direct", 50], ["Email", 23], ["Referral", 8], [OTHERS, 6]]);
    expect((await pastSums(site, range, { filters: { "channel.not": "Direct" } }))[0].visitors).toBe(37);
    expect((await pastSums(site, range, { filters: { channel: "(none)" } }))[0].visitors).toBe(0);
    await sql("delete from frondsight.imported where kind = 'source' and channel is null");
    // Whether a small one had a campaign is not known, so it does not pass for one.
    expect(await list("utm_campaign")).toEqual([[null, 61], ["news", 20]]);
    const visitors = async (filters: Filters) => (await pastSums(site, range, { filters }))[0].visitors;
    expect(await Promise.all([{ country: "SE" }, { "country.not": "SE" }, { country: "(none)" }, { "country.not": "(none)" }, { "country.has": "E" }, { "country.hasnt": "E" }, { country: ["SE", "(none)"] }, { country: OTHERS }].map(visitors))).toEqual([10, 6, 2, 14, 10, 6, 12, 0]);
    expect(await Promise.all([{ channel: "Email" }, { "channel.not": "Direct" }, { channel: "Email", utm_campaign: "news" }, { channel: "Email", "utm_campaign.not": "news" }, { referrer: "(none)" }, { country: "SE", channel: "Email" }, { page: "/a" }].map(visitors))).toEqual([23, 31, 20, 3, 70, 0, 0]);
  });
  it("answer only what one kind of row knows", () => {
    const per: Bucket = "day";
    expect([kindFor({}, per), kindFor({}, "hour"), kindFor({}, per, "page"), kindFor({ entry: "/" }, per), kindFor({ channel: "Email", "utm_source.has": "x" }, "month", "referrer")]).toEqual(["all", null, "page", "entry", "source"]);
    expect([kindFor({ country: "SE" }, per, "device"), kindFor({ country: "SE", os: "iOS" }, per), kindFor({ page: "/" }, per), kindFor({ page: "/" }, per, "page"), kindFor({ event: "x" }, per, "event")]).toEqual([null, null, null, null, null]);
  });
  it("know what a share is a part of", async () => {
    await example();
    const both = async (asked: Parameters<typeof pastSql>[3]) => { const params = new Params(), past = pastSql(params, site, range, asked); return (await sql(`select (select coalesce(sum(d.visitors), 0) from ${past.from}) as list, (select coalesce(sum(d.visitors), 0) from ${past.whole()}) as whole`, params.values))[0]; };
    expect(await both({ list: "page" })).toEqual({ list: 19, whole: 11 });
    expect(await both({ list: "channel", filters: { "channel.not": "Direct" } })).toEqual({ list: 9, whole: 9 });
    expect(await both({ list: "device", filters: { country: "SE" } })).toEqual({ list: 0, whole: 0 });
    expect(await both({ list: "device", per: "hour" })).toEqual({ list: 0, whole: 0 });
  });
  it("are gone when the import is", async () => {
    const done = await example();
    await takeBack(site, done!.id);
    expect((await pastSums(site, range))[0].visitors).toBe(0);
  });
});
