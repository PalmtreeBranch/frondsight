import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { crowd, NOW } from "./crowd.ts";
import { reset, stop } from "./helpers.ts";
import { productTotals } from "../lib/query/accounts.ts";
import { isSourceBy, sourceReport, UNKNOWN } from "../lib/query/attribution.ts";
import { DIMENSIONS, type Filters } from "../lib/query/filters.ts";
import { broughtBy, FIGURES, listRows, outcomes, type Outcome } from "../lib/query/outcomes.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown, isOptional, webOverview, type BreakdownKey } from "../lib/query/web.ts";

beforeEach(reset);
afterAll(stop);
const range = resolveRange({ range: "30d" }, "Europe/Stockholm", NOW), KEYS = [...Object.keys(DIMENSIONS), "page", "event"] as BreakdownKey[];
/** What is left after counting parts of things: 0.1 + 0.2 is not 0.3 to a computer. */
const round = (row: Partial<Outcome> | undefined) => Object.fromEntries(FIGURES.map(figure => [figure, Math.round((row?.[figure] ?? 0) * 1_000) / 1_000 + 0])) as Outcome;

describe("what visits brought", () => {
  it("is what the other reports say", async () => {
    const site = await crowd(11), all = await outcomes(site, range, { by: KEYS, goal: "demo" }), product = await productTotals(site, range.from, range.to);
    expect(round(all.totals)).toMatchObject({ leads: product.leads, signups: product.created, revenue: product.revenue }); for (const figure of FIGURES) expect([figure, all.totals[figure] > 0]).toEqual([figure, true]);
    expect(round(await outcomes(site, range, { goal: "demo" }).then(alone => alone.totals))).toEqual(round(all.totals));
    // The same in two steps, for a page that shows its figures first.
    const { figures, lists } = broughtBy(site, range, { by: KEYS, goal: "demo" }), first = await figures; expect([round(first.totals), first.points]).toEqual([round(all.totals), all.points]); expect((await lists).by).toEqual(all.by);
    for (const by of KEYS) {
      if (!isSourceBy(by)) continue;
      const sources = await sourceReport(site, range, { by, goal: "demo" }), rows = all.by.get(by)!;
      expect(round(sources.totals)).toEqual(round(all.totals));
      for (const row of sources.rows) expect([by, row.value, round(rows.get(row.value))]).toEqual([by, row.value, round(row)]);
      expect([...rows.keys()].filter(value => !sources.rows.some(row => row.value === value))).toEqual([]);
    }
    for (const filters of [{ channel: "Email" }, { "country.not": "SE", device: "Desktop" }] as Filters[]) expect(round((await outcomes(site, range, { filters, goal: "demo" })).totals)).toEqual(round((await sourceReport(site, range, { filters, goal: "demo" })).totals));
  });
  it("adds up over time", async () => {
    const site = await crowd(12), { totals, points } = await outcomes(site, range), labels = (await webOverview(site, range)).series.map(point => point.at);
    for (const key of [...FIGURES, "fresh", "repeat", "refunds"] as const) expect([key, [...points.values()].reduce((sum, point) => sum + point[key], 0)]).toEqual([key, expect.closeTo(totals[key], 6)]);
    expect([...points.keys()].filter(label => !labels.includes(label))).toEqual([]);
    expect(totals.fresh + totals.repeat + totals.refunds).toBeCloseTo(totals.revenue, 6); expect([totals.fresh > 0, totals.repeat > 0, totals.refunds < 0]).toEqual([true, true, true]);
  });
  it("says for a row what the whole report says once it is narrowed to that row", async () => {
    const site = await crowd(13), narrowed: Filters[] = [{}, { channel: ["Email", "Direct"] }, { "utm_campaign.not": "spring" }, { "country.not": "SE", "page.has": "blog" }];
    for (const filters of narrowed) {
      const { by } = await outcomes(site, range, { by: KEYS, filters, goal: "demo" });
      for (const key of KEYS) for (const [value, brought] of by.get(key)!) {
        if (value === UNKNOWN) continue;
        // With the filter of the same name set already, a click replaces it.
        const { totals } = await outcomes(site, range, { filters: { ...filters, [key]: value }, goal: "demo" });
        if (!(key in filters)) expect([filters, key, value, round(brought)]).toEqual([filters, key, value, round(totals)]);
      }
    }
  });
  it("gives a row to everything that brought the most of something, and says how many visitors it had", async () => {
    const site = await crowd(14), { by } = await outcomes(site, range, { by: KEYS });
    for (const key of KEYS) {
      const brought = by.get(key)!, rows = await listRows(site, range, key, { limit: 2, brought }), values = rows.map(row => row.value), most = await breakdown(site, range, key, {}, 2);
      expect(rows.slice(0, most.length).map(({ brought: _, ...row }) => row)).toEqual(most); expect(new Set(values).size).toBe(values.length); if (values.includes(UNKNOWN)) expect(values.at(-1)).toBe(UNKNOWN);
      for (const figure of FIGURES) {
        const best = [...brought].filter(([value, row]) => value !== UNKNOWN && row[figure] > 0 && !(value === "(none)" && isOptional(key))).sort((a, b) => b[1][figure] - a[1][figure]);
        if (best.length) expect([key, figure, Math.max(...rows.filter(row => row.value !== UNKNOWN).map(row => row.brought![figure]))]).toEqual([key, figure, best[0][1][figure]]);
      }
      for (const row of rows) if (row.value !== UNKNOWN) expect([key, row.value, row.visitors]).toEqual([key, row.value, (await webOverview(site, range, { [key]: row.value })).totals.visitors]);
    }
  });
});
