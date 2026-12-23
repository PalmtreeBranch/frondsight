import { TAGS } from "../links.ts";
import { rowsOf } from "./csv.ts";
import { COUNTS, isDay, LISTS, type Counts, type Kind, type Line } from "./rows.ts";
import { bytesOf, filesIn, isZip, MOST_BYTES, unpack } from "./zip.ts";

/** A file that somebody chose: `{ name: file.name, blob: file }` for each file of a form field. */
export interface Chosen { name: string; blob: Blob }
interface Part { name: string; /** Which of Plausible's lists it is, or null for a file of one's own. */ list: string | null; size: number; bytes(): AsyncIterable<Uint8Array> }
/** What there is to read. `form` says whose form it has, and `left` which files of the archive say nothing that is kept. */
export interface Opened { form: "plausible" | "csv"; parts: Part[]; size: number; left: string[] }
/** Some lines, how far it is in bytes, and what could not be read: how many rows, and the first few of them in words. */
export interface Step { lines: Line[]; done: number; all: number; bad: number; problems: string[] }

/** The lists of a Plausible export, and the column that says what a row is about. The properties of events are left out. */
const THEIRS: Record<string, { kind: Kind; value?: string }> = {
  visitors: { kind: "all" }, sources: { kind: "source", value: "referrer" }, pages: { kind: "page", value: "page" }, entry_pages: { kind: "entry", value: "entry_page" }, exit_pages: { kind: "exit", value: "exit_page" }, custom_events: { kind: "event", value: "name" },
  locations: { kind: "country", value: "country" }, devices: { kind: "device", value: "device" }, browsers: { kind: "browser", value: "browser" }, operating_systems: { kind: "os", value: "operating_system" },
};
const FILE = new RegExp(`(?:^|/)(imported_)?(${Object.keys(THEIRS).join("|")}|custom_props)(_\\d{8}_\\d{8})?(?: \\(\\d+\\))?\\.csv$`);
/** With the two days in it, Plausible's own importer takes a name without "imported_" too. */
const theirList = (name: string): string | undefined => { const [, mark, list, days] = FILE.exec(name) ?? []; return mark || days ? list : undefined; };
/** What a Mac puts into an archive by itself. */
const isNoise = (name: string) => /(^|\/)(__MACOSX\/|\._|\.DS_Store$)|\/$/.test(name);
/** What they call it, and what FrondSight calls the same event. Theirs are visits in another word. */
const EVENTS: Record<string, string | null> = { "Outbound Link: Click": "outbound_link_clicked", "Cloaked Link: Click": "outbound_link_clicked", "File Download": "file_downloaded", "Form: Submission": "form_submitted", engagement: null, pageview: null };

const AS_IT_CAME = "Take the file as it came, not one that was opened and saved again.", TWO = (list: string) => `There are two files of ${list.replaceAll("_", " ")}. Everything in them would count twice.`;
const DASHBOARD = "This is the export from the dashboard, and its lists have no days. In Plausible open the gear next to your website, then Imports & exports, Prepare download.";
const UNKNOWN = (name: string) => `${name} cannot be read. It needs a line of names at the top, with "date" and "visitors" among them. Download the template to see how it looks.`;

/** The names of the columns, from the beginning of a file. */
async function namesOf(bytes: AsyncIterable<Uint8Array>): Promise<string[]> { for await (const { rows } of rowsOf(bytes)) return tidyNames(rows[0]); return []; }
export const tidyNames = (names: string[]) => names.map(name => name.trim().toLowerCase().replace(/[\s-]+/g, "_"));

