import { toCsv } from "../lib/csv.ts";
import { broken, clean, cut, left, right, wide } from "./text.ts";

/** One drawing for all reports, by what the answer holds, so that a new report needs no new program. Only a funnel has bars. */
export interface Look {
  /** The columns of the screen. A pipe has none, and gets everything uncut. */ width?: number; colour: boolean; /** Which site it is about, when the answer does not say so. */ site?: string;
  /** Which list of the answer, instead of all of it. */ list?: string; /** What the command takes, for the word on how to see more. */ takes: readonly string[]; /** The limit that was asked for. */ limit?: number;
}
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value), isRows = (value: unknown): value is Row[] => Array.isArray(value) && value.length > 0 && value.every(isRow);
const isNumbers = (value: unknown): value is (number | null)[] => Array.isArray(value) && value.length > 0 && value.every(one => one === null || typeof one === "number");
/** `conversionRate` and `window_hours` as somebody would say them. */
export const said = (name: string): string => clean(name).replace(/([a-z\d])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
const title = (name: string) => { const text = said(name); return text.charAt(0).toUpperCase() + text.slice(1); };

/** What the names of numbers say about them. A test holds this against the reference of the API. */
export const isShare = (name: string): boolean => /^(?:share(?:Of|With)[A-Z]\w*|share|rate|\w+Rate)$/.test(name);
export const isPercent = (name: string): boolean => /^(?:percent[A-Z]\w*|\w+Percent|fromPrevious|fromStart)$/.test(name);
export const isSeconds = (name: string): boolean => /^(?:duration|open|seconds[A-Z]\w*|\w+Seconds)$/.test(name);
/** 3 days 13 h, 33 min, 12 s: the two largest parts, as nobody wants more of a usual time. */
export function lasting(seconds: number): string {
  const all = Math.round(Math.abs(seconds)), parts: [number, string][] = [[Math.floor(all / 86_400), "d"], [Math.floor(all / 3_600) % 24, "h"], [Math.floor(all / 60) % 60, "min"], [all % 60, "s"]], at = parts.findIndex(([count]) => count > 0);
  return at < 0 ? "0 s" : `${seconds < 0 ? "-" : ""}${parts.slice(at, at + 2).filter(([count]) => count > 0).map(([count, unit]) => `${count} ${unit}`).join(" ")}`;
}
const plain = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 2 });
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/;
function moment(text: string, zone?: string): string {
  if (!MOMENT.exec(text)![1]) return text.endsWith("T00:00") ? text.slice(0, 10) : text.slice(0, 16).replace("T", " ");
  try { return new Date(text).toLocaleString("sv", { timeZone: zone, dateStyle: "short", timeStyle: "short" }); } catch { return text; }
}
const NAMES = ["title", "label", "name", "value", "event", "path", "text", "email", "right"];
const nameOf = (row: Row) => NAMES.map(name => row[name]).find(one => typeof one === "string" && one);
/** Any value as one line of text. */
function text(name: string, value: unknown, zone?: string): string {
  if (value === null || value === undefined) return "–";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return name === "id" ? String(value) : isShare(name) ? `${plain(Math.round(value * 1000) / 10)}%` : isPercent(name) ? `${plain(value)}%` : isSeconds(name) ? lasting(value) : plain(value);
  if (typeof value === "string") return MOMENT.test(value) ? moment(value, zone) : clean(value);
  if (Array.isArray(value)) return value.map(one => (isRow(one) ? clean(nameOf(one) ?? text("", one, zone)) : text(name, one, zone))).join(name === "steps" ? " > " : typeof value[0] === "number" ? " " : ", ");
  return Object.entries(value as Row).filter(([, one]) => one !== null && one !== undefined && !(Array.isArray(one) && !one.length)).map(([key, one]) => `${said(key)} ${text(key, one, zone)}`).join(", ");
}

