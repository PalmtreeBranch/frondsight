/** Holds an answer against what the reference of the API says about it. */
import type { Field, Fields } from "../lib/docs/answers.ts";

/** Goes through an answer with what is said about it. `seen` collects the paths that had something in them. */
export function odd(value: any, fields: Fields, path: string, seen: Set<string>): string[] {
  const out: string[] = [];
  for (const name of Object.keys(value)) if (!(name in fields)) out.push(`${path}.${name} has no sentence: ${JSON.stringify(value[name])?.slice(0, 80)}`);
  for (const [name, field] of Object.entries(fields)) {
    const here = `${path}.${name}`, one = value[name];
    if (one === undefined) { if (!field.sometimes) out.push(`${here} is not there`); continue; }
    if (one === null) { if (!field.empty) out.push(`${here} is null`); continue; }
    seen.add(here); out.push(...wrong(one, field, here, seen));
  }
  return out;
}
const PLAIN: Record<string, (value: unknown) => boolean> = {
  number: value => typeof value === "number", text: value => typeof value === "string" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(value), "true or false": value => typeof value === "boolean",
  moment: value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value), day: value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value),
};
function wrong(value: any, field: Field, here: string, seen: Set<string>): string[] {
  if (field.kind === "object") return value && typeof value === "object" && !Array.isArray(value) ? (field.of ? odd(value, field.of, here, seen) : []) : [`${here} is no object`];
  if (field.kind !== "list") return PLAIN[field.kind](value) ? [] : [`${here} is not a ${field.kind}: ${JSON.stringify(value).slice(0, 60)}`];
  if (!Array.isArray(value)) return [`${here} is no list`];
  return value.flatMap(one => (one === null ? (field.holes ? [] : [`${here} has a null in it`]) : field.of ? odd(one, field.of, here, seen) : PLAIN[field.each!](one) ? [] : [`${here} holds something that is not a ${field.each}: ${JSON.stringify(one).slice(0, 60)}`]));
}
/** The path of every field that has a sentence. */
export const paths = (fields: Fields, path: string): string[] => Object.entries(fields).flatMap(([name, field]) => [`${path}.${name}`, ...(field.of ? paths(field.of, `${path}.${name}`) : [])]);
