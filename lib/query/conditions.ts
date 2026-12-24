import type { Params } from "../core/db.ts";
import { cleanText } from "../ingest/privacy.ts";
import { isProvider, PROVIDERS } from "../payments/names.ts";

export type PropOp = "is" | "is_not" | "contains" | "gt" | "lt" | "exists" | "not_exists";
export interface PropFilter { key: string; op: PropOp; value?: string }
/** One thing that can happen: a named event, or a view of a page. `*` at the end of a page matches everything below it. */
export interface Condition { event?: string; page?: string; filters?: PropFilter[] }
export interface Step extends Condition { label?: string }

const OPS: PropOp[] = ["is", "is_not", "contains", "gt", "lt", "exists", "not_exists"];

/** Whether a filter says enough to be used. One that is still being written is left out of the numbers shown meanwhile. */
export const isWritten = ({ key, op, value = "" }: PropFilter) => !!key.trim() && (op === "exists" || op === "not_exists" || (!!value.trim() && ((op !== "gt" && op !== "lt") || Number.isFinite(Number(value)))));

/**
 * What somebody sent as a word, the way events are stored: without a zero byte or half a letter, which Postgres refuses, and
 * without signs that nobody sees. A list or an object is no word, and counts as nothing.
 */
export const textIn = (value: unknown, most: number): string => (["string", "number", "boolean"].includes(typeof value) ? cleanText(String(value).trim(), most).trim() : "");

export function parseCondition(input: unknown): Condition {
  if (!input || typeof input !== "object") throw new Error("Choose an event or a page.");
  const { event, page, filters } = input as Condition;
  const condition: Condition = {}, path = typeof page === "string" ? textIn(page, 300) : "", name = typeof event === "string" ? textIn(event, 80) : "";
  if (path) condition.page = path.startsWith("/") ? path : cleanText(`/${path}`, 300);
  else if (name) condition.event = name;
  else throw new Error("Choose an event or a page.");
  // Whatever is left out in silence makes a number of something that nobody asked for.
  if (filters && !Array.isArray(filters)) throw new Error('filters must be a list, for example [{"key":"plan","op":"is","value":"pro"}].');
  if (filters && filters.length > 5) throw new Error("5 filters are the most.");
  if (filters?.length) condition.filters = filters.map(filter => {
    const key = typeof filter?.key === "string" ? textIn(filter.key, 64) : "", value = textIn(filter?.value, 200);
    if (!key || !OPS.includes(filter.op)) throw new Error("Choose a property, or remove the empty filter.");
    if (filter.op === "exists" || filter.op === "not_exists") return { key, op: filter.op };
    if (!value) throw new Error(`Write a value for "${key}".`);
    if ((filter.op === "gt" || filter.op === "lt") && !Number.isFinite(Number(value))) throw new Error(`"${value}" is not a number.`);
    return { key, op: filter.op, value };
  });
  return condition;
}

export function conditionLabel({ page, event }: Condition): string {
  if (!page) return humanEvent(event ?? "");
  if (page === "/*" || page === "*") return "Visited any page";
  return page.endsWith("/*") ? `Viewed a page under ${page.slice(0, -2)}` : `Viewed ${page}`;
}

/** "onb_call_succeeded" reads as "Onb call succeeded"; the raw name stays available next to it. */
export function humanEvent(name: string): string {
  if (name === "$pageview") return "Page view";
  const words = name.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Why no visitor stands at some steps of a funnel that counts visitors: their events never come from a browser. Null where every step can be reached. */
export function beyondVisitors(steps: { label: string; sentBy?: string }[]): string | null {
  const found = [...new Map(steps.filter(step => step.sentBy).map(step => [step.label, step.sentBy!]))], names = found.map(([label]) => `"${label}"`);
  if (!found.length) return null;
  if (found.length > 1) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are not sent by a browser, so no visitor reaches them`;
  const [[, from]] = found;
  return `${names[0]} ${isProvider(from) ? `comes from ${PROVIDERS[from]}` : from === "sync" ? "comes from your database" : "is sent by your server"}, so no visitor reaches it`;
}

/** A page without the slash that many people write at its end. Pages are stored without it, see `scrubPath`. */
export const bare = (page: string) => page.replace(/(.)\/+$/, "$1");

export function conditionSql(condition: Condition, params: Params, alias = "e"): string {
  const parts: string[] = [];
  if (condition.page) {
    parts.push(`${alias}.name = '$pageview'`);
    if (condition.page.endsWith("*")) {
      const prefix = condition.page.slice(0, -1);
      const itself = prefix.replace(/\/$/, "");
      parts.push(`(starts_with(${alias}.path, ${params.add(prefix)})${prefix.endsWith("/") && itself ? ` or ${alias}.path = ${params.add(itself)}` : ""})`);
    } else parts.push(`${alias}.path = ${params.add(bare(condition.page))}`);
  } else parts.push(`${alias}.name = ${params.add(condition.event)}`);
  for (const { key, op, value = "" } of condition.filters ?? []) {
    const field = `${alias}.props ->> ${params.add(key)}`;
    if (op === "exists") parts.push(`${field} is not null`);
    else if (op === "not_exists") parts.push(`${field} is null`);
    else if (op === "is") parts.push(`${field} = ${params.add(value)}`);
    else if (op === "is_not") parts.push(`${field} is distinct from ${params.add(value)}`);
    else if (op === "contains") parts.push(`position(lower(${params.add(value)}) in lower(${field})) > 0`);
    else {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error(`"${value}" is not a number.`);
      // The cast sits behind a pattern check, so text in the same property cannot fail the query.
      parts.push(`case when ${field} ~ '^-?[0-9]+(\\.[0-9]+)?$' then (${field})::numeric ${op === "gt" ? ">" : "<"} ${params.add(number)} else false end`);
    }
  }
  return `(${parts.join(" and ")})`;
}