const BLOCKS = "▁▂▃▄▅▆▇█";
/** Something over time in one line. A gap is a day that nobody knows, and no zero. */
export function blocks(values: (number | null)[], most = values.length): string {
  const each = Math.ceil(values.length / Math.max(1, most)), sums: (number | null)[] = [];
  for (let i = 0; i < values.length; i += each) { const some = values.slice(i, i + each).filter(one => one !== null); sums.push(some.length ? some.reduce((sum, one) => sum + one, 0) / some.length : null); }
  const top = Math.max(0, ...sums.map(one => one ?? 0));
  return sums.map(one => (one === null ? " " : BLOCKS[top > 0 ? Math.min(7, Math.max(0, Math.round((one / top) * 7))) : 0])).join("");
}

/* Tables */

/** What people look at first. Where a screen has no room for all columns, those that stand here stay longest. */
const FIRST = ["count", "visitors", "customers", "revenue", "amount", "times", "signups", "payments", "spent", "clicks", "fetches", "accounts", "visits", "monthly", "share", "at", "day", "account", "leads", "conversionRate", "state", "kind"];
const isId = (name: string) => /^id$|_id$|Id$/.test(name);
interface Column { name: string; head: string; cells: string[]; number: boolean; width: number }
function columnsOf(rows: Row[], zone?: string): Column[] {
  const names = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(name => rows.some(row => row[name] !== null && row[name] !== undefined && !(Array.isArray(row[name]) && !(row[name] as unknown[]).length)));
  // The name of a row comes first, and an id, which only the next command needs, last.
  const lead = NAMES.find(name => names.includes(name)) ?? names.find(name => !isId(name)) ?? names[0];
  return [lead, ...names.filter(name => name !== lead && !isId(name)), ...names.filter(name => name !== lead && isId(name))].filter(name => name !== undefined).map(name => {
    const cells = rows.map(row => text(name, row[name], zone)), head = said(name);
    return { name, head, cells, number: name !== "id" && rows.every(row => row[name] === null || row[name] === undefined || typeof row[name] === "number"), width: Math.max(wide(head), ...cells.map(wide)) };
  });
}
function table(rows: Row[], look: Look, zone?: string): string[] {
  const all = columnsOf(rows, zone), { width } = look; if (!all.length) return [];
  const bold = (line: string) => (look.colour ? `\x1b[1m${line}\x1b[22m` : line);
  const put = (shown: Column[]) => {
    const line = (pick: (column: Column) => string) => shown.map((column, i) => (column.number ? right : i === shown.length - 1 ? (one: string) => one : left)(cut(pick(column), column.width), column.width)).join("  ").trimEnd();
    return [bold(line(({ head }) => head)), ...rows.map((_, i) => line(({ cells }) => cells[i]))];
  };
  if (width === undefined) return put(all);
  // On a narrow screen each row becomes a few lines.
  if (width < 60) return rows.flatMap((_, i) => [bold(cut(all[0].cells[i], width)), ...broken(all.slice(1).filter(({ cells }) => cells[i] !== "–").map(({ head, cells }) => `${head} ${cells[i]}`).join(", ").replace(/(\S) (?=\S+(?:,|$))/g, "$1\u00a0"), width - 2).split("\n").filter(Boolean).map(line => cut(`  ${line.replaceAll("\u00a0", " ")}`, width))]);
  const [lead, ...others] = all.map((column, i) => ({ ...column, width: Math.min(column.width, i ? 30 : Math.max(16, Math.floor(width * 0.4))) }));
  const rank = ({ name }: Column) => { const at = FIRST.indexOf(name); return at >= 0 ? at : FIRST.length + others.findIndex(one => one.name === name) + (isId(name) ? 100 : 0); };
  const stays = new Set<string>(); let room = width - lead.width;
  for (const column of [...others].sort((a, b) => rank(a) - rank(b))) if (column.width + 2 <= room) { stays.add(column.name); room -= column.width + 2; }
  // What is left over goes to the names.
  const gone = others.filter(({ name }) => !stays.has(name)), wider = { ...lead, width: Math.min(all[0].width, lead.width + room) };
  return [...put([wider, ...others.filter(({ name }) => stays.has(name))]), ...(gone.length ? broken(`Not shown: ${gone.map(({ head }) => head).join(", ")}. Make the window wider, or use --csv.`, width).split("\n") : [])];
}

/* Funnels */

