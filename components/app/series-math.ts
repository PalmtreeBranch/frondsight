import { niceScale, smoothParts } from "@/components/arc-pro/analytics/chart";
import type { Unit } from "./written.ts";

/** What a chart of several lines or of stacked bars is drawn from. Nothing in here knows a page or a browser, so it can be tried on its own. */
export interface SeriesPoint {
  label: string; long: string;
  /** One for each series, in the same order. Null where nothing can be said, which leaves a gap in the line. */ values: (number | null)[];
  /** The same for the time before, when that is laid under. */ before?: (number | null)[];
}
export type Box = { width: number; height: number };
export interface Scale { min: number; max: number; ticks: number[] }
const n = (value: number) => value.toFixed(1), sum = (values: (number | null | undefined)[]) => values.reduce<number>((all, value) => all + (value ?? 0), 0);

/** All parts of a slot together, or null when none of them can be said. */
export const together = (values: (number | null)[] | undefined, shown: number[]): number | null => (values && shown.some(k => values[k] != null) ? sum(shown.map(k => values[k])) : null);

/** One scale for everything that is shown, and for a line across when there is one (`limit`). Bars stand on nothing, so theirs always has it. Of three scales with more or fewer steps it takes the one that leaves the least room empty. */
export function scaleOf(kind: "lines" | "bars", points: SeriesPoint[], shown: number[], unit: Unit, limit?: number): Scale {
  const all = kind === "bars" ? points.flatMap(({ values, before }) => { const some = shown.map(k => values[k] ?? 0); return [0, sum(some.map(value => Math.max(0, value))), sum(some.map(value => Math.min(0, value))), together(before, shown) ?? 0]; })
    : points.flatMap(({ values, before }) => shown.flatMap(k => [values[k], before?.[k]])).filter((value): value is number => value != null);
  if (!all.some(Boolean)) return { min: 0, max: 1, ticks: [0] };
  if (limit !== undefined) all.push(limit);
  return [3, 4, 5].map(steps => niceScale(Math.min(...all), Math.max(...all), unit === "number" ? "money" : unit, steps)).reduce((best, next) => (next.max - next.min < (best.max - best.min) * .999 ? next : best));
}

/** What is settled, what can still change, and points that stand alone between two gaps. */
export interface Drawn { done: string; open: string; alone: [x: number, y: number][] }

export function linePaths(values: (number | null | undefined)[], x: (i: number) => number, y: (value: number) => number, openFrom = Infinity): Drawn {
  const drawn: Drawn = { done: "", open: "", alone: [] };
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) continue;
    const from = i;
    while (i + 1 < values.length && values[i + 1] != null) i++;
    const run = values.slice(from, i + 1).map((value, k): [number, number] => [x(from + k), y(value!)]), parts = smoothParts(run), cut = Math.min(parts.length, Math.max(0, openFrom - from));
    if (run.length === 1) { drawn.alone.push(run[0]); continue; }
    if (cut > 1) drawn.done += parts.slice(0, cut).join(" ");
    // It goes on from the last point that is settled.
    if (cut < parts.length) drawn.open += (cut ? [`M${n(run[cut - 1][0])} ${n(run[cut - 1][1])}`, ...parts.slice(cut)] : parts).join(" ");
  }
  return drawn;
}

/** One path for each part that is shown, and one for the marks of the time before, in pixels. What is less than nothing hangs down from the line. */
export function barPaths(points: SeriesPoint[], shown: number[], scale: Scale, { width, height }: Box, openFrom = Infinity): { parts: { done: string; open: string }[]; before: string; wide: number } {
  const slot = width / points.length, wide = Math.min(24, slot > 6 ? slot - 2 : slot * .7), y = (value: number) => ((scale.max - value) / (scale.max - scale.min || 1)) * height, zero = y(0), parts = shown.map(() => ({ done: "", open: "" }));
  let before = "";
  points.forEach(({ values, before: was }, i) => {
    const x0 = (i + .5) * slot - wide / 2, x1 = x0 + wide;
    for (const sign of [1, -1]) {
      const here = shown.map((k, part) => ({ part, value: values[k] ?? 0 })).filter(({ value }) => value * sign > 0);
      let edge = zero;
      here.forEach(({ part, value }, nth) => {
        // Next to nothing is drawn as something. Between two parts there is a gap, as long as there is room for one.
        const high = Math.max(1.5, (Math.abs(value) / (scale.max - scale.min || 1)) * height), from = edge - sign * (nth && high > 4 ? 2 : 0), to = edge - sign * high, round = nth === here.length - 1 ? Math.min(4, wide / 2, Math.abs(from - to)) : 0;
        parts[part][i < openFrom ? "done" : "open"] += `M${n(x0)} ${n(from)}V${n(to + sign * round)}${round ? `Q${n(x0)} ${n(to)} ${n(x0 + round)} ${n(to)}` : ""}H${n(x1 - round)}${round ? `Q${n(x1)} ${n(to)} ${n(x1)} ${n(to + sign * round)}` : ""}V${n(from)}Z`;
        edge = to;
      });
    }
    const all = together(was, shown);
    if (all) before += `M${n(x0 - 1)} ${n(y(all))}H${n(x1 + 1)}`;
  });
  return { parts, before, wide };
}

/** Moves names that would lie on top of each other apart, as little as possible, and keeps all of them between 0 and `most`. */
export function apart(tops: number[], gap: number, most: number): number[] {
  const order = tops.map((_, i) => i).sort((a, b) => tops[a] - tops[b] || a - b), placed = [...tops];
  order.forEach((i, nth) => { if (nth) placed[i] = Math.max(placed[i], placed[order[nth - 1]] + gap); });
  let floor = most;
  for (const i of [...order].reverse()) { placed[i] = Math.min(placed[i], floor); floor = placed[i] - gap; }
  return placed;
}

/** What happened on a day, for the row above a chart. The shape says what kind it is: a note, a release or commit, somebody who wrote about you, a site that began to send visitors, or a day unlike the others. */
export type MarkKind = "note" | "release" | "mention" | "site" | "unusual";
export interface Mark { /** Which point of the chart it belongs to. */ at: number; kind: MarkKind; count: number; /** The first of them in words, for whoever points at it. */ lines: string[] }
export interface Gathered { from: number; to: number; left: number; kind: MarkKind; count: number; lines: string[]; /** They are not all of one kind. */ mixed: boolean }

/** With a year of days, marks stand closer than they are wide. Neighbours become one, which says how many it stands for. `left` gives the middle of a point in pixels. */
export function gather(marks: Mark[], left: (at: number) => number, room = 22): Gathered[] {
  const groups: (Gathered & { most: number })[] = [];
  for (const mark of [...marks].sort((a, b) => a.at - b.at)) {
    const last = groups.at(-1), x = left(mark.at);
    if (last && x - last.left < room) {
      last.mixed ||= mark.kind !== last.kind;
      if (mark.count > last.most) { last.kind = mark.kind; last.most = mark.count; }
      last.to = mark.at; last.left = (left(last.from) + x) / 2; last.count += mark.count; last.lines.push(...mark.lines);
    } else groups.push({ from: mark.at, to: mark.at, left: x, kind: mark.kind, count: mark.count, lines: [...mark.lines], mixed: false, most: mark.count });
  }
  return groups.map(({ most: _, ...group }) => group);
}
