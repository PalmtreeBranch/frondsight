import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { Change, MetricBoard } from "../components/arc-pro/analytics/metric-board.tsx";
import { resultsOf } from "../lib/aim.ts";
import { siteById } from "../lib/core/sites.ts";
import { times } from "../lib/format.ts";
import { sourceReport } from "../lib/query/attribution.ts";
import { boardOf, METRICS } from "../lib/query/board.ts";
import type { Filters } from "../lib/query/filters.ts";
import { outcomes, ratedOf } from "../lib/query/outcomes.ts";
import { before, chartPeriod, resolveRange } from "../lib/query/range.ts";
import { webOverview } from "../lib/query/web.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { reportFor } from "../lib/reports/rights.ts";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/s1", useSearchParams: () => new URLSearchParams() }));

beforeEach(reset);
afterAll(stop);
const ZONE = "Europe/Stockholm", JUNE = resolveRange({ range: "custom", from: "2026-06-01", to: "2026-06-10" }, ZONE, new Date("2026-08-01T00:00:00Z"));
const customer = async (id: string, channel: string, at: string, paid: [string, number][]) => {
  await insert("accounts", { site_id: "s1", id, created_at: at });
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, channel, country, account_id) values (gen_random_uuid(), 's1', $1, $2, $2, 1, $3, 'SE', $1)", [id, at, channel]);
  for (const [ts, revenue] of paid) await insert("events", { site_id: "s1", account_id: id, ts, name: "payment", source: "server", revenue, currency: "EUR", dedupe_key: id + ts });
};
const cost = (first_day: string, last_day: string, channel: string, amount: number) => insert("spend", { site_id: "s1", first_day, last_day, channel, auto_channel: channel, amount });
/** In May 100 were spent and 50 came back. In June 250 were spent, of which 50 on the last four days of an ad that runs on, and 340 came back. An email brought 1,000. */
async function shop() {
  await makeSite("s1", { currency: "EUR", timezone: ZONE });
  await customer("early", "Paid search", "2026-05-02T10:00:00Z", [["2026-05-24T10:00:00Z", 50]]);
  await customer("ad", "Paid search", "2026-06-02T10:00:00Z", [["2026-06-02T21:59:00Z", 200], ["2026-06-02T22:01:00Z", 140]]);
  await customer("mail", "Email", "2026-06-03T10:00:00Z", [["2026-06-04T10:00:00Z", 1000]]);
  await cost("2026-05-25", "2026-05-25", "Paid search", 100); await cost("2026-06-02", "2026-06-03", "Paid search", 200); await cost("2026-06-07", "2026-06-14", "Paid search", 100);
  return (await siteById("s1", true))!;
}

it("holds what the paid channels earned against what the ads cost, day by day, and says the same as Sources", async () => {
  const site = await shop(), ads = async (range: typeof JUNE, filters: Filters = {}, renewals = true) => (await outcomes(site, range, { ads: true, filters, renewals })).ads;
  const june = await ads(JUNE); expect(june).toMatchObject({ spent: 250, earned: 340 }); expect((await sourceReport(site, JUNE)).ads).toEqual({ spent: 250, earned: 340 });
  // A payment a minute before midnight is of the day before, and an ad for eight days costs an eighth on each.
  expect(june!.points!.map(({ spent, earned }) => [spent, earned])).toEqual([[0, 0], [100, 200], [100, 140], [0, 0], [0, 0], [0, 0], [12.5, 0], [12.5, 0], [12.5, 0], [12.5, 0]]);
  expect(await ads(before(JUNE))).toMatchObject({ spent: 100, earned: 50 }); expect(await ads(JUNE, {}, false)).toMatchObject({ spent: 250, earned: 200 });
  // Another site, a filter that no ad account can answer, and a day without costs: nobody knows, and that is no zero.
  await makeSite("s2", { currency: "EUR", timezone: ZONE }); expect((await outcomes((await siteById("s2", true))!, JUNE, { ads: true })).ads).toBeNull();
  expect(await ads(JUNE, { country: "SE" })).toBeNull(); expect(await ads(JUNE, { channel: "Paid search" })).toMatchObject({ spent: 250, earned: 340 }); expect(await ads(JUNE, { channel: "Email" })).toBeNull();
  const day = resolveRange({ range: "custom", from: "2026-06-02", to: "2026-06-02" }, ZONE, new Date("2026-08-01T00:00:00Z")); expect(await ads(day)).toEqual({ spent: 100, earned: 200, points: null });
  expect(Object.hasOwn(await outcomes(site, JUNE), "ads")).toBe(false);
});