const isFunnel = (value: unknown): value is Row[] => isRows(value) && value.every(step => typeof step.count === "number" && "fromStart" in step);
function funnel(steps: Row[], answer: Row, look: Look): string[] {
  const width = look.width ?? 100, some = (step: Row, name: string) => typeof step[name] === "number", labels = steps.map((step, i) => `${i + 1} ${clean(step.label)}`), counts = steps.map(({ count }) => plain(count as number)), most = Math.max(...counts.map(wide));
  const more = (step: Row, i: number) => [...(i && some(step, "fromPrevious") ? [`${text("fromPrevious", step.fromPrevious)} of the step before`] : []), ...(i && some(step, "dropped") ? [`${plain(step.dropped as number)} stopped`] : []), ...(step.waiting ? [`${plain(step.waiting as number)} still have time`] : []), ...(some(step, "medianSeconds") ? [`usually after ${lasting(step.medianSeconds as number)}`] : []), ...(some(step, "revenue") ? [`revenue ${plain(step.revenue as number)}`] : [])].join(", ");
  const name = Math.min(look.width === undefined ? Infinity : Math.max(12, Math.floor(width * 0.4)), Math.max(...labels.map(wide))), room = Math.min(40, Math.max(4, width - name - most - 12)), first = Math.max(1, steps[0].count as number);
  const lines = steps.flatMap((step, i) => {
    const bar = Math.round((Math.min(first, step.count as number) / first) * room), drawn = "█".repeat(step.count ? Math.max(1, bar) : 0), told = more(step, i);
    return [`${left(cut(labels[i], name), name)}  ${left(drawn, room)}  ${right(counts[i], most)}  ${right(text("fromStart", step.fromStart), 6)}`.trimEnd(), ...(told ? broken(told, width - 2).split("\n").map(line => (look.colour ? `\x1b[2m  ${line}\x1b[22m` : `  ${line}`)) : [])];
  });
  const { entered, completed, medianSeconds, revenuePerStart } = answer;
  if (typeof entered === "number" && typeof completed === "number") lines.push("", ...broken(entered ? `${plain(completed)} of ${plain(entered)} got to the end, ${plain(Math.round((completed / entered) * 1000) / 10)}%${typeof medianSeconds === "number" ? `, usually after ${lasting(medianSeconds)}` : ""}.${typeof revenuePerStart === "number" ? ` Each one who began is worth ${plain(revenuePerStart)}.` : ""}${answer.small ? " These are few people, so take the percentages with care." : ""}` : "Nobody began it in this period.", width).split("\n"));
  return lines;
}

/* The whole answer */

const day = (at: Date, zone?: string, year = true) => at.toLocaleDateString("en-GB", { timeZone: zone, day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) });
/** The days of a period. Its end is the first moment that is no longer in it, or a day of its own. */
function daysOf({ from, to }: Row, zone?: string): string | undefined {
  if (typeof from !== "string" || typeof to !== "string") return undefined;
  const whole = /^\d{4}-\d\d-\d\d$/, start = new Date(from), stop = new Date(whole.test(to) ? to : Date.parse(to) - 1), own = whole.test(from) ? "UTC" : zone; if (isNaN(+start) || isNaN(+stop)) return undefined;
  try { const same = day(start, own) === day(stop, own); return same ? day(stop, own) : `${day(start, own, start.getUTCFullYear() !== stop.getUTCFullYear())} to ${day(stop, own)}`; } catch { return undefined; }
}
/** The lists of an answer that can be asked for by name. */
export function listsOf(answer: unknown): Map<string, Row[]> {
  if (Array.isArray(answer)) return new Map([["rows", answer.filter(isRow)]]);
  const found = new Map<string, Row[]>();
  const go = (row: Row, above: string) => { for (const [name, value] of Object.entries(row)) { if (isRows(value)) found.set(above + name, value); else if (isRow(value)) go(value, `${above}${name}.`); } };
  if (isRow(answer)) go(answer, "");
  return found;
}
const MAIN = ["rows", "steps", "accounts", "visits", "payments", "events", "notes", "messages", "pages", "providers", "segments", "series"];
export const mainOf = (lists: Map<string, Row[]>): string | undefined => MAIN.find(name => lists.has(name)) ?? [...lists.keys()].sort((a, b) => lists.get(b)!.length - lists.get(a)!.length)[0];

