export type RangeKey = "24h" | "today" | "yesterday" | "7d" | "30d" | "90d" | "12m" | "week" | "month" | "year" | "all" | "custom";
/** How much time one point of a chart stands for. */
export type Bucket = "hour" | "day" | "week" | "month";
export const BUCKETS = { hour: "By hour", day: "By day", week: "By week", month: "By month" } satisfies Record<Bucket, string>;
/** What a period is held against. */
export const VERSUS = { before: "Period before", year: "Year before", none: "Nothing" };
export type Versus = keyof typeof VERSUS;
export interface Range {
  key: RangeKey; from: Date; to: Date; label: string; days: number;
  /** How many whole months this is, counting one that still goes on. 0 for anything else. */
  months: number;
  /** The same moment twice when it is held against nothing. */
  previousFrom: Date; previousTo: Date; versus: Versus;
  bucket: Bucket; /** What the chart can also be cut into, without too many points or too few. */ buckets: Bucket[]; /** What it is cut into as long as nobody says otherwise. */ usual: Bucket;
}

/** The picker shows them in two columns, six and five. */
export const RANGE_OPTIONS: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "week", label: "This week" }, { key: "month", label: "This month" }, { key: "year", label: "This year" }, { key: "all", label: "All time" },
  { key: "24h", label: "Last 24 hours" }, { key: "7d", label: "Last 7 days" }, { key: "30d", label: "Last 30 days" }, { key: "90d", label: "Last 90 days" }, { key: "12m", label: "Last 12 months" },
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

const HOUR = 3_600_000, DAY = 24 * HOUR;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** What an address or a question says about time. */
export interface RangeInput { range?: string | null; from?: string | null; to?: string | null; /** One of BUCKETS: how much time a point of the chart stands for. */ per?: string | null; /** One of VERSUS. */ versus?: string | null }

/** Whether it says which time a report is about. If not, it is the last 30 days, or what somebody chose the last time (remember.ts). */
export const namesPeriod = ({ range, from, to }: { range?: unknown; from?: unknown; to?: unknown }) => RANGE_OPTIONS.some(({ key }) => key === range) || (typeof from === "string" && typeof to === "string" && DATE.test(from) && DATE.test(to));

/** `since` is when the first thing happened. Only "All time" has to know, and `periodOf` looks it up. */
export function resolveRange(input: RangeInput, timeZone: string, now = new Date(), since: Date | null = null): Range {
  const today = localDate(now, timeZone), day = (back: number) => localMidnight(today.year, today.month, today.day - back, timeZone), month = (back: number) => localMidnight(today.year, today.month - back, 1, timeZone);
  const a = DATE.exec(input.from || ""), b = DATE.exec(input.to || "");
  if (a && b) {
    const from = localMidnight(+a[1], +a[2], +a[3], timeZone), end = localMidnight(+b[1], +b[2], +b[3] + 1, timeZone);
    if (from < end && Number.isFinite(from.getTime()) && Number.isFinite(end.getTime())) {
      const months = wholeMonths(from, end, timeZone), named = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone, ...options }).format(from);
      const label = months === 1 ? named({ month: "long", year: "numeric" }) : months === 12 && +a[2] === 1 ? named({ year: "numeric" }) : input.from === input.to ? input.from! : `${input.from} to ${input.to}`;
      return finish({ key: "custom", from, to: end > now && from < now ? now : end, label, months }, input, timeZone);
    }
  }
  const { key, label } = RANGE_OPTIONS.find(option => option.key === input.range) ?? RANGE_OPTIONS.find(option => option.key === "30d")!;
  // The hour that goes on and the 23 before it, so every point of the chart but the last is a whole hour.
  const from = key === "24h" ? new Date(topOfHour(now, timeZone) - 23 * HOUR) : key === "all" ? (since && since < now ? midnightOf(since, timeZone) : day(0))
    : key === "month" ? month(0) : key === "12m" ? month(11) : key === "year" ? month(today.month - 1) : day({ today: 0, yesterday: 1, "7d": 6, "30d": 29, "90d": 89, week: (today.weekday + 6) % 7 }[key]);
  return finish({ key, from, to: key === "yesterday" ? day(0) : now, label, months: key === "month" ? 1 : key === "year" || key === "12m" ? 12 : 0 }, input, timeZone);
}

const topOfHour = (at: Date, timeZone: string) => { const { minute, second } = parts(at, timeZone); return Math.floor(at.getTime() / 1000) * 1000 - (minute * 60 + second) * 1000; };
const midnightOf = (at: Date, timeZone: string) => { const { year, month, day } = localDate(at, timeZone); return localMidnight(year, month, day, timeZone); };
function wholeMonths(from: Date, to: Date, timeZone: string): number {
  const a = localDate(from, timeZone), b = localDate(to, timeZone);
  return a.day === 1 && b.day === 1 ? (b.year - a.year) * 12 + b.month - a.month : 0;
}

/** How many local dates lie between two moments, counting the first and not the last. */
const daysBetween = (from: Date, to: Date, timeZone: string) => { const [a, b] = [from, to].map(at => localDate(at, timeZone)); return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY); };
/** The same with the date a period ends in, which midnight does not belong to any more. */
const daysOf = ({ key, from, to }: Pick<Range, "key" | "from" | "to">, timeZone: string) => key === "24h" ? 1 : key === "week" ? 7 : daysBetween(from, new Date(to.getTime() - 1), timeZone) + 1;

