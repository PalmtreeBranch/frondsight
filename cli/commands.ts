import { readFileSync } from "node:fs";
import { meant } from "../lib/reports/wrong.ts";
import { Stop } from "./stop.ts";
import { clean } from "./text.ts";

/** One setting, as the server describes it. */
export interface Setting { type?: string | string[]; enum?: string[]; description?: string; minimum?: number; maximum?: number; items?: { type?: string; enum?: string[] }; writeOnly?: boolean }
/** Something that the server can be asked, or told to change. */
export interface Command { name: string; kind: "report" | "change"; title: string; description: string; settings: Record<string, Setting>; required: string[]; /** Whether this connection may. */ open: boolean; /** Something is gone afterwards. */ destroys: boolean; /** About the workspace, so no site is named. */ place: boolean; /** The connection opens one site and takes no name for it. */ alone?: true }
export interface Site { id: string; name: string; domains?: string[]; timezone?: string }
/** What is kept of a server for a day. */
export interface Known { at: number; commands: Command[]; sites: Site[] }

const hyphens = (name: string) => name.replaceAll("_", "-"), bare = (name: string) => name.replace(/^(?:get|list)_/, "");
/** The words that this program knows by itself. No report takes one of them. */
export const OWN = { login: "Sign in to your FrondSight", logout: "End the connection and forget it", whoami: "What this connection may do, and which sites it opens", use: "Choose the site that commands are about", help: "What a command answers and takes", completion: "Let bash, zsh or fish finish your words" };
/** The word for a report is its name without `get_` or `list_`. Where two would be called the same, or like something of this program, both keep the whole name. */
export function wordOf({ name }: Pick<Command, "name">, all: readonly Pick<Command, "name">[]): string {
  const short = bare(name);
  return hyphens(short in OWN && short !== name || all.some(one => one.name !== name && bare(one.name) === short) ? name : short);
}
/** Short words for what is asked most: how a breakdown is cut, and two others. */
export const SHORT: Record<string, { name: string; by?: string }> = {
  ...Object.fromEntries(Object.entries({ pages: "page", entries: "entry", exits: "exit", countries: "country", regions: "region", cities: "city", browsers: "browser", devices: "device", systems: "os", hosts: "host", campaigns: "utm_campaign", referrers: "referrer", services: "service" }).map(([word, by]) => [word, { name: "get_breakdown", by }])),
  funnel: { name: "run_funnel" }, note: { name: "add_note" },
};
export interface Meant { command: Command; given: Record<string, unknown> }
/** What somebody typed first, as a command of the server. The whole name always works. */
export function find(word: string, all: Command[]): Meant | undefined {
  const asked = word.toLowerCase().replaceAll("-", "_"), short = Object.hasOwn(SHORT, asked) ? SHORT[asked] : undefined;
  const command = all.find(one => one.name === asked) ?? all.find(one => wordOf(one, all) === hyphens(asked)) ?? (short && all.find(one => one.name === short.name));
  return command && { command, given: short && command.name === short.name && short.by ? { by: short.by } : {} };
}
/** The short word where there is one. */
export const shortOf = (command: Command, all: Command[]): string => Object.entries(SHORT).find(([, { name, by }]) => name === command.name && !by)?.[0] ?? wordOf(command, all);
/** What helps whoever looks for a name. */
export const whereFrom = ({ by, from }: { by: string; from: string }): string => `The ${by === "email" ? "address" : "name"} from ${from}, or the id.`;
/** People know a funnel, a key or a shared page by its name and somebody by their address, and the server knows them by an id: where the names stand. */
export const LISTS: Record<string, { from: string; part?: string; by: "name" | "email"; what: string }> = { funnel: { from: "list_funnels", by: "name", what: "funnel" }, key: { from: "list_keys", by: "name", what: "key" }, share: { from: "list_shares", by: "name", what: "shared page" }, person: { from: "list_people", part: "people", by: "email", what: "person" }, invitation: { from: "list_people", part: "invitations", by: "email", what: "invitation" } };
/** Which of them a setting holds. */
export const listOf = (command: Command, setting: string) => LISTS[setting === "funnel_id" ? "funnel" : setting === "id" || setting === "ids" ? /_(funnel|key|share|person|invitation)s?$/.exec(command.name)?.[1] ?? "" : ""];
/** What a setting is called where it stands without its name in front. */
export const nounOf = (command: Command, setting: string): string => listOf(command, setting)?.what.split(" ").at(-1) ?? clean(setting).replace(/_id$/, "");
/** A sentence of the server with its names as commands: "list_events gives the names there are" is no help to somebody who types `events`. */
export const inWords = (text: string, all: Command[]): string => text.replace(/\b([a-z]+(?:_[a-z]+)+)(?: with by=([\w:]+))?/g, (whole, name: string, by?: string) => { const one = all.find(command => command.name === name); return one ? `frondsight ${shortOf(one, all)}${by ? `${firstOf(one) === "by" ? "" : " --by"} ${by}` : ""}` : whole; });
export const words = (all: Command[]): string[] => [...new Set([...all.map(one => wordOf(one, all)), ...Object.entries(SHORT).filter(([, { name }]) => all.some(one => one.name === name)).map(([word]) => word)])];

