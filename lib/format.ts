/** Formatting with a fixed locale and an explicit time zone, so the server and the browser always write the same text. */
const whole = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const count = (value: number) => whole.format(Math.round(value));
/** Shared credit gives parts of an account, so one decimal is shown when there is one. */
export const part = (value: number) => (Math.abs(value - Math.round(value)) < .05 ? whole.format(Math.round(value)) : value.toFixed(1));
export const short = (value: number) => Math.abs(value) < 10_000 ? whole.format(Math.round(value * 10) / 10) : compact.format(value);
export const percent = (share: number, digits = 0) => `${(share * 100).toFixed(share > 0 && share < .1 && digits === 0 ? 1 : digits)}%`;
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
export const dateTime = (at: When, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at));
export const date = (at: When, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric" }).format(new Date(at));
export const clock = (at: When, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(at));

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

/** Labels for a chart point. `at` is already local time, written as YYYY-MM-DDTHH:MM. */
export function pointLabels(at: string, bucket: "hour" | "day" | "week" | "month"): { label: string; long: string } {
  const value = new Date(`${at}Z`), format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(value);
  if (bucket === "hour") return { label: format({ hour: "2-digit", minute: "2-digit" }), long: format({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) };
  if (bucket === "month") return { label: format({ month: "short" }), long: format({ month: "long", year: "numeric" }) };
  if (bucket === "week") return { label: format({ day: "numeric", month: "short" }), long: `Week of ${format({ day: "numeric", month: "short" })}` };
  return { label: format({ day: "numeric", month: "short" }), long: format({ weekday: "short", day: "numeric", month: "short" }) };
}

const regions = new Intl.DisplayNames("en", { type: "region" });
export const country = (code: string) => { try { return regions.of(code) ?? code; } catch { return code; } };
export const flag = (code: string) => /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65)) : "";
