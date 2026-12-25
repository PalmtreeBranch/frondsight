import { pointLabels } from "../format.ts";
import { MEANINGS } from "../meanings.ts";
import { FIGURES, type OutcomePoint, type Outcomes, type Rated } from "./outcomes.ts";
import type { Range } from "./range.ts";
import type { SeriesPoint, webOverview } from "./web.ts";

/** The figures of visits, as the overview and a page that somebody shared show them above their chart. */
export const METRICS: { key: string; label: string; unit: "count" | "number" | "percent" | "seconds"; lowerIsBetter?: boolean; hint: string }[] = [
  { key: "visitors", label: "Visitors", unit: "count", hint: MEANINGS.visitors }, { key: "visits", label: "Visits", unit: "count", hint: MEANINGS.visits }, { key: "pageviews", label: "Page views", unit: "count", hint: MEANINGS.pageviews },
  { key: "pagesPerVisitor", label: "Pages per visitor", unit: "number", hint: MEANINGS.pagesPerVisitor }, { key: "bounceRate", label: "Bounce rate", unit: "percent", lowerIsBetter: true, hint: MEANINGS.bounceRate }, { key: "duration", label: "Visit time", unit: "seconds", hint: MEANINGS.duration },
];
/** Beside what came of visits, the part of it that a rate may count, under the same names with `of:` before them. It is there only where the two differ. */
const rated = (part?: OutcomePoint): Record<string, number> => (part ? Object.fromEntries(FIGURES.map(key => [`of:${key}`, part[key]])) : {});
const values = (point?: SeriesPoint): Record<string, number> => ({ ...Object.fromEntries(["visitors", "visits", "pageviews", "bounceRate", "duration", "imported"].map(key => [key, Number(point?.[key as "visitors"] ?? 0)])), pagesPerVisitor: perVisitor(point) });
/** Page views for each visitor, and 0 when nobody came. */
export const perVisitor = (point?: Pick<SeriesPoint, "pageviews" | "visitors">) => (point?.visitors ? point.pageviews / point.visitors : 0);

/** What ads cost and earned, for the return on them. Nothing where no cost is known, because a return without a cost is no number. */
const adsAt = (ads?: { spent: number; earned: number } | null): Record<string, number> => (ads && ads.spent > 0 ? { adSpent: ads.spent, adEarned: ads.earned } : {});
/** What the chart draws: visits, and what came of them, in this period and in the one before. */
export function boardOf(range: Range, web: Awaited<ReturnType<typeof webOverview>>, came: Outcomes | null, past: Outcomes | null, parts: { came?: Rated | null; past?: Rated | null; /** From `undrawnPoints`: points of which nobody knows the visitors, in this period and in the one before, and whether the whole has such days. With `short` the one before has too few visits in it, and is held against nothing. */ unknown?: { now: boolean[]; was: boolean[]; partly?: { now: boolean; was: boolean }; short?: boolean } } = {}) {
  const seen = (point: SeriesPoint, unknown?: boolean) => (unknown ? {} : values(point)), whole = (all: typeof web.totals, partly?: boolean) => seen(all as unknown as SeriesPoint, partly && !all.visitors);
  const spent = parts.came ? parts.came.ads : came?.ads, spentBefore = parts.past ? parts.past.ads : past?.ads;
  return {
    totals: { ...whole(web.totals, parts.unknown?.partly?.now), ...came?.totals, ...rated(parts.came?.totals), ...adsAt(spent) } as Record<string, number>, previousTotals: { ...(parts.unknown?.short ? {} : whole(web.previous, parts.unknown?.partly?.was)), ...past?.totals, ...rated(parts.past?.totals), ...adsAt(spentBefore) } as Record<string, number>,
    points: web.series.map((point, i) => { const was = web.previousSeries[i]; return { ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: { ...seen(point, parts.unknown?.now[i]), ...came?.points[i], ...rated(parts.came?.points[i]), ...adsAt(spent?.points?.[i]) } as Record<string, number>, previous: was ? ({ ...seen(was, parts.unknown?.was[i]), ...past?.points[i], ...rated(parts.past?.points[i]), ...adsAt(spentBefore?.points?.[i]) } as Record<string, number>) : ({} as Record<string, number>) }; }),
  };
}
