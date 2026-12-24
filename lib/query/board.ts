import { pointLabels } from "../format.ts";
import type { Outcomes } from "./outcomes.ts";
import type { Range } from "./range.ts";
import type { SeriesPoint, webOverview } from "./web.ts";

/** The figures of visits, as the overview and a page that somebody shared show them above their chart. */
export const METRICS: { key: string; label: string; unit: "count" | "percent" | "seconds"; lowerIsBetter?: boolean }[] = [
  { key: "visitors", label: "Visitors", unit: "count" }, { key: "visits", label: "Visits", unit: "count" }, { key: "pageviews", label: "Page views", unit: "count" },
  { key: "bounceRate", label: "Bounce rate", unit: "percent", lowerIsBetter: true }, { key: "duration", label: "Visit time", unit: "seconds" },
];
/** What came of the visits of a point. Nothing when nobody asked for it. */
const brought = (found: Outcomes | null, i: number): Record<string, number> => ({ ...found?.points[i] });
const values = (point?: SeriesPoint) => Object.fromEntries([...METRICS.map(({ key }) => key), "imported"].map(key => [key, Number(point?.[key as "visitors"] ?? 0)]));

/** What the chart draws: visits, and what came of them, in this period and in the one before. */
export function boardOf(range: Range, web: Awaited<ReturnType<typeof webOverview>>, came: Outcomes | null, past: Outcomes | null) {
  return {
    totals: { ...values(web.totals as unknown as SeriesPoint), ...came?.totals } as Record<string, number>, previousTotals: { ...values(web.previous as unknown as SeriesPoint), ...past?.totals } as Record<string, number>,
    points: web.series.map((point, i) => { const was = web.previousSeries[i]; return { ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: { ...values(point), ...brought(came, i) }, previous: was ? { ...values(was), ...brought(past, i) } : {} }; }),
  };
}
