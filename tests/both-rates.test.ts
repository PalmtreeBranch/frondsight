import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { Change, MetricBoard, rateOf, ratesOf } from "../components/arc-pro/analytics/metric-board.tsx";
import { resultsOf } from "../lib/aim.ts";
import { siteById } from "../lib/core/sites.ts";
import { DIRECT, MEANINGS, NO_VISIT } from "../lib/meanings.ts";
import { boardOf, METRICS } from "../lib/query/board.ts";
import { outcomes, ratedOf } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { webOverview } from "../lib/query/web.ts";
import { reportByName } from "../lib/reports/registry.ts";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/s1", useSearchParams: () => new URLSearchParams() }));

beforeEach(reset);
afterAll(stop);
const NOW = new Date(), ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const results = resultsOf({ account: true, lead: true, paid: true, recurring: true }, "accounts", null);

/** Four people come in the last five days and one of them pays. Two customers from before that have paid as well. */
async function shop() {
  await makeSite("s1", { currency: "EUR", timezone: "UTC" });
  for (const id of ["old1", "old2", "new"]) await insert("accounts", { site_id: "s1", id, created_at: ago(id === "new" ? 3 : 20) });
  for (let i = 0; i < 4; i++) {
    const [row] = await sql<{ id: string }>("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, channel, account_id) values (gen_random_uuid(), 's1', $1, $2, $2, 2, 'Email', $3) returning id", [`v${i}`, ago(5 - i / 2), i ? null : "new"]);
    for (let n = 0; n < 2; n++) await insert("events", { site_id: "s1", session_id: row.id, visitor_id: `v${i}`, account_id: i ? null : "new", ts: ago(5 - i / 2), name: "$pageview", path: "/", source: "browser" });
  }
  for (const [id, days, revenue] of [["old1", 18, 500], ["old2", 17, 300], ["new", 2, 40]] as const) await insert("events", { site_id: "s1", account_id: id, ts: ago(days), name: "payment", source: "server", revenue, currency: "EUR", dedupe_key: id });
  return (await siteById("s1", true))!;
}

it("holds against the visitors only what came since the first visit", async () => {
  const site = await shop(), range = resolveRange({ range: "30d" }, "UTC", NOW), [web, came] = await Promise.all([webOverview(site, range), outcomes(site, range)]), part = await ratedOf(site, range, {}, came);
  expect(came.totals).toMatchObject({ revenue: 840, customers: 3 }); expect(part!.totals).toMatchObject({ revenue: 40, customers: 1 }); expect(part!.points).toHaveLength(came.points.length);
  const { totals, points } = boardOf(range, web, came, null, { came: part }); expect(totals).toMatchObject({ visitors: 4, pageviews: 8, pagesPerVisitor: 2, revenue: 840, "of:revenue": 40 });
  const [conversion, each] = ratesOf(results); expect([conversion.of.key, each.of.key]).toEqual(["customers", "revenue"]); expect([rateOf(conversion.of, totals), rateOf(each.of, totals)]).toEqual([.25, 10]);
  // On a day before the first visit there are sales and no rate.
  const before = points.find(point => point.values.revenue === 500)!; expect(rateOf(each.of, before.values)).toBeNull();
  // A period that begins after the first visit needs no second look.
  const late = resolveRange({ range: "today" }, "UTC", NOW); expect(await ratedOf(site, late, {}, await outcomes(site, late))).toBeNull();
});

it("has a rate of people and one of money, whatever the chart draws", () => {
  const of = (key: string) => ratesOf(results, results.find(result => result.key === key)).map(rate => rate.of.key);
  expect([of("signups"), of("revenue"), of("recurring"), of("customers")]).toEqual([["signups", "revenue"], ["customers", "revenue"], ["customers", "recurring"], ["customers", "revenue"]]);
  expect(rateOf(results.find(result => result.key === "customers")!, { visitors: 2, customers: 5 })).toBeNull();
});

it("tells an assistant the same, and what is in no sum", async () => {
  const site = await shop(); await insert("events", { site_id: "s1", account_id: "new", ts: ago(1), name: "payment", source: "server", revenue: 49, currency: "USD", dedupe_key: "usd" });
  const run = (args: Record<string, unknown>) => reportByName("get_overview")!.run(site, args) as Promise<any>, all = await run({ range: "30d" });
  expect(all.web.pagesPerVisitor).toBe(2); expect(all.results).toMatchObject({ revenue: 840, conversionRate: .25, revenuePerVisitor: 10 }); expect(new Date(all.ratesSince).getTime()).toBe(ago(5).getTime());
  expect([all.notCounted, all.notCountedWhy]).toEqual([[{ currency: "USD", payments: 1, amount: 49 }], "off"]);
  const few = await run({ range: "30d", filters: { channel: "Email" } }); expect(Object.hasOwn(few, "notCounted")).toBe(false);
});

it("explains the same figures on the page and in the documentation", () => {
  const doc = readFileSync(new URL("../docs/figures.md", import.meta.url), "utf8"), row = (label: string) => doc.includes(`| ${label} |`);
  expect(METRICS.map(metric => [metric.label, row(metric.label), metric.hint === MEANINGS[metric.key as keyof typeof MEANINGS]])).toEqual(METRICS.map(metric => [metric.label, true, true]));
  expect(["Leads", "New accounts", "New paying accounts", "New recurring", "Revenue", "Conversion", "Per visitor"].filter(label => !row(label))).toEqual([]);
  expect(doc).toContain(DIRECT.slice("Visits that came without a link: ".length)); expect(doc).toContain(NO_VISIT.slice("What came ".length));
});

it("writes large amounts without cents on the tiles, so that the last rate fits beside them, and small ones with", () => {
  const points = [{ label: "1", long: "1 June", at: "2026-06-01T00:00", day: "2026-06-01", values: {}, previous: {} }], period = resolveRange({ range: "30d" }, "UTC", NOW);
  const html = renderToStaticMarkup(createElement(MetricBoard, { label: "Visits", metrics: METRICS as never, results, totals: { visitors: 2632, customers: 28, revenue: 9849.59, recurring: 999.5 }, previousTotals: {}, points, period: { ...period, step: "day" } as never, currency: "USD" }));
  const tiles = [...html.matchAll(/kpiValue[^>]*>([^<]*)</g)].map(found => found[1]); for (const amount of ["USD 9,850", "USD 999.50", "USD 3.74"]) expect(tiles).toContain(amount);
});

it("writes a change as what it is, and not as a share of something", () => {
  const said = (value: number, previous: number) => renderToStaticMarkup(createElement(Change, { value, previous, unit: "money", currency: "EUR" })).replace(/<[^>]*>/g, "");
  expect([said(1999.9, 1000), said(2000, 1000), said(.1, 1000), said(10_003, 10_000), said(1005, 1000), said(3000, 1000)]).toEqual(["+100%", "+100%", "−100%", "+0.03%", "+0.5%", "+200%"]);
});