/** Looks what the chosen files are, without reading them. It throws a sentence for the page when there is nothing to be done with them. */
export async function openFiles(chosen: Chosen[], most = MOST_BYTES): Promise<Opened> {
  const parts: Part[] = [], left: string[] = [];
  let dashboard = false;
  const add = async (name: string, size: number, bytes: () => AsyncIterable<Uint8Array>) => {
    const list = theirList(name);
    if (list === "custom_props") return void left.push(name);
    if (list) { if (parts.some(part => part.list === list)) throw new Error(TWO(list)); return void parts.push({ name, list, size, bytes }); }
    if (!/\.(csv|tsv|txt)$/i.test(name)) return void left.push(name);
    const names = await namesOf(bytes());
    if (names.includes("bounce_rate") || names.includes("views_per_visit") || (FILE.test(name) && !names.includes("date"))) { dashboard = true; return void left.push(name); }
    if (!DATE.some(date => names.includes(date)) || !names.some(column => VISITORS.includes(column))) { left.push(name); return; }
    parts.push({ name, list: null, size, bytes });
  };
  for (const { name, blob } of chosen) {
    if (await isZip(blob)) for (const file of await filesIn(blob, most)) { if (!isNoise(file.name)) await add(file.name, file.size, () => unpack(blob, file)); }
    else await add(name, blob.size, () => bytesOf(blob));
  }
  if (!parts.length) throw new Error(dashboard ? DASHBOARD : chosen.length === 1 && !(await isZip(chosen[0].blob)) ? UNKNOWN(chosen[0].name) : "There is no file with history among these.");
  const own = parts.filter(part => !part.list);
  if (own.length && parts.length > 1) throw new Error("These files do not belong together. Bring one export at a time, or put everything into one file.");
  if (!own.length && !parts.some(part => part.list === "visitors")) throw new Error("The file of visitors is missing, and without it there are no totals.");
  // The same export can be packed in another order, and it is cut into the same pieces all the same.
  const order = Object.keys(THEIRS), size = parts.sort((a, b) => order.indexOf(a.list ?? "") - order.indexOf(b.list ?? "")).reduce((sum, part) => sum + part.size, 0);
  if (size > most) throw new Error("This file is too large.");
  return { form: own.length ? "csv" : "plausible", parts, size, left };
}

const DATE = ["date", "day"], VISITORS = ["visitors", "visits", "sessions", "pageviews", "page_views"];
/** A column can have more than one name. The first that a file has is the one. */
const COUNTED: Record<keyof Counts, string[]> = { visitors: ["visitors"], visits: ["visits", "sessions", "entrances", "exits"], pageviews: ["pageviews", "page_views"], bounces: ["bounces"], seconds: ["visit_duration", "seconds"], events: ["events"] };
const KNOWN_LISTS: Record<string, Kind> = { ...LISTS, totals: "all", all: "all", referrer: "source", sources: "source", pages: "page", landing_page: "entry", entry: "entry", exit: "exit", countries: "country", devices: "device", browsers: "browser", os: "os", system: "os", operating_systems: "os", hostname: "host", hosts: "host", goal: "event", events: "event" };

/** In 3/4/2026 either number can be the month. The first date with a number above 12 settles it for the whole file. */
type Slashes = "dmy" | "mdy" | null;
const SLASHES = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/, timeless = (text: string) => text.trim().replace(/[T ]\d\d?:\d\d.*$/, "");
/** What one date says about it. Null is a date without slashes, and with that every date is one. */
const slashOf = (text: string): Slashes | "unsure" => { const [, a, b] = SLASHES.exec(timeless(text)) ?? []; return !a ? null : +a > 12 ? "dmy" : +b > 12 ? "mdy" : "unsure"; };
const TWO_WAYS = "The dates in this file can be read in two ways, because 3/4/2026 is a day in March or in April. Write them as 2026-04-03.";
/** The same for dates that are all there already. */
export function slashesOf(dates: string[]): Slashes {
  const said = dates.filter(text => text.trim()).map(slashOf), found = said.find(way => way !== "unsure");
  if (found === undefined && said.length) throw new Error(TWO_WAYS);
  return found as Slashes ?? null;
}
async function slashesIn(part: Part): Promise<Slashes> {
  let column = -1, unsure = false;
  for await (const { rows } of rowsOf(part.bytes())) for (const row of rows) {
    if (column < 0) { column = tidyNames(row).findIndex(name => DATE.includes(name)); continue; }
    const said = slashOf(row[column] ?? "");
    if (said !== "unsure") return said;
    unsure = true;
  }
  if (!unsure) return null;
  throw new Error(TWO_WAYS);
}
export function dayIn(given: string, slashes: Slashes): string | null {
  const text = timeless(given), [, a, b, year] = (slashes && SLASHES.exec(text)) || /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text) || [], two = (n: string) => n.padStart(2, "0");
  const day = year ? `${year}-${slashes === "mdy" ? `${two(a)}-${two(b)}` : `${two(b)}-${two(a)}`}` : text.replace(/^(\d{4})[/.]?(\d\d)[/.]?(\d\d)$/, "$1-$2-$3");
  return isDay(day) ? day : null;
}
/** Empty is nothing. Anything else has to be a number that can be a count. */
const numberIn = (text: string | undefined): number => { if (!text) return 0; const n = Number(text); return n >= 0 && n <= 1e12 ? Math.round(n) : NaN; };