it("puts every cost into its week and month, also when the clocks change in it", async () => {
  await makeSite("s1", { currency: "EUR", timezone: ZONE }); await insert("accounts", { site_id: "s1", id: "a", created_at: "2026-01-01T00:00:00Z" }); await cost("2026-03-01", "2026-04-30", "Paid search", 610); const site = (await siteById("s1", true))!;
  for (const per of ["week", "month"]) { const { ads } = await outcomes(site, resolveRange({ range: "custom", from: "2026-03-01", to: "2026-04-30", per }, ZONE, new Date("2026-08-01T00:00:00Z")), { ads: true }), spent = ads!.points!.map(point => Math.round(point.spent)); expect(spent.reduce((a, b) => a + b)).toBe(610); if (per === "month") expect(spent).toEqual([310, 300]); else expect(spent.slice(0, 5)).toEqual([10, 70, 70, 70, 70]); }
});

it("shows the return as a figure of the overview, with its change, and only where costs are known", async () => {
  const site = await shop(), results = resultsOf({ account: true, lead: null, paid: true, recurring: false }, "accounts", null);
  const tiles = async (range: typeof JUNE, filters: Filters = {}) => {
    const all = { ads: true, filters }, [web, came, past] = await Promise.all([webOverview(site, range, filters), outcomes(site, range, all), outcomes(site, before(range), all)]), parts = { came: await ratedOf(site, range, all, came), past: await ratedOf(site, before(range), all, past) };
    const html = renderToStaticMarkup(createElement(MetricBoard, { label: "Visits", metrics: METRICS, results, ...boardOf(range, web, came, past, parts), period: chartPeriod(range, ZONE), currency: "EUR" }));
    return Object.fromEntries(html.split('role="tab"').slice(1).map(tile => { const [label, value, change] = [...tile.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(found => found[1]); return [label, [value, change]]; }));
  };
  expect((await tiles(JUNE))["Return on ad spend"]).toEqual(["1.36x", "+0.86x"]);
  expect((await tiles(JUNE, { country: "SE" }))["Return on ad spend"]).toBeUndefined();
  // The days before had costs, and these have none.
  expect((await tiles(resolveRange({ range: "custom", from: "2026-06-15", to: "2026-06-24" }, ZONE, new Date("2026-08-01T00:00:00Z"))))["Return on ad spend"][0]).toBe("–");
  expect([1.42, .001, 0, -.2, 1234.5].map(times)).toEqual(["1.42x", "0.00x", "0.00x", "-0.20x", "1,235x"]);
  expect(renderToStaticMarkup(createElement(Change, { value: 40, previous: 32, unit: "times", currency: "EUR" }))).toContain("+8.00x");
});

it("tells programs what ads cost and brought, and nobody who may only read sums", async () => {
  const site = await shop(), args = { from: "2026-06-01", to: "2026-06-10" }, overview = reportByName("get_overview")!, all = await overview.run(site, args, { kind: "member", accounts: true, money: true } as never) as Record<string, any>;
  expect([all.ads, all.adsBefore]).toEqual([{ spent: 250, earned: 340, return: 1.36 }, { spent: 100, earned: 50, return: .5 }]);
  expect((await reportByName("get_sources")!.run(site, args, { kind: "member", accounts: true, money: true } as never) as Record<string, any>).ads).toEqual(all.ads);
  const few = await reportFor(overview, site, args, ["read"]) as Record<string, unknown>; expect([few.ads, few.adsBefore]).toEqual([undefined, undefined]);
});
