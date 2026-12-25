/** Shared axis-scaling and monotone cubic spline math for FrondSight charts. */

export type ScaleUnit = "count" | "number" | "percent" | "seconds" | "money";

const DURATION_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 14_400, 28_800, 86_400,
];

/**
 * Computes human-friendly axis tick marks for counts, percentages, durations, and currency values.
 */
export function niceScale(min: number, max: number, unit: ScaleUnit, targetSteps = 3): { min: number; max: number; ticks: number[] } {
  const lowerBound = min < 0 ? min : unit === "percent" ? Math.max(0, min - (max - min) * 0.8) : 0;
  const rawStep = (max - lowerBound || 1) / targetSteps;
  const order = Math.max(unit === "count" ? 1 : 0, 10 ** Math.floor(Math.log10(rawStep)));

  const candidates =
    unit === "seconds"
      ? DURATION_STEPS
      : (unit === "count" && order === 1 ? [1, 2, 3, 4, 5, 10] : [1, 2, 2.5, 5, 10]).map(factor => factor * order);
  const step = candidates.find(candidate => candidate >= rawStep * 0.9999) ?? rawStep;

  const start = Math.floor(lowerBound / step + 1e-9) * step;
  const ticks = [start];
  const minTicks = unit === "count" && max < 3 ? Math.max(2, Math.ceil(max) + 1) : 4;
  while (ticks.length < minTicks || ticks[ticks.length - 1] < max - step * 1e-6) {
    ticks.push(start + step * ticks.length);
  }
  if (unit === "percent" && max <= 1 && ticks[ticks.length - 1] > 1.0001) {
    return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  }
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

/**
 * Rounds up a bar-band maximum to a clean tick value (whole numbers for counts).
 */
export function roundTop(max: number, unit: ScaleUnit): number {
  if (max <= 0) return 1;
  const order = 10 ** Math.floor(Math.log10(max) + 1e-9);
  const top = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(m => m * order).find(v => v >= max * 0.9999) ?? max;
  return unit === "count" ? Math.max(1, Math.ceil(top)) : top;
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline path segments so curves never overshoot data points.
 */
export function smoothParts(points: [number, number][]): string[] {
  if (points.length < 3) {
    return points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const n = points.length;
  const secants = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map((_, i) => {
    if (i === 0) return secants[0];
    if (i === n - 1) return secants[n - 2];
    const left = secants[i - 1];
    const right = secants[i];
    return left * right <= 0 ? 0 : (2 * left * right) / (left + right);
  });

  const segments = [`M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`];
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const dx = (x1 - x0) / 3;
    segments.push(
      `C${(x0 + dx).toFixed(1)} ${(y0 + tangents[i] * dx).toFixed(1)} ${(x1 - dx).toFixed(1)} ${(y1 - tangents[i + 1] * dx).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`,
    );
  }
  return segments;
}

export const smoothPath = (points: [number, number][]): string => smoothParts(points).join(" ");