const said = (text: string | undefined) => (text && !/^(direct( ?\/ ?none)?|\(.*\))$/i.test(text.trim()) ? text.trim() : null);

/**
 * All lines of the chosen files, some thousand at a time. A row that cannot be read is counted and left out, and never makes
 * the rest wait: an export of three years is not worth less for one of them.
 */
export async function* linesOf({ parts, size }: Opened): AsyncGenerator<Step> {
  let before = 0, bad = 0, problems: string[] = [];
  for (const part of parts) {
    const slashes = await slashesIn(part), theirs = part.list ? THEIRS[part.list] : null;
    // Rows of one day stand together, so a day is looked at only when it is another one.
    let columns: Record<string, number> | undefined, number = 0, given: string | undefined, day: string | null = null;
    const wrong = (text: string) => { bad++; if (problems.length < 5) problems.push(`${part.name}, row ${number.toLocaleString("en")}: ${text}`); };
    for await (const { rows, read } of rowsOf(part.bytes())) {
      const lines: Line[] = [];
      for (const row of rows) {
        number++;
        if (!columns) {
          const names = tidyNames(row), at = (list: string[]) => list.map(name => names.indexOf(name)).find(index => index >= 0) ?? -1;
          columns = { day: at(DATE), list: at(["list", "kind"]), value: at([theirs?.value ?? "value"]), source: at(["source"]), ...Object.fromEntries(TAGS.map(tag => [tag, at([tag])])), ...Object.fromEntries(Object.entries(COUNTED).map(([name, list]) => [name, at(list)])) };
          const missing = columns.day < 0 ? "date" : part.list && columns.visitors < 0 ? "visitors" : theirs?.value && columns.value < 0 && (part.list !== "sources" || columns.source < 0) ? theirs.value : null;
          if (missing) throw new Error(`${part.name} has no column "${missing}". ${AS_IT_CAME}`);
          continue;
        }
        const has = (name: string): string | undefined => row[columns![name]];
        if (has("day") !== given) day = dayIn((given = has("day")) ?? "", slashes);
        if (!day) { wrong(`there is no day "${(has("day") ?? "").slice(0, 40)}".`); continue; }
        const counts = {} as Counts;
        for (const name of COUNTS) counts[name] = numberIn(has(name));
        const strange = COUNTS.find(name => Number.isNaN(counts[name]));
        if (strange) { wrong(`${strange} cannot be "${(has(strange) ?? "").slice(0, 40)}".`); continue; }
        if (!theirs) {
          const list = has("list"), kind = columns.list < 0 ? "all" : KNOWN_LISTS[(list ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_")];
          if (!kind) { wrong(`there is no list "${(list ?? "").slice(0, 40)}".`); continue; }
          lines.push({ day, kind, value: has("value"), ...(kind === "source" ? Object.fromEntries(TAGS.map(tag => [tag, has(tag)])) : {}), ...counts });
        } else if (theirs.kind === "event") {
          const name = has("value") ?? "", ours = Object.hasOwn(EVENTS, name) ? EVENTS[name] : name;
          if (ours) lines.push({ day, kind: "event", value: ours, ...counts });
        } else if (theirs.kind === "source") {
          // A link with ?ref= or ?source= says who sent the visit, and older exports hold that only in "source".
          const from = said(has("value"));
          lines.push({ day, kind: "source", value: from, ...Object.fromEntries(TAGS.map(tag => [tag, has(tag)])), utm_source: said(has("utm_source")) ?? (from ? null : said(has("source"))), ...counts });
        } else lines.push({ day, kind: theirs.kind, value: has("value"), ...counts });
      }
      yield { lines, done: before + Math.min(read, part.size), all: size, bad, problems };
    }
    before += part.size;
  }
}
