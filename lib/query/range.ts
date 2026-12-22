export type RangeKey = "today" | "yesterday" | "7d" | "30d" | "90d" | "12m" | "custom";
export type Bucket = "hour" | "day" | "week" | "month";
export interface Range { key: RangeKey; from: Date; to: Date; previousFrom: Date; previousTo: Date; bucket: Bucket; label: string; days: number }

export const RANGE_OPTIONS: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" }, { key: "90d", label: "Last 90 days" }, { key: "12m", label: "Last 12 months" },
];

const parts = (at: Date, timeZone: string) => {
  const map: Record<string, number> = {};
  for (const part of new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at))
    if (part.type !== "literal") map[part.type] = Number(part.value);
  return map;
};

const offsetAt = (at: Date, timeZone: string) => {
  const p = parts(at, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
};

/** Midnight of a local calendar date, correct across daylight saving changes. */
export function localMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = new Date(guess - offsetAt(new Date(guess), timeZone));
  return new Date(guess - offsetAt(first, timeZone));
}

export const localDate = (at: Date, timeZone: string) => { const p = parts(at, timeZone); return { year: p.year, month: p.month, day: p.day, hour: p.hour, weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() }; };
export const isoDate = (at: Date, timeZone: string) => { const { year, month, day } = localDate(at, timeZone); return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`; };

const DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function resolveRange(input: { range?: string | null; from?: string | null; to?: string | null }, timeZone: string, now = new Date()): Range {
  const today = localDate(now, timeZone);
  const day = (back: number) => localMidnight(today.year, today.month, today.day - back, timeZone);
  let key = (RANGE_OPTIONS.some(option => option.key === input.range) ? input.range : "30d") as RangeKey;
  let from: Date, to = now, label = RANGE_OPTIONS.find(option => option.key === key)!.label;
  const a = DATE.exec(input.from || ""), b = DATE.exec(input.to || "");
  if (a && b) {
    from = localMidnight(+a[1], +a[2], +a[3], timeZone);
    to = localMidnight(+b[1], +b[2], +b[3] + 1, timeZone);
    if (from < to && Number.isFinite(from.getTime()) && Number.isFinite(to.getTime())) {
      key = "custom";
      if (to > now && from < now) to = now;
      label = input.from === input.to ? input.from! : `${input.from} to ${input.to}`;
      return finish(key, from, to, label);
    }
    to = now;
  }
  if (key === "today") from = day(0);
  else if (key === "yesterday") { from = day(1); to = day(0); }
  else if (key === "12m") from = localMidnight(today.year, today.month - 11, 1, timeZone);
  else from = day({ "7d": 6, "30d": 29, "90d": 89 }[key as "7d" | "30d" | "90d"]);
  return finish(key, from, to, label);
}

function finish(key: RangeKey, from: Date, to: Date, label: string): Range {
  const length = Math.max(1, to.getTime() - from.getTime()), days = Math.max(1, Math.round(length / DAY));
  // Whole days back, so a Tuesday morning is compared with an earlier morning and not with a full day.
  const shift = Math.max(1, Math.ceil(length / DAY - 1e-9)) * DAY;
  return {
    key, from, to, label, days, previousFrom: new Date(from.getTime() - shift), previousTo: new Date(to.getTime() - shift),
    bucket: length <= 2 * DAY + 3_600_000 ? "hour" : length <= 100 * DAY ? "day" : length <= 200 * DAY ? "week" : "month",
  };
}

/** The period before, as a range of its own. */
export const before = (range: Range): Range => ({ ...range, from: range.previousFrom, to: range.previousTo });

/** Whether the period goes on right now, so the last bar or point of its chart is not over yet. */
export const isRunning = (range: Pick<Range, "to">) => Date.now() - range.to.getTime() < 60_000;

/** Where every bar or point of a chart begins: the moment, and the same in local time as YYYY-MM-DDTHH:MM. */
export function slotsOf({ from, to, bucket }: Pick<Range, "from" | "to" | "bucket">, timeZone: string): { at: string; start: number }[] {
  const first = parts(from, timeZone), monday = (localDate(from, timeZone).weekday + 6) % 7, hour = Math.floor(from.getTime() / 1000) * 1000 - (first.minute * 60 + first.second) * 1000;
  const start = (i: number) => bucket === "hour" ? hour + i * 3_600_000 : localMidnight(first.year, bucket === "month" ? first.month + i : first.month, bucket === "month" ? 1 : bucket === "week" ? first.day - monday + i * 7 : first.day + i, timeZone).getTime();
  const slots: { at: string; start: number }[] = [], two = (n: number) => String(n).padStart(2, "0");
  for (let i = 0; i < 1_000 && start(i) < to.getTime(); i++) { const p = parts(new Date(start(i)), timeZone); slots.push({ at: `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`, start: start(i) }); }
  return slots;
}

/** The slot a moment falls in, or -1 when it lies before the first one. */
export function slotAt(slots: { start: number }[], at: number): number {
  let low = 0, high = slots.length;
  while (low < high) { const middle = (low + high) >> 1; if (slots[middle].start <= at) low = middle + 1; else high = middle; }
  return low - 1;
}
