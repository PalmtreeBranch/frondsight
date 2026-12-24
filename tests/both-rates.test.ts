import { readFileSync } from "node:fs";
import { afterAll, beforeEach, expect, it } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { rateOf, ratesOf } from "../components/arc-pro/analytics/metric-board.tsx";
import { resultsOf } from "../lib/aim.ts";
import { siteById } from "../lib/core/sites.ts";
import { DIRECT, MEANINGS, NO_VISIT } from "../lib/meanings.ts";
import { boardOf, METRICS } from "../lib/query/board.ts";
import { outcomes, ratedOf } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { webOverview } from "../lib/query/web.ts";
import { reportByName } from "../lib/reports/registry.ts";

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
