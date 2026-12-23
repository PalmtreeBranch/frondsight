import { count, decimal, duration, money, percent, short } from "@/lib/format.ts";

/** What a figure is made of: things that are counted, a number with decimals, a share, seconds, or money. */
export type Unit = "count" | "number" | "percent" | "seconds" | "money";
/** `format` is for whoever reads it closely, `axis` for the scale beside a chart, where it has to be short. */
export function written(unit: Unit, currency = "USD"): { format: (value: number) => string; axis: (value: number) => string } {
  if (unit === "percent") return { format: value => percent(value, 1), axis: value => `${Math.round(value * 1_000) / 10}%` };
  if (unit === "seconds") return { format: duration, axis: value => (value >= 3600 && value % 3600 === 0 ? `${value / 3600}h` : value >= 60 && value % 60 === 0 ? `${value / 60}m` : duration(value)) };
  if (unit === "money") return { format: value => money(value, currency), axis: short };
  return { format: unit === "count" ? count : decimal, axis: short };
}
