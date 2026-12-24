/** Formatting with a fixed locale and an explicit time zone, so the server and the browser always write the same text. */
import type { Bucket } from "./query/range.ts";

const whole = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const count = (value: number) => whole.format(Math.round(value));
/** "1 lead" and "2 leads". */
export const several = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
/** Shared credit gives parts of an account, so one decimal is shown when there is one. */
export const part = (value: number) => (Math.abs(value - Math.round(value)) < .05 ? whole.format(Math.round(value)) : value.toFixed(1));
export const short = (value: number) => Math.abs(value) < 10_000 ? whole.format(Math.round(value * 10) / 10) : compact.format(value);
/** A measured amount, with as many decimals as a small one needs. */
export const decimal = (value: number) => new Intl.NumberFormat("en-US", Math.abs(value) >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 }).format(value);
/** Small shares get a decimal. Next to nothing is not written as nothing, and nearly all not as all. */
export function percent(share: number, digits = 0): string {
  if (!share) return "0%";
  if (share > 0 && share < .0005) return "<0.1%";
  if (share < 1 && share >= .9995) return ">99.9%";
  return `${(share * 100).toFixed(((share > 0 && share < .1) || (share >= .995 && share < 1)) && digits === 0 ? 1 : digits)}%`;
}
/** What came back for what was spent, as "1.42x". */
export const times = (value: number) => `${(Math.abs(value) < .005 ? 0 : value).toLocaleString("en", value >= 100 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`;
/** How much something went up or down, for behind a plus or a minus. It is no share of anything, so nearly twice as much is "100%". */
export const moved = (part: number) => (part < .0005 ? `${Math.max(.01, part * 100).toFixed(2)}%` : part < 1 && part >= .9995 ? "100%" : percent(part));
/** Whole amounts are written without decimals, and nothing is never written as minus nothing. */
export const money = (value: number, currency: string, brief = false) => new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code", signDisplay: "negative", ...(brief ? { notation: "compact", maximumFractionDigits: 1 } : Number.isInteger(value) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).format(value).replace(/\u00a0/g, " ");

export function duration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  const days = Math.floor(s / 86_400), hours = Math.round((s % 86_400) / 3600);
  return hours && days < 10 ? `${days}d ${hours}h` : `${days}d`;
}

export const span = (hours: number) => hours < 48 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `${Math.round(hours / 24)} days`;

type When = Date | string | number;
// Making a formatter takes far longer than using one, and a list of events or the chart of a year writes hundreds of times at once.
const formats = new Map<string, Intl.DateTimeFormat>();
function timeIn(at: When, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  const key = timeZone + JSON.stringify(options), format = formats.get(key) ?? new Intl.DateTimeFormat("en-GB", { timeZone, ...options });
  formats.set(key, format);
  return format.format(new Date(at));
}
export const dateTime = (at: When, timeZone: string) => timeIn(at, timeZone, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const date = (at: When, timeZone: string) => timeIn(at, timeZone, { day: "numeric", month: "short", year: "numeric" });
export const clock = (at: When, timeZone: string, seconds = false) => timeIn(at, timeZone, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });

/** How long ago, counted from a moment the server chose, so a page reads the same before and after it hydrates. */
export function ago(at: When | null, now: number): string {
  if (!at) return "Never";
  const seconds = Math.max(0, (now - new Date(at).getTime()) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86_400);
  return days === 1 ? "Yesterday" : days < 60 ? `${days} days ago` : `${Math.floor(days / 30)} months ago`;
}

/** What a point of a chart is called, together with where it begins. `at` is already local time, written as YYYY-MM-DDTHH:MM. */
export const pointLabels = (at: string, bucket: Bucket) => ({ ...namesOf(at, bucket), at });
function namesOf(at: string, bucket: Bucket): { label: string; long: string } {
  const format = (options: Intl.DateTimeFormatOptions) => timeIn(`${at}Z`, "UTC", options);
  if (bucket === "minute" || bucket === "hour") return { label: format({ hour: "2-digit", minute: "2-digit" }), long: format({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) };
  if (bucket === "month") return { label: format({ month: "short" }), long: format({ month: "long", year: "numeric" }) };
  if (bucket === "week") return { label: format({ day: "numeric", month: "short" }), long: `Week of ${format({ day: "numeric", month: "short" })}` };
  return { label: format({ day: "numeric", month: "short" }), long: format({ weekday: "short", day: "numeric", month: "short" }) };
}

const regions = new Intl.DisplayNames("en", { type: "region" });
export const country = (code: string) => { try { return regions.of(code) ?? code; } catch { return code; } };
let called: Map<string, string> | undefined;
/** The two letters of a country as somebody writes it: "se", "Sweden", "UK". Undefined for what is none. */
export function countryCalled(text: string): string | undefined {
  const given = text.trim().toLowerCase(), code = given.toUpperCase(), letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  if (/^[A-Z]{2}$/.test(code)) return code === "UK" ? "GB" : code;
  // A code from before, such as that of East Germany, has the name of another country now.
  called ??= new Map([...letters.flatMap(a => letters.map(b => a + b)).filter(pair => country(pair) !== pair && Intl.getCanonicalLocales(`und-${pair}`)[0] === `und-${pair}`).map(pair => [country(pair).toLowerCase(), pair] as const),
    ["usa", "US"], ["united states of america", "US"], ["great britain", "GB"], ["turkey", "TR"], ["czech republic", "CZ"]]);
  return called.get(given);
}
/** A country in the middle of a sentence: "the United States". */
export const inWords = (code: string) => { const name = country(code); return /^(?:United |Netherlands|Philippines|Bahamas|Gambia|Maldives|Seychelles|Comoros|Dominican Republic|Central African|Isle of|British |U\.S\. )|Islands$/.test(name) ? `the ${name}` : name; };
export const flag = (code: string) => /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65)) : "";

export function bytes(size: number): string {
  for (const [unit, step] of [["GB", 1_073_741_824], ["MB", 1_048_576], ["kB", 1_024]] as const) if (size >= step) return `${(size / step).toFixed(size / step < 10 ? 1 : 0)} ${unit}`;
  return `${size} bytes`;
}

/** "an account", "a venue", "a user". */
export const an = (word: string) => `${/^(?:[aeio]|u(?!ni|se))/i.test(word) ? "an" : "a"} ${word}`;
