/** What a line of the mapping reads, the way you would say it. */
import { humanEvent } from "../query/conditions.ts";
import { linesOf, type AccountStream, type EventStream, type LeadStream, type Line, type Mapping, type SubscriptionStream, type Where } from "./mapping.ts";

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

const only = (where: Where[] | undefined) => (where?.length ? `, where ${where.map(conditionWords).join(" and ")}` : "");
const every = (interval: string) => (interval === "once" ? "once" : /^\d/.test(interval) ? `every ${interval}` : `a ${interval}`);
/** What a subscription costs, and from which column anybody knows. */
export function describeSubscription(stream: SubscriptionStream): string {
  const { interval = "month", amount, prices } = stream, at = (column: string) => (column.startsWith("plans.") ? `${column.slice(6)} from ${plainTable(stream.plans?.table ?? "")}` : column);
  const price = prices ? `a price for each ${at(stream.plan ?? "plan")}` : amount === undefined ? "" : `${typeof amount === "string" ? at(amount) : amount} as the price ${typeof interval === "string" ? every(interval) : `per ${at(interval.column)}`}`;
  return `Every row in ${plainTable(stream.table)}${only(stream.where)}${price && `, with ${price}`}${stream.quantity ? `, times ${stream.quantity}` : ""}`;
}
export const leadLabel = (stream: LeadStream) => (typeof stream.kind === "string" ? stream.kind : capital(plainTable(stream.table).replace(/[._]+/g, " ")));
export const describeLead = (stream: LeadStream) => `Every new row in ${plainTable(stream.table)}${typeof stream.kind === "string" ? "" : `, named by ${stream.kind.column}`}${only(stream.where)}${stream.visit ? `, with the visit from ${stream.visit}` : ""}`;

/** Every line as a list says it: what it is, and where that comes from. `values` finds the names that a column holds. */
export const listLines = (mapping: Mapping | undefined, nouns: string, values?: (stream: EventStream) => string[] | undefined) => linesOf(mapping).map(({ kind, stream }, i) => {
  const { name } = stream, own = capital(plainTable(stream.table).replace(/[._]+/g, " "));
  // The table with the customers themselves is always the first one.
  if (kind === "accounts") return { name, label: i ? describeAccount(stream) : capital(nouns), from: `From ${plainTable(stream.table)}` };
  return kind === "events" ? { name, label: eventLabel(stream, values?.(stream)), from: describeEvent(stream) } : kind === "leads" ? { name, label: leadLabel(stream), from: describeLead(stream) } : { name, label: own, from: describeSubscription(stream) };
});

/** What a line is called in a sentence, for everything the mapping knows only by a name of its own. */
export const nameOf = ({ kind, stream }: Line) => (kind === "accounts" ? `what is kept from ${plainTable(stream.table)}` : kind === "events" ? small(eventLabel(stream)) : `the ${kind} in ${plainTable(stream.table)}`);
export const lineNames = (...mappings: (Mapping | undefined)[]) => new Map(mappings.flatMap(mapping => linesOf(mapping).map((line): [string, string] => [line.stream.name, nameOf(line)])));
/** Notes start with the name of a line. The same note about several of them is said once. */
export function sayOnce(notes: string[], mapping?: Mapping): string[] {
  const names = lineNames(mapping), said = new Map<string, string[]>();
  for (const note of notes) { const cut = note.indexOf(": "), name = cut > 0 ? names.get(note.slice(0, cut)) : undefined, text = name ? note.slice(cut + 2) : note; said.set(text, [...(said.get(text) ?? []), ...(name ? [name] : [])]); }
  return [...said].map(([text, who]) => (who.length ? `${capital(listed(who, "and"))}: ${text}` : text));
}

/** What a table adds to what is known about a customer. */
export function describeAccount(stream: AccountStream): string {
  // Postgres stores the shortest first. Said in that order, the words are the same before and after a save.
  const keys = [...Object.keys(stream.props ?? {}).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)), ...(stream.stripe_customer ? [`who pays (${stream.stripe_customer})`] : [])];
  return stream.attribution && Object.keys(stream.attribution).length ? `Where they came from${keys.length ? `, and ${listed(keys, "and")}` : ""}` : keys.length ? capital(listed(keys, "and")) : "Nothing yet";
}