/** What the first word behind a command fills, where that is not the first setting that it needs. */
const FIRST: Record<string, string> = { run_funnel: "funnel_id", explain_funnel: "funnel_id", get_stuck_accounts: "funnel_id", add_note: "text", save_segment: "name", save_alert: "name", switch_alert: "name", delete_alert: "name", get_sources: "by", get_revenue: "by", get_leads: "by", list_accounts: "search", list_notes: "search" };
export const firstOf = ({ name, required, settings }: Command): string | undefined => { const own = FIRST[name] ?? required[0]; return own && own in settings ? own : undefined; };

/** What a visit can be narrowed by. A test holds it against the list of the server. */
export const FILTERS = ["channel", "service", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "entry", "exit", "host", "country", "region", "city", "device", "browser", "os", "page", "event", "reached", "visits"];
const TESTS: Record<string, string> = { "=": "", "!=": ".not", "~": ".has", "!~": ".hasnt", ">=": ".least", "<=": ".most" };
/** Reads `country=SE,NO` into the names that the server has for it. A comma that belongs to a value is written `\,`. */
export function filterIn(text: string): [name: string, values: string[]] {
  const [, name, sign, value] = /^([\w-]+(?::(?:(?!!=|!~|>=|<=)[^=~])+)?)(!=|!~|>=|<=|=|~)(.*)$/s.exec(text) ?? [];
  if (!name || !value.trim()) throw new Stop(2, `${JSON.stringify(clean(text))} is no filter. Write one of these: country=SE,NO, 'channel!=Direct', page~/blog, 'page!~/blog'.`);
  const [key, ...property] = name.split(":"), plain = key.toLowerCase().replaceAll("-", "_"), known = [...FILTERS, "account"], near = known.includes(plain) ? undefined : meant(plain, known);
  if (near) throw new Stop(2, `There is no filter ${JSON.stringify(clean(key))}. Did you mean ${near}?`);
  const own = property.length ? `:${property.join(":")}` : "", test = TESTS[sign] || (own.includes(".") ? ".is" : "");
  const values = value.split(/(?<!\\),/).map(one => one.replaceAll("\\,", ",").trim()).filter(Boolean);
  // Commas alone, as from a variable that is empty in a script, would ask for everybody.
  if (!values.length) throw new Stop(2, `The filter ${JSON.stringify(clean(text))} names nothing.`);
  return [`${plain}${own}${test}`, values];
}

/** What this program takes behind every command, and what each needs behind it. */
export const ALWAYS: Record<string, { takes?: string; says: string; only?: Command["kind"] }> = {
  site: { takes: "SITE", says: "Which site, by its domain, name or id" }, json: { says: "The answer word for word" }, csv: { says: "The list as CSV, with all of its columns" }, list: { takes: "NAME", says: "Another list of the same answer" },
  out: { takes: "FILE", says: "Into a file instead of the screen" }, dry: { says: "Say what would happen and change nothing", only: "change" }, yes: { says: "Do not ask, for scripts" }, file: { takes: "FILE", says: "The settings from a file with one JSON object, - for standard input", only: "change" }, help: { says: "What this command answers and takes" },
};
export interface Typed { given: Record<string, unknown>; always: { site?: string; json?: true; csv?: true; list?: string; out?: string; dry?: true; yes?: true; file?: string; help?: true } }
const EMPTY = " [] is an empty list.", same = (name: string) => name.toLowerCase().replace(/[-_]/g, ""), kinds = ({ type }: Setting) => [type ?? "string"].flat();
const near = (name: string, known: string[]) => { const one = meant(name, known); return one ? ` Did you mean --${hyphens(one)}?` : ""; };

