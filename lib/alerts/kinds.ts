import { an, count, country, money, several } from "../format.ts";
import { COUNTRIES } from "../search/countries.ts";
import { bare, conditionLabel, parseCondition, textIn, type Condition } from "../query/conditions.ts";
import type { Field } from "./fill.ts";

/**
 * What an alert can be about, besides accounts that are stuck or went quiet: something that happens, money, a trial, and what
 * other parts of FrondSight notice by themselves. Used in the form and on the server, so it asks no database.
 */
export const KINDS = {
  event: { label: "Something happens", hint: "Someone signs up, sends a form, opens a page, or anything else that you count." },
  payment: { label: "Somebody pays", hint: "Every payment, only the first of each customer, or money that goes back." },
  trial: { label: "A trial or a subscription", hint: "A trial begins, ends soon or becomes a customer, or somebody cancels." },
  traffic: { label: "Traffic jumps or stops", hint: "Many more visitors than usual at this time, or none at all." },
  stuck: { label: "Stuck on a step", hint: "An account did the first thing and not the next." },
  quiet: { label: "Gone quiet", hint: "An account that did something regularly has stopped." },
  likely: { label: "An account is likely to pay", hint: "An account begins to look like those that became customers." },
  shield: { label: "Fake visits arrive in a rush", hint: "Something sends made-up visits to this site." },
  broken: { label: "Something stopped working", hint: "A connection, a source of ad costs, a web address or a name of your own needs you." },
} as const satisfies Record<string, { label: string; hint: string }>;
export type Kind = keyof typeof KINDS;
/** Stands among the names that rules wait for, for whatever has an amount. An event of a customer can never be called that, because "$" is ours. */
export const PAYMENT = "$payment";
/** These look at what waits in `alert_queue`. */
export const ON_EVENTS = ["event", "payment", "trial"] as const satisfies readonly Kind[];

export const PAYMENTS = { all: "Every payment", first: "First payments only", refund: "Refunds" } as const;
export const TRIALS = { begins: "A trial begins", ends: "A trial ends in three days", won: "A trial becomes a customer", canceled: "Somebody cancels" } as const;
/** The event that each of them is, where there is one. That a trial ends soon is read from its date. */
export const TRIAL_EVENTS = { begins: "trial_started", ends: null, won: "subscription_started", canceled: "subscription_canceled" } as const satisfies Record<keyof typeof TRIALS, string | null>;

/** Something that has to hold as well before a message goes out. */
export type OnlyField = "country" | "source" | "device" | "page" | "plan" | "amount" | `property:${string}`;
export const OPS = { is: "is", is_not: "is not", contains: "contains", at_least: "is at least" } as const;
export type OnlyOp = keyof typeof OPS;
export interface Only { field: OnlyField; op: OnlyOp; value: string }
const TEXT: OnlyOp[] = ["is", "is_not", "contains"];
export const ONLY = {
  country: { label: "Country", ops: ["is", "is_not"] }, source: { label: "Source", ops: TEXT }, device: { label: "Device", ops: ["is", "is_not"] }, page: { label: "Page", ops: TEXT },
  plan: { label: "Plan", ops: TEXT }, amount: { label: "Amount", ops: ["at_least", "is"] },
} as const satisfies Record<string, { label: string; ops: readonly OnlyOp[] }>;
const PROPERTY_OPS: OnlyOp[] = [...TEXT, "at_least"];
export const DEVICES = ["Desktop", "Mobile", "Tablet"];
export const MOST = 5;

export interface EventConfig { event: Condition; /** Only the first time for each account. */ once: boolean; only: Only[] }
export interface PaymentConfig { which: keyof typeof PAYMENTS; /** In the currency of the site. */ from: number | null; only: Only[] }
export interface TrialConfig { what: keyof typeof TRIALS; only: Only[] }
export interface TrafficConfig { jump: boolean; stop: boolean }
export type Happens = { kind: "event"; config: EventConfig } | { kind: "payment"; config: PaymentConfig } | { kind: "trial"; config: TrialConfig };
export type Noticed = { kind: "traffic"; config: TrafficConfig } | { kind: "likely" | "shield" | "broken"; config: Record<string, never> };

