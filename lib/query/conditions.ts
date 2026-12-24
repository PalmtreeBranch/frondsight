import type { Params } from "../core/db.ts";
import { cleanText } from "../ingest/privacy.ts";
import { meaning } from "./meaning.ts";

export type PropOp = "is" | "is_not" | "contains" | "gt" | "lt" | "exists" | "not_exists";
export interface PropFilter { key: string; op: PropOp; value?: string }
/** How a page is held against the one that is written down: the same, any other, one with this in it, one that ends with it. */
export type Match = "is" | "not" | "has" | "ends";
const MATCHES: Match[] = ["is", "not", "has", "ends"];
/** One thing that can happen: a named event, or a view of a page. `*` at the end of a page matches everything below it. Without `match` the page is the one that is written, and without `host` it can be on any. */
export interface Condition { event?: string; page?: string; match?: Match; host?: string; filters?: PropFilter[] }
/** `absent` turns a step around: whoever does it between the step before and the one after is out. */
export interface Step extends Condition { label?: string; absent?: true }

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
  const { event, page, match, host, filters } = input as Condition;
  if (match !== undefined && !MATCHES.includes(match)) throw new Error("match must be is, not, has or ends.");
  const part = match === "has" || match === "ends", condition: Condition = {}, given = typeof page === "string" ? textIn(page, 300) : "", path = part ? given.replace(/^\*+|\*+$/g, "") : given, name = typeof event === "string" ? textIn(event, 80) : "";
  // As it stands in the address of the page, or with everything around it that somebody copied along.
  const where = typeof host === "string" ? textIn(host, 200).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") : "";
  if (!path && ((match && match !== "is") || where)) throw new Error("Write the address of the page, such as /pricing.");
  if (path) Object.assign(condition, { page: part || path.startsWith("/") ? path : cleanText(`/${path}`, 300) }, match && match !== "is" ? { match } : {}, where ? { host: where } : {});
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

/** What a site calls its events, by the name that is stored. `titles()` of `lib/event-names.ts` gives them. */
export type Titles = Record<string, string>;
/** An event as it is shown: by the name that somebody gave it, or else in words. */
export const eventTitle = (name: string, titles?: Titles): string => (titles && Object.hasOwn(titles, name) ? titles[name] : humanEvent(name));

export function conditionLabel({ page, event, match = "is", host }: Condition, titles?: Titles): string {
  if (!page) return eventTitle(event ?? "", titles);
  const on = host ? ` on ${host}` : "", under = page.endsWith("/*") ? `under ${page.slice(0, -2)}` : page.endsWith("*") ? `that begins with ${page.slice(0, -1)}` : null;
  if (match === "has") return `Viewed a page with ${page} in it${on}`;
  if (match === "ends") return `Viewed a page that ends with ${page}${on}`;
  if (page === "/*" || page === "*") return match === "not" ? "Viewed no page of the website" : `Visited any page${on}`;
  if (match === "not") return `${under ? `Viewed a page that is not ${under}` : `Viewed another page than ${page}`}${on}`;
  return `${under ? `Viewed a page ${under}` : `Viewed ${page}`}${on}`;
}
/** A step in words, by the name that somebody gave it if there is one. */
export function stepLabel(step: Step, titles?: Titles): string {
  if (step.label || !step.absent) return step.label || conditionLabel(step, titles);
  const what = conditionLabel(step, titles);
  return step.page ? what.replace(/^Viewed /, "Did not view ").replace(/^Visited /, "Did not visit ") : `Did not do "${what}"`;
}

/** "onb_call_succeeded" reads as "Onb call succeeded"; the raw name stays available next to it. */
export function humanEvent(name: string): string {
  if (name === "$pageview") return "Page view";
  if (isMoneyWord(name)) return meaning(name)!.label;
  const words = name.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A page without the slash that many people write at its end. Pages are stored without it, see `scrubPath`. */
export const bare = (page: string) => page.replace(/(.)\/+$/, "$1");

/**
 * Whether a row is this event. Paid, renewed and the others are words for what several events say, whatever a payment company
 * calls it. An event of the site with the same name goes on counting, so what was saved before the words finds what it found.
 */
function eventIs(name: string | undefined, params: Params, alias: string): string {
  const same = `${alias}.name = ${params.add(name)}`, said = isMoneyWord(name) ? meaning(name!)!.event!(alias) : null;
  return said ? `((${said}) or ${same})` : same;
}
/** The words for money, in the order in which menus offer them, and what each of them is a case of: null is everything with an amount. */
const CASES: Readonly<Record<string, string | null>> = { paid: null, renewed: null, refunded: null, trial_converted: "subscription_started" };
export const MONEY_WORDS: readonly string[] = Object.keys(CASES);
export const isMoneyWord = (name: string | undefined): boolean => Object.hasOwn(CASES, name ?? "");
/** The event to look among for a name that somebody chose: null for all that have an amount. Whatever is no such word is an event itself. */
export const among = (name: string): string | null => (isMoneyWord(name) ? CASES[name] : name);

export function conditionSql(condition: Condition, params: Params, alias = "e"): string {
  const parts: string[] = [];
  if (condition.page) {
    parts.push(`${alias}.name = '$pageview'`);
    const { page, match = "is", host } = condition;
    let test: string;
    if (match === "has") test = `position(lower(${params.add(page)}) in lower(${alias}.path)) > 0`;
    else if (match === "ends") { const end = params.add(bare(page)); test = `lower(right(${alias}.path, char_length(${end}))) = lower(${end})`; }
    else if (page.endsWith("*")) {
      const prefix = page.slice(0, -1);
      const itself = prefix.replace(/\/$/, "");
      test = `(starts_with(${alias}.path, ${params.add(prefix)})${prefix.endsWith("/") && itself ? ` or ${alias}.path = ${params.add(itself)}` : ""})`;
    } else test = `${alias}.path = ${params.add(bare(page))}`;
    parts.push(match === "not" ? `not ${test}` : test);
    if (host) parts.push(`${alias}.hostname = ${params.add(host)}`);
  } else parts.push(eventIs(condition.event, params, alias));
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
