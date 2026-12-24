import { slotAt } from "./range.ts";

/**
 * The funnel algorithm, kept free of the database so it can be tested on its own.
 *
 * Rows arrive sorted by entity, then time, then the lowest step they match. For each entity we remember, per step, the
 * newest entry into the funnel that has reached it. A newer entry always leaves more of the window, so it can replace an
 * older one. Steps are tried from last to first, so one event never counts for two steps in a row.
 */
export interface FunnelRow { entity: string; at: number; mask: number }
export interface FunnelProgress { entity: string; reached: number; times: number[]; entered: number }

type Chain = { start: number; times: number[]; /** The row it began with. */ row: number };

/** `keep` is asked once for everybody, with the row of the first step that counts for them. */
export function walk(rows: FunnelRow[], steps: number, windowMs: number, range: { from: number; to: number }, ordering: "sequential" | "any" = "sequential", keep?: (row: number) => boolean): FunnelProgress[] {
  const result: FunnelProgress[] = [];
  let index = 0;
  while (index < rows.length) {
    const entity = rows[index].entity;
    let end = index;
    while (end < rows.length && rows[end].entity === entity) end++;
    const found = ordering === "any" ? anyOrder(rows, index, end, steps, windowMs, range) : inOrder(rows, index, end, steps, windowMs, range);
    if (found && (!keep || keep(found.row))) result.push({ entity, reached: found.times.length, times: found.times, entered: found.start });
    index = end;
  }
  return result;
}

function inOrder(rows: FunnelRow[], from: number, to: number, steps: number, windowMs: number, range: { from: number; to: number }): Chain | undefined {
  const chains: (Chain | undefined)[] = new Array(steps).fill(undefined);
  let best: Chain | undefined;
  for (let i = from; i < to; i++) {
    const { at, mask } = rows[i];
    for (let step = steps - 1; step >= 0; step--) {
      if (!(mask & (1 << step))) continue;
      if (step === 0) {
        if (at < range.from || at >= range.to) continue;
        chains[0] = { start: at, times: [at], row: i };
      } else {
        const before = chains[step - 1];
        // Doing the same step again changes nothing: the first time is the one that counts.
        if (!before || at - before.start > windowMs || chains[step]?.start === before.start) continue;
        chains[step] = { start: before.start, times: [...before.times, at], row: before.row };
      }
      const chain = chains[step]!;
      // Someone who stopped and started over is measured on the latest attempt; someone who finished, on the first success.
      if (!best || chain.times.length > best.times.length || (chain.times.length === best.times.length && best.times.length < steps && chain.start > best.start)) best = chain;
    }
  }
  return best;
}

/** For milestones recorded late or out of order: a step counts when it and every step before it fall within the window. */
function anyOrder(rows: FunnelRow[], from: number, to: number, steps: number, windowMs: number, range: { from: number; to: number }): Chain | undefined {
  let row = from;
  while (row < to && !(rows[row].mask & 1 && rows[row].at >= range.from && rows[row].at < range.to)) row++;
  if (row === to) return undefined;
  const entered = rows[row].at;
  const times = [entered];
  for (let step = 1; step < steps; step++) {
    let found: number | undefined;
    for (let i = from; i < to && found === undefined; i++) if (rows[i].mask & (1 << step) && Math.abs(rows[i].at - entered) <= windowMs) found = rows[i].at;
    if (found === undefined) break;
    times.push(found);
  }
  return { start: entered, times, row };
}

/** How many started in every slot of a chart, and how many of those finished. */
export function trend(progress: FunnelProgress[], steps: number, slots: { at: string; start: number }[]): { at: string; entered: number; completed: number }[] {
  const points = slots.map(({ at }) => ({ at, entered: 0, completed: 0 }));
  for (const entry of progress) {
    const point = points[slotAt(slots, entry.entered)];
    if (point) { point.entered++; if (entry.reached === steps) point.completed++; }
  }
  return points;
}

/**
 * How far two shares lie apart, in standard errors. `won` of `all` finished, and `wonWith` of `allWith` among those who
 * have something in common. Above three, chance is an unlikely explanation.
 */
export function apart(wonWith: number, allWith: number, won: number, all: number): number {
  const without = all - allWith, share = won / all, error = Math.sqrt(share * (1 - share) * (1 / allWith + 1 / without));
  return allWith && without && error ? (wonWith / allWith - (won - wonWith) / without) / error : 0;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