function finish(range: Pick<Range, "key" | "from" | "to" | "label" | "months">, input: RangeInput, timeZone: string): Range {
  const { key, from, to, months } = range, length = Math.max(1, to.getTime() - from.getTime()), first = localDate(from, timeZone);
  // Nothing comes before all time.
  const versus: Versus = key === "all" || input.versus === "none" ? "none" : input.versus === "year" ? "year" : "before";
  // Whole days back, so a Tuesday morning is compared with an earlier morning and not with a full day. Months are held against as many months, however long those were.
  const [years, monthsBack, daysBack] = versus === "year" ? [1, 0, 0] : months ? [0, months, 0] : [0, 0, daysOf(range, timeZone)];
  const earlier = (monthsOn: number, daysOn: number) => localMidnight(first.year - years, first.month - monthsBack + monthsOn, first.day - daysBack + daysOn, timeZone).getTime(), sinceMidnight = (at: Date) => at.getTime() - midnightOf(at, timeZone).getTime();
  const start = earlier(0, 0) + sinceMidnight(from), over = wholeMonths(from, to, timeZone) === months;
  // Months that are over are held against all of the earlier ones, and one that goes on against as much as has passed by now.
  const end = !months ? earlier(0, daysBetween(from, to, timeZone)) + sinceMidnight(to) : over ? earlier(months, 0) : Math.min(start + length, earlier(months, 0));
  const fits: Record<Bucket, boolean> = { hour: length <= 14 * DAY + HOUR, day: length > DAY + HOUR && length <= 400 * DAY, week: length >= 14 * DAY - HOUR && length <= 2_800 * DAY, month: length >= 60 * DAY };
  const buckets = (Object.keys(BUCKETS) as Bucket[]).filter(bucket => fits[bucket]), usual: Bucket = length <= 2 * DAY + HOUR ? "hour" : length <= 100 * DAY ? "day" : length <= 200 * DAY ? "week" : "month";
  return {
    ...range, days: Math.max(1, Math.round(length / DAY)), versus, previousFrom: versus === "none" ? from : new Date(start), previousTo: versus === "none" ? from : new Date(end),
    buckets, usual, bucket: buckets.find(bucket => bucket === input.per) ?? usual,
  };
}

/** What an address has to say for a period. */
export type RangeAddress = Record<"range" | "from" | "to", string | null>;
/** The period right before this one or right after it, as long. Nothing comes after today, and nothing lies beside all time. */
export function beside(range: Pick<Range, "key" | "from" | "to" | "months">, direction: -1 | 1, timeZone: string, now = new Date()): RangeAddress | null {
  if (range.key === "all") return null;
  // The last 24 hours lie in two days. The whole day before today lies beside them.
  const first = localDate(range.key === "24h" ? now : range.from, timeZone);
  const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10), today = isoDate(now, timeZone);
  const days = daysOf(range, timeZone), by = direction * (range.months || days);
  const from = range.months ? iso(first.year, first.month + by, 1) : iso(first.year, first.month, first.day + by), end = range.months ? iso(first.year, first.month + by + range.months, 0) : iso(first.year, first.month, first.day + by + days - 1);
  if (from > today) return null;
  const to = end < today ? end : today;
  // One that has a name of its own goes by it, so the way back from last month ends at "This month".
  const known = RANGE_OPTIONS.find(({ key }) => { if (key === "24h" || key === "all") return false; const named = resolveRange({ range: key }, timeZone, now); return named.months === range.months && isoDate(named.from, timeZone) === from && isoDate(new Date(named.to.getTime() - 1), timeZone) === to; });
  return known ? { range: known.key, from: null, to: null } : { range: "custom", from, to };
}

/** What a chart has to know about its period, in days of the site's time zone. */
export interface ChartPeriod { bucket: Bucket; buckets: Bucket[]; usual: Bucket; versus: Versus; first: string; last: string; running: boolean }
export const chartPeriod = (range: Range, timeZone: string): ChartPeriod => ({ bucket: range.bucket, buckets: range.buckets, usual: range.usual, versus: range.versus, first: isoDate(range.from, timeZone), last: isoDate(new Date(range.to.getTime() - 1), timeZone), running: isRunning(range) });

/** What the heading of a page says about its period, and where its arrows lead. The browser works it out as well, for a page that is still on its way. */
export interface Heading { value: RangeKey; label: string; from: string; to: string; versus: Versus; earlier: RangeAddress | null; later: RangeAddress | null }
export function headingOf(range: Range, timeZone: string, now = new Date()): Heading {
  const { first, last, versus } = chartPeriod(range, timeZone);
  return { value: range.key, label: range.label, from: first, to: last, versus, earlier: beside(range, -1, timeZone, now), later: beside(range, 1, timeZone, now) };
}

/** The period before, as a range of its own. */
export const before = (range: Range): Range => ({ ...range, from: range.previousFrom, to: range.previousTo });

/** Whether the period goes on right now, so the last bar or point of its chart is not over yet. */
export const isRunning = (range: Pick<Range, "to">) => Date.now() - range.to.getTime() < 60_000;

/** Where every bar or point of a chart begins: the moment, and the same in local time as YYYY-MM-DDTHH:MM. */
export function slotsOf({ from, to, bucket }: Pick<Range, "from" | "to" | "bucket">, timeZone: string): { at: string; start: number }[] {
  const first = parts(from, timeZone), monday = (localDate(from, timeZone).weekday + 6) % 7, hour = topOfHour(from, timeZone);
  const start = (i: number) => bucket === "hour" ? hour + i * HOUR : localMidnight(first.year, bucket === "month" ? first.month + i : first.month, bucket === "month" ? 1 : bucket === "week" ? first.day - monday + i * 7 : first.day + i, timeZone).getTime();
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
