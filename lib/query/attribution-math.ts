/** Ways to share out one signup or one payment between the visits that led to it. */
export const MODELS = {
  first: { label: "First visit", hint: "All of it goes to the visit that introduced them." },
  last: { label: "Last visit", hint: "All of it goes to the last visit on the way." },
  last_known: { label: "Last known source", hint: "All of it goes to the last visit that came from somewhere. Direct visits are skipped." },
  linear: { label: "Equal shares", hint: "Every visit on the way gets the same share." },
  position: { label: "First and last most", hint: "40% each to the first and the last visit. The ones between share the rest." },
  decay: { label: "Recent visits most", hint: "A visit counts half as much for every week that passed after it." },
} as const;
export type Model = keyof typeof MODELS;
export const isModel = (value: unknown): value is Model => typeof value === "string" && Object.hasOwn(MODELS, value);

/** What is counted here when no visit is known at all. */
export const UNKNOWN = "(unknown)";
/** What a signup or a lead can say without a visit. An account that knows no country says nothing about it, while one without a campaign had none: only these say something by being empty. */
export const TELLS: readonly string[] = ["channel", "service", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "entry"];
/** Whether that is so for a way to split a report. Of anything else, such as the country, nobody knows it without a visit. */
export const isTold = (by: string) => by === "link" || by === "whole_link" || TELLS.includes(by);

const WEEK = 7 * 86_400_000;

/** The share of each step, oldest first. The shares always add up to one. */
export function credit(steps: readonly { at: number; direct: boolean }[], model: Model): number[] {
  const n = steps.length, all = (index: number) => steps.map((_, i) => (i === index ? 1 : 0));
  if (!n) return [];
  if (model === "first") return all(0);
  if (model === "last") return all(n - 1);
  if (model === "last_known") { const known = steps.findLastIndex(step => !step.direct); return all(known < 0 ? n - 1 : known); }
  if (model === "linear") return steps.map(() => 1 / n);
  if (model === "position") return n === 1 ? [1] : n === 2 ? [.5, .5] : steps.map((_, i) => (i === 0 || i === n - 1 ? .4 : .2 / (n - 2)));
  const weights = steps.map(step => 2 ** ((step.at - steps[n - 1].at) / WEEK)), sum = weights.reduce((total, weight) => total + weight, 0);
  return weights.map(weight => weight / sum);
}

/** "Email, Email, Direct" reads as "Email, Direct". */
export const collapse = (names: readonly string[]) => names.filter((name, i) => name !== names[i - 1]);

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
