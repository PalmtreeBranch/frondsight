/** What somebody can fill in below a report of the reference, to ask it with their own numbers. */
import { FILTER_NAMES, testsFor } from "../query/filters.ts";
import { reportByName } from "../reports/registry.ts";
import given from "./examples.json" with { type: "json" };

export interface TryField {
  name: string; needed: boolean; /** `day` is written as 2026-12-01, and `list` as JSON. A list of plain words is text with commas. */ kind: "choice" | "number" | "day" | "text" | "list";
  options?: string[]; min?: number; max?: number; /** What the example on the page asks for. A name or an id in it belongs to the made-up site, so it is left out. */ start?: string;
}
export interface Trying { fields: TryField[]; /** Every filter, and what can stand behind its name: nothing, `.not` and so on. The name of a property comes behind `account:`. None when the report takes no filters. */ filters: { key: string; tests: string[] }[] }

export function tryingOf(name: string): Trying | undefined {
  const report = reportByName(name); if (!report) return undefined;
  const needed = new Set(report.input.required ?? []), ask: Record<string, string> = (given as Record<string, { ask?: object }>)[name]?.ask as Record<string, string> ?? {}, fields: TryField[] = [];
  for (const [name, { type, enum: options, minimum: min, maximum: max, items }] of Object.entries(report.input.properties as Record<string, { type?: string; enum?: string[]; minimum?: number; maximum?: number; items?: { enum?: string[] } }>)) {
    if (name === "filters") continue;
    const kind = options || type === "boolean" ? "choice" : type === "integer" ? "number" : type === "array" && !items?.enum ? "list" : name === "from" || name === "to" ? "day" : "text";
    fields.push({ name, needed: needed.has(name), kind, ...(kind === "choice" ? { options: options ?? ["true", "false"] } : {}), ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(ask[name] && (kind === "choice" || kind === "number") ? { start: ask[name] } : {}) });
  }
  const filters = new Map<string, string[]>();
  if ("filters" in report.input.properties) { for (const name of FILTER_NAMES as string[]) { const [key, ...test] = name.split("."); filters.set(key, [...(filters.get(key) ?? []), test.length ? `.${test.join(".")}` : ""]); } filters.set("account:", testsFor("account:").map(test => (test === "is" ? "" : `.${test}`))); }
  return { fields: fields.toSorted((a, b) => Number(b.needed) - Number(a.needed)), filters: [...filters].map(([key, tests]) => ({ key, tests })) };
}
