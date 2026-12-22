/** What a line of the mapping reads, the way you would say it. */
import { humanEvent } from "../query/conditions.ts";
import type { AccountStream, EventStream, Mapping, Where } from "./mapping.ts";

export const plainTable = (table: string) => table.replace(/^public\./, "");
const OPS = { eq: "is", neq: "is not", in: "is", not_in: "is not", gt: "is more than", lt: "is less than" } as const, WHEN = { gt: "is after", lt: "is before" } as const;
export const listed = (values: unknown[], joint: string) => (values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} ${joint} ${values.at(-1)}`);
export const conditionWords = ({ column, op, value }: Where) => (op === "is_null" ? `${column} is empty` : op === "not_null" ? `${column} is filled in` : `${column} ${(op === "gt" || op === "lt") && /^\d{4}-\d\d-\d\d/.test(String(value)) ? WHEN[op] : OPS[op]} ${Array.isArray(value) ? listed(value, "or") : value}`);
/** A condition that somebody started and did not finish. It would match every row or none. */
export const isOpen = ({ op, value }: Where) => op !== "is_null" && op !== "not_null" && (Array.isArray(value) ? !value.length : value === undefined || value === "");

const small = (text: string) => text.replace(/^\p{Lu}(?!\p{Lu})/u, letter => letter.toLowerCase());
const capital = (text: string) => text.replace(/^\p{Ll}/u, letter => letter.toUpperCase());

/** The name an event gets, or the first few when every row brings its own. */
export function eventLabel(stream: EventStream, values?: string[]): string {
  if (typeof stream.event === "string") return humanEvent(stream.event);
  const { column, prefix = "" } = stream.event;
  if (!values?.length) return capital(plainTable(stream.table).replace(/[._]+/g, " "));
  const names = values.map(value => small(humanEvent(prefix + value)));
  return capital(names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : listed(names, "and"));
}

export function describeEvent(stream: EventStream): string {
  const table = plainTable(stream.table), moment = (item: Where) => item.op === "not_null" && item.column === stream.time;
  const start = typeof stream.event !== "string" ? `Every row in ${table}, named by ${stream.event.column}` : (stream.where ?? []).some(moment) ? `When ${stream.time} is filled in, in ${table}` : `Every new row in ${table}`;
  const only = (stream.where ?? []).filter(item => !moment(item)).map(conditionWords).join(" and ");
  return `${start}${only ? `, where ${only}` : ""}${stream.revenue ? `, with ${stream.revenue.amount} as the money` : ""}${stream.through?.length ? `, found through ${listed(stream.through.map(hop => plainTable(hop.table)), "and")}` : ""}`;
}

/** What a line is called in a sentence, for everything the mapping knows only by a name of its own. */
export const lineNames = (...mappings: (Mapping | undefined)[]) => new Map(mappings.flatMap(mapping => [...(mapping?.accounts ?? []).map((stream): [string, string] => [stream.name, `what is kept from ${plainTable(stream.table)}`]), ...(mapping?.events ?? []).map((stream): [string, string] => [stream.name, small(eventLabel(stream))])]));
/** Notes start with the name of a line. The same note about several of them is said once. */
export function sayOnce(notes: string[], mapping?: Mapping): string[] {
  const names = lineNames(mapping), said = new Map<string, string[]>();
  for (const note of notes) { const cut = note.indexOf(": "), name = cut > 0 ? names.get(note.slice(0, cut)) : undefined, text = name ? note.slice(cut + 2) : note; said.set(text, [...(said.get(text) ?? []), ...(name ? [name] : [])]); }
  return [...said].map(([text, who]) => (who.length ? `${capital(listed(who, "and"))}: ${text}` : text));
}

/** What a table adds to what is known about a customer. */
export function describeAccount(stream: AccountStream): string {
  // Postgres stores the shortest first. Said in that order, the words are the same before and after a save.
  const keys = Object.keys(stream.props ?? {}).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  return stream.attribution && Object.keys(stream.attribution).length ? `Where they came from${keys.length ? `, and ${listed(keys, "and")}` : ""}` : keys.length ? capital(listed(keys, "and")) : "Nothing yet";
}
