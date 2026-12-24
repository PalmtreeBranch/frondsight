import { slotAt } from "./range.ts";

/**
 * The funnel algorithm, kept free of the database so it can be tested on its own.
 *
 * Rows arrive sorted by entity, then time, then the lowest step they match. For each entity we remember, per step, the
 * newest entry into the funnel that has reached it. A newer entry always leaves more of the window, so it can replace an
 * older one. Steps are tried from last to first, so one event never counts for two steps in a row.
 */
export interface FunnelRow { entity: string; at: number; mask: number }
export interface FunnelProgress { entity: string; reached: number; times: number[]; entered: number; /** They did what the next step says nobody should, so there is no way on, whatever time is left. */ out?: true }
/** The steps that ask for something not to happen, and the moment that everything is seen at. */
export interface Gaps { absent: boolean[]; now: number }

type Chain = { start: number; times: number[]; /** The row it began with. */ row: number; out?: true };

/** `keep` is asked once for everybody, with the row of the first step that counts for them. */
export function walk(rows: FunnelRow[], steps: number, windowMs: number, range: { from: number; to: number }, ordering: "sequential" | "any" = "sequential", keep?: (row: number) => boolean, gaps?: Gaps): FunnelProgress[] {
  const result: FunnelProgress[] = [];
  let index = 0;
  while (index < rows.length) {
    const entity = rows[index].entity;
    let end = index;
    while (end < rows.length && rows[end].entity === entity) end++;
    const found = ordering === "any" ? anyOrder(rows, index, end, steps, windowMs, range) : gaps ? withGaps(rows, index, end, gaps, windowMs, range) : inOrder(rows, index, end, steps, windowMs, range);
    if (found && (!keep || keep(found.row))) result.push({ entity, reached: found.times.length, times: found.times, entered: found.start, ...(found.out ? { out: true as const } : {}) });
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

/**
 * With steps that must not happen. Somebody waits at the last thing they did, and three things can follow: the next step, which
 * takes along the steps in between; what they should not do, which ends this attempt; or the end of their time, and then they
 * have not done it for good. A step that did not happen has the time of what settled it.
 */
function withGaps(rows: FunnelRow[], from: number, to: number, { absent, now }: Gaps, windowMs: number, range: { from: number; to: number }): Chain | undefined {
  type Try = Chain & { /** The first step in the funnel that they did against its wish, and when. */ broke?: number; at?: number };
  const steps = absent.length, before = absent.map((_, i) => { let k = i - 1; while (k >= 0 && absent[k]) k--; return k; }), next = absent.map((_, i) => { let k = i + 1; while (k < steps && absent[k]) k++; return k; });
  // For each step the attempt with the latest start, which leaves the most time for what follows, the one that has waited the longest, whose time is over first, and those that broke off.
  const newest: (Try | undefined)[] = new Array(steps), oldest: (Try | undefined)[] = new Array(steps), broken: Try[][] = absent.map(() => []);
  let best: Chain | undefined;
  const settle = (step: number, item: Try, over: boolean) => {
    const missing = item.broke !== undefined ? item.broke - step - 1 : over ? next[step] - step - 1 : 0, found: Chain = { start: item.start, row: item.row, times: [...item.times, ...new Array<number>(missing).fill(item.at ?? item.start + windowMs)], ...(item.broke !== undefined ? { out: true as const } : {}) };
    const more = !best ? 1 : found.times.length - best.times.length || (found.times.length === steps ? best.times[steps - 1] - found.times[steps - 1] : found.start - best.start || Number(!!best.out) - Number(!!found.out));
    if (more > 0) best = found;
  };
  for (let i = from; i < to; i++) {
    const { at, mask } = rows[i];
    for (let step = steps - 1; step >= 0; step--) {
      if (!(mask & (1 << step))) continue;
      const last = before[step];
      if (absent[step]) {
        // Only what happens in their time counts against them. Whoever got through it before has done the step.
        const open = new Set([oldest[last], newest[last]]);
        for (const item of open) if (item) { if (at - item.start > windowMs) settle(last, item, true); else broken[last].push(Object.assign(item, { broke: step, at })); }
        oldest[last] = newest[last] = undefined;
        for (const item of broken[last]) if (step < item.broke! && at - item.start <= windowMs) Object.assign(item, { broke: step, at });
        // With one such step in a row nothing can change any more. With several, an earlier one of them can still be broken.
        while (broken[last].length > (next[last] - last > 2 ? 50 : 0)) settle(last, broken[last].shift()!, false);
        continue;
      }
      if (step === 0 && (at < range.from || at >= range.to)) continue;
      const earlier = step ? newest[last] : undefined;
      if (step && (!earlier || at - earlier.start > windowMs || newest[step]?.start === earlier.start)) continue;
      const item: Try = earlier ? { start: earlier.start, row: earlier.row, times: [...earlier.times, ...new Array<number>(step - last).fill(at)] } : { start: at, row: i, times: [at] }, first = oldest[step];
      newest[step] = item;
      if (next[step] === step + 1) settle(step, item, false);
      else if (!first || at - first.start > windowMs) { if (first) settle(step, first, true); oldest[step] = item; }
    }
  }
  for (let step = 0; step < steps; step++) for (const item of [...broken[step], oldest[step], newest[step]]) if (item) settle(step, item, item.start + windowMs <= now);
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