const HEAD = new Set(["site", "currency", "timezone", "period", "open", "units", "per", "leftOut", "more", "next", "truncated", "small"]);
const isSentence = (value: unknown): value is string => typeof value === "string" && value.length > 24 && /[.!?]$/.test(value) && value.includes(" ");
export function draw(answer: unknown, look: Look): string {
  const whole = isRow(answer) ? answer : {}, period = isRow(whole.period) ? whole.period : undefined, zone = [period?.timezone, whole.timezone].find(one => typeof one === "string") as string | undefined, width = look.width;
  const bold = (line: string) => (look.colour ? `\x1b[1m${line}\x1b[22m` : line), dim = (line: string) => (look.colour ? `\x1b[2m${line}\x1b[22m` : line), wrap = (line: string) => (width === undefined ? line : broken(line, width));
  const parts: string[][] = [], notes: string[] = [];
  const top = [typeof whole.site === "string" ? whole.site : look.site, period && daysOf(period, zone), zone, whole.currency].filter(Boolean).map(clean).join(", ");
  const lists = listsOf(answer), main = mainOf(lists);
  let compared = false;

  function facts(rows: [name: string, value: unknown, before?: unknown][]): string[] {
    const lines = rows.map(([name, value, before]) => { const more = typeof value === "number" && typeof before === "number" && before > 0 ? Math.round(((value - before) / before) * 100) : undefined; if (more !== undefined) compared = true; return { label: said(name), value: isNumbers(value) && value.length > 5 ? blocks(value, width && width - 30) : text(name, value, zone), number: typeof value === "number", change: more === undefined ? "" : `${more > 0 ? "+" : ""}${plain(more)}%` }; });
    const label = Math.min(width ? Math.floor(width / 2) : Infinity, Math.max(...lines.map(line => wide(line.label)))), numbers = Math.max(0, ...lines.filter(line => line.number).map(line => wide(line.value))), change = Math.max(...lines.map(line => line.change.length));
    return lines.map(line => { const start = `${left(cut(line.label, label), label)}  `; return line.number ? `${start}${right(line.value, numbers)}${line.change ? `  ${dim(right(line.change, change))}` : ""}` : start + (width === undefined ? line.value : cut(line.value, Math.max(10, width - wide(start)))); });
  }
  /** What a part of the answer holds: single values together, then its lists and what lies deeper. */
  function part(name: string, row: Row, before?: Row): void {
    const single: [string, unknown, unknown?][] = [], later: (() => void)[] = [], outer = !name;
    for (const [key, value] of Object.entries(row)) {
      const base = key === "before" ? ["totals", "total", "count"].find(one => one in row) : key.endsWith("Before") ? key.slice(0, -6) || undefined : undefined;
      if ((outer && HEAD.has(key) && !(key === "leftOut" && Array.isArray(value))) || (base && base in row) || value === null || value === undefined || (Array.isArray(value) && !value.length)) { if (value === null && !outer && !base) single.push([key, null]); continue; }
      const old = before?.[key] ?? row[`${key}Before`] ?? (["totals", "total", "count"].includes(key) ? row.before : undefined), called = outer ? title(key) : `${name}, ${said(key)}`;
      if (isSentence(value)) notes.push(clean(value));
      else if (isFunnel(value)) later.push(() => parts.push(funnel(value, row, look)));
      else if (isRows(value)) later.push(() => {
        const at = ["at", "day"].find(one => typeof value[0][one] === "string"), figures = at && value.length > 4 && key === "series" ? Object.keys(value[0]).filter(one => value.some(point => typeof point[one] === "number")) : [];
        // A long line of days is a small chart. --list shows each of them.
        if (figures.length) { const shown = [figures[0], ...["customers", "revenue", "count"].filter(one => one !== figures[0] && figures.includes(one))], label = Math.max(...shown.map(one => wide(said(one)))); parts.push([bold(`${title(key)}${typeof row.per === "string" ? `, by ${clean(row.per)}` : ""}`), ...shown.map(one => { const points = value.map(point => (typeof point[one] === "number" ? point[one] as number : null)); return `${left(said(one), label)}  ${blocks(points, width && Math.max(10, width - label - 20))}  most ${text(one, Math.max(0, ...points.map(point => point ?? 0)))}`; }), dim(`--list ${key} shows each.`)]); return; }
        parts.push([...(lists.size === 1 ? [] : [bold(called)]), ...table(value, look, zone)]);
      });
      else if (isRow(value)) { if (outer || Object.values(value).some(one => isRows(one) || isRow(one))) later.push(() => part(called, value, isRow(old) ? old : undefined)); else single.push([key, value]); }
      else single.push([key, value, old]);
    }
    const known = single.filter(([, value]) => value !== null);
    if (isFunnel(row.steps)) parts.push([bold(clean(row.name ?? "Funnel"))]);
    else if (known.length) parts.push([...(outer ? [] : [bold(name)]), ...facts(single)]);
    for (const work of later) work();
  }

  if (look.list !== undefined) { const rows = lists.get(look.list); if (rows) parts.push(table(rows, look, zone)); }
  else if (Array.isArray(answer)) { if (isRows(answer)) parts.push(table(answer, look, zone)); else if (answer.length) parts.push(answer.map(one => text("", one, zone))); }
  else part("", whole);
  if (!parts.some(lines => lines.length)) parts.push([period ? "Nothing in this period." : "Nothing here."]);

  const rows = main !== undefined && look.list === undefined ? lists.get(main)! : [], end: string[] = [...notes];
  const longer = whole.more === true || whole.truncated === true || typeof whole.next === "string" || typeof whole.next === "number" || (look.limit !== undefined && rows.length === look.limit);
  if (longer && main) end.push(`${plain(rows.length)} rows.${look.takes.includes("limit") && rows.length < 1_000 ? ` --limit ${Math.min(1_000, Math.max(100, rows.length * 4))} shows more.` : " There are more."}${look.takes.includes("after") && whole.next !== undefined && whole.next !== null ? ` --after ${clean(whole.next)} goes on.` : ""}`);
  if (isRow(whole.leftOut) && Array.isArray(whole.leftOut.fields)) end.push(`Without ${whole.leftOut.fields.map(one => said(String(one))).join(", ")}. ${clean(whole.leftOut.why ?? "")}`);
  const against = compared && period && isRow(period.comparedWith) ? daysOf(period.comparedWith, zone) : undefined;
  if (typeof whole.open === "string") end.push(`In the app: ${clean(whole.open)}`);
  return [...(top ? [wrap(top) + (against ? `\n${dim(wrap(`Compared with ${against}`))}` : "")] : []), ...parts.filter(lines => lines.length).map(lines => lines.join("\n")), ...(end.length ? [end.map(wrap).join("\n")] : [])].join("\n\n");
}