let taken = false;
/** A file, or what comes in by a pipe. */
export function contents(from: string): string {
  if (from === "-") { if (taken) throw new Stop(2, "Standard input can be read once, and two settings want it."); taken = true; if (process.stdin.isTTY) process.stderr.write("Type it here, and end with Ctrl+D.\n"); }
  try { return readFileSync(from === "-" ? 0 : from, "utf8").replace(/^\ufeff/, "").trim(); } catch (error) { throw new Stop(2, `${from === "-" ? "Standard input" : clean(from)} cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown"}).`); }
}
/** One value as the server wants it. What can be seen to be wrong is said before anything is asked. */
function valueOf(name: string, setting: Setting, text: string): unknown {
  const type = kinds(setting), option = `--${hyphens(name)}`, no = (what: string) => { throw new Stop(2, `${option} ${what}`); };
  if (text === "null" && type.includes("null")) return null;
  if (setting.writeOnly && !/^(?:-|@.+)$/.test(text)) no(`is a secret, and a secret in a command stays in the history of your shell. Give it through standard input with ${option} -, or from a file with ${option} @FILE.`);
  const long = setting.writeOnly || type.includes("array") || type.includes("object"), whole = long && text === "-" ? contents("-") : long && text.startsWith("@") ? contents(text.slice(1)) : text;
  if (!whole) no(`got nothing.${type.includes("array") ? EMPTY : ""}`);
  if (type.includes("integer")) {
    const { minimum = -Infinity, maximum = Infinity } = setting, number = Number(whole); if (!/^-?\d{1,15}$/.test(whole)) no("must be a whole number.");
    if (number < minimum || number > maximum) no(maximum < Infinity ? `goes from ${Math.max(minimum, 0)} to ${maximum}.` : `begins at ${minimum}.`); return number;
  }
  if (type.includes("boolean")) { if (!/^(?:true|false|yes|no|on|off)$/.test(whole)) no("is true or false."); return ["true", "yes", "on"].includes(whole); }
  if (type.includes("array") && setting.items?.type === "string" && !whole.startsWith("[")) {
    const all = whole.split(/(?<!\\),/).map(one => one.replaceAll("\\,", ",").trim()).filter(Boolean), { enum: known } = setting.items, strange = known && all.find(one => !known.includes(one));
    // An empty list can mean that nobody gets a message any more, so commas alone, as from empty variables in a script, are not taken for one.
    if (!all.length) no(`names nothing.${EMPTY}`);
    if (strange !== undefined) no(`knows no ${JSON.stringify(clean(strange))}. It takes ${known!.join(", ")}, with commas between them.`); return all;
  }
  if (type.includes("array") || type.includes("object")) try { return JSON.parse(whole); } catch { no(`must be ${type.includes("array") ? "a list" : "an object"} as JSON, for example from a file: ${option} @FILE.`); }
  if (setting.enum && !setting.enum.includes(whole)) no(`is one of ${setting.enum.filter(Boolean).join(", ")}.${name === "range" ? " For other days, use --from and --to." : ""}`);
  return whole;
}