/** What stands before the operator: the name of the property, or of the field. */
export const propertyOf = (field: string): string | null => /^property:(.{1,64})$/su.exec(field)?.[1] ?? null;
export const fieldLabel = (field: OnlyField): string => propertyOf(field) ?? ONLY[field as keyof typeof ONLY].label;
export const opsFor = (field: OnlyField): readonly OnlyOp[] => (propertyOf(field) ? PROPERTY_OPS : ONLY[field as keyof typeof ONLY].ops);
/** Which of them can be known. A payment happens on no page, and what a trial costs is not asked for. */
export const FIELDS_FOR = { event: ["country", "source", "device", "page", "plan", "amount"], payment: ["plan", "country", "source", "device"], trial: ["plan", "country", "source", "device"] } as const satisfies Record<(typeof ON_EVENTS)[number], (keyof typeof ONLY)[]>;

const CODES = new Set(COUNTRIES.values()), object = (value: unknown): Record<string, any> => (value && typeof value === "object" ? value as Record<string, any> : {});
const PLAIN = /^\d{1,12}(?:[.,]\d{1,4})?$/, GROUPED = /^[1-9]\d{0,2}(?:([\s.,'’])\d{3})(?:\1\d{3}){0,2}(?:(?!\1)[.,]\d{1,4})?$/;
/** Some write a thousand like this, and others one with three places behind it. */
const twoWays = (text: string) => /^-?[1-9]\d{0,2}\.\d{3}$/.test(text);
/**
 * A number the way somebody wrote it: "1,234.50", as this app writes them, "1 234,50" and "1.234,50", as others do. NaN for
 * anything else, and where nobody can be sure which one is meant. What a program sends as a number is that number.
 */
export function numberIn(given: unknown): number {
  if (typeof given === "number") return Math.abs(given) < 1e12 ? Math.round(given * 10_000) / 10_000 : NaN;
  const text = typeof given === "string" ? given.trim() : "", digits = text.replace(/^-/, ""), apart = GROUPED.exec(digits)?.[1], whole = apart ? digits.replaceAll(apart, "") : digits;
  return twoWays(text) || !PLAIN.test(whole) ? NaN : Number(whole.replace(",", ".")) * (digits === text ? 1 : -1);
}
/** What is wrong with a number, as a sentence, or nothing. An amount is never less than zero. */
export function wrongNumber(given: unknown, amount = false): string | undefined {
  const text = typeof given === "string" ? given.trim() : "", n = numberIn(given);
  if (twoWays(text)) return `"${text}" can mean two numbers. Write ${text.replace(".", "")} or ${text}0.`;
  if (Number.isNaN(n) || (amount && n < 0)) return `${String(JSON.stringify(text || given)).slice(0, 80)} is not ${amount ? "an amount. Write a number such as 100." : "a number."}`;
}
function number(given: unknown, amount: boolean): number { const wrong = wrongNumber(given, amount); if (wrong) throw new Error(wrong); return numberIn(given); }

function parseOnly(input: unknown): Only[] {
  if (!Array.isArray(input)) return [];
  if (input.length > MOST) throw new Error(`${MOST} conditions are the most.`);
  return input.map(entry => {
    const { field, op, value: given } = object(entry), property = typeof field === "string" ? textIn(propertyOf(field), 64) : "", value = textIn(given, 200);
    if (typeof field !== "string" || !(property || Object.hasOwn(ONLY, field)) || !opsFor(field as OnlyField).includes(op)) throw new Error("Choose what the condition looks at, or take it away.");
    const only = { field: (property ? `property:${property}` : field) as OnlyField, op: op as OnlyOp }, label = fieldLabel(only.field);
    if (!value) throw new Error(property ? `Write a value for "${label}", or take the condition away.` : `${field === "amount" ? "Write" : "Choose"} ${an(label.toLowerCase())}, or take the condition away.`);
    // It is kept as text that can be read again, so somebody who opens the alert can save it as it is.
    if (field === "amount" || op === "at_least") { const kept = String(number(typeof given === "number" ? given : value, field === "amount")); return { ...only, value: twoWays(kept) ? `${kept}0` : kept }; }
    if (field === "country") { if (!CODES.has(value.toUpperCase())) throw new Error("Choose a country from the list."); return { ...only, value: value.toUpperCase() }; }
    if (field === "device") { if (!DEVICES.includes(value)) throw new Error("Choose a device from the list."); }
    return { ...only, value: field === "page" && op !== "contains" ? bare(value.startsWith("/") ? value : `/${value}`) : value };
  });
}
const oneOf = <T extends object>(list: T, value: unknown, what: string): keyof T => { if (typeof value !== "string" || !Object.hasOwn(list, value)) throw new Error(what); return value as keyof T; };

/** What the form says, checked. Null for a kind that is not one of these. */
export function parseKind(kind: unknown, given: unknown): Happens | Noticed | null {
  const config = object(given);
  switch (kind) {
    case "event": { const { event, page } = parseCondition(config.event); return { kind, config: { event: page ? { page } : { event }, once: config.once === true, only: parseOnly(config.only) } }; }
    case "payment": {
      const given = config.from ?? "", from = given === "" || (typeof given === "string" && !given.trim()) ? null : number(given, true);
      return { kind, config: { which: oneOf(PAYMENTS, config.which, "Choose which payments it is about."), from: from || null, only: parseOnly(config.only) } };
    }
    case "trial": return { kind, config: { what: oneOf(TRIALS, config.what, "Choose what it is about."), only: parseOnly(config.only) } };
    case "traffic": { const jump = config.jump === true, stop = config.stop === true; if (!jump && !stop) throw new Error("Choose at least one of the two: when many more come, or when nobody comes."); return { kind, config: { jump, stop } }; }
    case "likely": case "shield": case "broken": return { kind, config: {} };
    default: return null;
  }
}

/** The names that this rule waits for, for `awaits`. Empty for what is worked out every few minutes. */
export function awaitsOf(rule: { kind: string; config: unknown }): string[] {
  if (rule.kind === "payment") return [PAYMENT];
  if (rule.kind === "trial") return [TRIAL_EVENTS[(rule.config as TrialConfig).what] ?? []].flat();
  if (rule.kind !== "event") return [];
  const { event, page } = (rule.config as EventConfig).event;
  return page ? [page.endsWith("*") ? page : bare(page)] : [event!];
}

/** What the customer calls their events and how they count money, for sentences. */
export interface Naming { titles?: Record<string, string>; currency?: string }
export const titled = (condition: Condition, { titles }: Naming = {}) => (condition.event && titles?.[condition.event]) || conditionLabel(condition);
export function onlyText({ field, op, value }: Only, { currency = "USD" }: Naming = {}): string {
  const shown = field === "country" ? country(value) : field === "amount" ? money(Number(value), currency) : propertyOf(field) || field === "plan" ? `"${value}"` : value;
  return `${propertyOf(field) ? `"${fieldLabel(field)}"` : fieldLabel(field).toLowerCase()} ${OPS[op]} ${shown}`;
}
const only = (list: Only[], naming: Naming) => (list.length ? `, only if ${new Intl.ListFormat("en", { type: "conjunction" }).format(list.map(one => onlyText(one, naming)))}` : "");

/** What it is about, as a sentence without its full stop. */
export function describeKind(rule: Happens | Noticed, noun: string, naming: Naming = {}): string {
  switch (rule.kind) {
    case "event": { const { event, once, only: list } = rule.config; return `${once ? `The first time for each ${noun}` : "Every time"}: ${titled(event, naming)}${only(list, naming)}`; }
    case "payment": { const { which, from, only: list } = rule.config; return `${PAYMENTS[which]}${from ? ` from ${money(from, naming.currency ?? "USD")}` : ""}${only(list, naming)}`; }
    case "trial": return `${TRIALS[rule.config.what]}${only(rule.config.only, naming)}`;
    case "traffic": return rule.config.jump && rule.config.stop ? "Many more visitors than usual, or none at all" : rule.config.jump ? "Many more visitors than usual" : "No visitors at a time when there are always some";
    default: return KINDS[rule.kind].hint.replace(/\.$/, "");
  }
}

/** What an alert is called when nobody gave it a name. It begins the message of those that look at accounts. */
export function nameFor(kind: Kind, given: unknown, naming: Naming = {}): string {
  const config = object(given), of = (value: unknown) => { const { page, event } = object(value) as Condition; return page || event ? `"${titled(page ? { page } : { event }, naming)}"` : ""; };
  switch (kind) {
    case "event": return of(config.event).replace(/^"|"$/g, "") || KINDS.event.label;
    case "payment": { const from = numberIn(config.from), which = PAYMENTS[config.which as keyof typeof PAYMENTS] ?? PAYMENTS.all; return from > 0 ? `${which} from ${money(from, naming.currency ?? "USD")}` : which; }
    case "trial": return TRIALS[config.what as keyof typeof TRIALS] ?? KINDS.trial.label;
    case "traffic": return config.jump && !config.stop ? "Traffic jumps" : config.stop && !config.jump ? "Traffic stops" : KINDS.traffic.label;
    case "stuck": return of(config.until) ? `Stuck before ${of(config.until)}` : KINDS.stuck.label;
    case "quiet": return of(config.event) ? `No ${of(config.event)} any more` : KINDS.quiet.label;
    default: return KINDS[kind].label;
  }
}
export const isKind = (value: unknown): value is Kind => typeof value === "string" && Object.hasOwn(KINDS, value);
/** The fields that words of one's own can use in each kind. Where visits may not be looked at one by one, nothing about the visit is among them. */
const ALWAYS: Field[] = ["event", "account", "time", "site", "link"], MONEY: Field[] = ["amount", "plan"], VISIT: Field[] = ["source", "channel", "medium", "campaign", "content", "term", "country", "region", "city", "device", "browser", "os", "first_visit"];
export function fieldsFor(kind: Kind, visits: boolean): Field[] {
  if (kind === "stuck" || kind === "quiet") return ALWAYS;
  if (kind !== "event" && kind !== "payment" && kind !== "trial") return kind === "likely" ? ALWAYS : ALWAYS.filter(name => name !== "account");
  return [...ALWAYS.slice(0, 2), ...MONEY, ...(visits ? VISIT : []), ...(visits && kind === "event" ? ["page" as const] : []), ...ALWAYS.slice(2)];
}
/** What somebody's own words begin with. It is said of whatever comes, so it holds nothing that was only true of the last one. `named`: these events usually have an account. */
export function wordsFor(kind: Kind, visits: boolean, named = true): { subject: string; body: string } {
  const lines = { plan: "Plan: {{plan}}", source: visits ? "Source: {{source}}" : "", country: visits ? "Country: {{country}}" : "", time: "Time: {{time}}" }, all = (...names: (keyof typeof lines)[]) => names.map(name => lines[name]).filter(Boolean).join("\n");
  if (kind === "payment") return { subject: "{{event}}: {{amount}}, {{account}}", body: all("plan", "source", "country") };
  if (kind === "trial") return { subject: "{{event}}: {{account}}", body: all("plan", "source", "country") };
  if (kind === "traffic" || kind === "broken" || kind === "shield") return { subject: "{{event}}", body: "" };
  return { subject: named ? "{{event}}: {{account}}" : "{{event}}", body: kind === "event" ? all("source", "country") || lines.time : "" };
}
/** How many stand at the highest step of "Likely to pay" now, or why nobody knows. */
export interface LikelyNow { now?: number; why?: string; /** It is switched off. */ off?: true }
export const likelyText = ({ now, why }: LikelyNow, noun: string, nouns: string): string => why ?? (now ? `${several(now, noun, nouns)} ${now === 1 ? "stands" : "stand"} at the highest step now. Messages go out about those that come after.` : `No ${noun} stands at the highest step now.`);
/** The last hour beside what is usual at this time, or that nobody can know that yet. */
export function trafficText({ hour, usual }: { hour: number; usual: number | null }): string {
  const now = `${several(hour, "visitor")} came in the last hour`, often = Math.round(usual ?? 0);
  return usual === null ? `${now}. After two days of visits it is known what is usual here.` : `${now}, and ${often ? count(often) : "none"} usually ${often === 1 ? "comes" : "come"} at this time.`;
}