/** Whether a list is there and has nothing in it, by its name or as the one that the answer is about. */
export const isBare = (answer: unknown, list?: string): boolean => (Array.isArray(answer) ? !answer.length : (list ? [list] : MAIN).some(name => { const at = name.split(".").reduce<unknown>((row, part) => (isRow(row) ? row[part] : undefined), answer); return Array.isArray(at) && !at.length; }));
/** One list with all of its columns, by the rules that the app has for its own files. */
export function csv(rows: Row[]): string {
  const names = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const value = (name: string, one: unknown) => (typeof one === "number" ? (isShare(name) ? one * 100 : one) : one === null || one === undefined ? null : typeof one === "boolean" ? String(one) : typeof one === "string" ? clean(one) : text(name, one));
  return toCsv(names.map(name => clean(name) + (isShare(name) || isPercent(name) ? " (%)" : "")), rows.map(row => names.map(name => value(name, row[name]))));
}
/** Single values as two columns, for an answer without a list. */
export const pairs = (answer: unknown): Row[] => { const found: Row[] = [], go = (row: Row, above: string) => { for (const [name, value] of Object.entries(row)) { if (isRow(value)) go(value, `${above}${name}.`); else found.push({ name: above + name, value: Array.isArray(value) ? text(name, value) : value }); } }; if (isRow(answer)) go(answer, ""); return found; };