/** Reads what stands behind a command. Nothing is asked yet, so everything that is wrong here ends with 2. */
export function typed(command: Command, more: readonly string[], start: Record<string, unknown> = {}): Typed {
  const { settings, required } = command, word = hyphens(command.name), filters: Record<string, string[]> = {}, given: Record<string, unknown> = {}, always: Record<string, unknown> = {}, loose: string[] = [], once = new Set<string>();
  const narrow = (text: string) => { if (!settings.filters) throw new Stop(2, `${word} takes no filters.`); const [name, values] = filterIn(text); (filters[name] ??= []).push(...values); };
  const options = [...Object.keys(settings).filter(name => name !== "filters"), ...Object.entries(ALWAYS).filter(([name, { only }]) => !(name in settings) && (!only || only === command.kind)).map(([name]) => name), ...(settings.filters ? ["filter", ...FILTERS, "filters"] : [])];
  for (let i = 0; i < more.length; i++) {
    if (more[i] === "--") { loose.push(...more.slice(i + 1)); break; }
    if (more[i] === "-h") { always.help = true; continue; }
    if (!more[i].startsWith("--")) { loose.push(more[i]); continue; }
    const at = more[i].indexOf("="), asked = more[i].slice(2, at < 0 ? undefined : at), off = asked.startsWith("no-") ? options.find(name => same(name) === same(asked.slice(3)) && settings[name] && kinds(settings[name]).includes("boolean")) : undefined;
    const name = off ?? options.find(one => same(one) === same(asked)); if (!name) throw new Stop(2, `There is no --${clean(asked)} here.${near(asked, options) || ` See frondsight help ${shortOf(command, [])}.`}`);
    const narrows = !(name in settings) && (name === "filter" || FILTERS.includes(name) && settings.filters), own = name in settings || narrows ? undefined : ALWAYS[name];
    if (!narrows && once.has(name)) throw new Stop(2, `--${hyphens(name)} is there twice.`); once.add(name);
    const flag = own ? !own.takes : !narrows && kinds(settings[name]).includes("boolean");
    if (off) { given[name] = false; continue; }
    if (flag) {
      if (own && at >= 0) throw new Stop(2, `--${name} takes nothing behind it.`);
      const said = at >= 0 ? more[i].slice(at + 1) : !own && /^(?:true|false)$/.test(more[i + 1] ?? "") ? more[++i] : "true"; if (own) always[name] = true; else given[name] = valueOf(name, settings[name], said); continue;
    }
    const value = at >= 0 ? more[i].slice(at + 1) : more[i + 1]?.startsWith("--") ? undefined : more[++i];
    if (value === undefined || !value.trim()) throw new Stop(2, `--${hyphens(asked)} needs something behind it.${!own && !narrows && kinds(settings[name]).includes("array") ? EMPTY : ""}`);
    if (narrows) narrow(name === "filter" ? value : `${name}=${value}`); else if (own) always[name] = value; else given[name] = valueOf(name, settings[name], value);
  }
  if (always.help) return { given, always };
  const first = firstOf(command), open = [...new Set([...(first ? [first] : []), ...required])].filter(name => !(name in given) && !(name in start));
  for (const text of loose) { const name = open.shift(); if (!name) throw new Stop(2, `Nothing here takes ${JSON.stringify(clean(text))}.${meant(text, options) ? near(text, options) : " Put words that belong together in quotes."}`); given[name] = valueOf(name, settings[name], text); }
  if (always.file) { let body: unknown; try { body = JSON.parse(contents(String(always.file))); } catch (error) { if (error instanceof Stop) throw error; } if (!body || typeof body !== "object" || Array.isArray(body)) throw new Stop(2, "The file must hold one JSON object."); for (const [name, value] of Object.entries(body)) given[name] ??= value; }
  // A list of filters as JSON, from a file or another program, and those that were written out beside it.
  if (Object.keys(filters).length) given.filters = { ...given.filters as object, ...filters };
  const all = { ...start, ...given };
  // The name written out, for what cannot be undone. It is asked for later, when everybody has seen what would go.
  const missing = "funnel_id" in settings && !("funnel_id" in all) && !("steps" in all) ? "funnel_id" : required.find(name => !(name in all) && name !== "confirm");
  if (missing) { const { enum: choices, description } = settings[missing] ?? {}; const list = listOf(command, missing), noun = nounOf(command, missing); throw new Stop(2, `${first === missing ? noun : hyphens(missing)} is missing: frondsight ${shortOf(command, [])} ${first === missing ? `<${noun}>` : `--${hyphens(missing)} …`}${choices ? `\nIt is one of ${choices.join(", ")}.` : list ? `\n${whereFrom(list)}` : description ? `\n${clean(description)}` : ""}`); }
  return { given: all, always };
}
