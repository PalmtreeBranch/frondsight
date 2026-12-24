export type RangeKey = "30m" | "24h" | "today" | "yesterday" | "7d" | "30d" | "90d" | "3m" | "6m" | "12m" | "week" | "month" | "year" | "all" | "custom";
/** How much time one point of a chart stands for. */
export type Bucket = "minute" | "hour" | "day" | "week" | "month";
export const BUCKETS = { minute: "By minute", hour: "By hour", day: "By day", week: "By week", month: "By month" } satisfies Record<Bucket, string>;
/** What a period is held against. */
export const VERSUS = { before: "Period before", year: "Year before", none: "Nothing" };
export type Versus = keyof typeof VERSUS;
export interface Range {
  key: RangeKey; from: Date; to: Date; label: string; days: number;
  /** How many whole months this is, counting one that still goes on. 0 for anything else. */
  months: number;
  /** Where a period ends that was given by the clock and not in whole days. It can still lie ahead. */ until?: Date;
  /** The same moment twice when it is held against nothing. */
  previousFrom: Date; previousTo: Date; versus: Versus;
  bucket: Bucket; /** What the chart can also be cut into, without too many points or too few. */ buckets: Bucket[]; /** What it is cut into as long as nobody says otherwise. */ usual: Bucket;
}

/** The picker shows them in two columns of seven. The months of the second one begin with the first day of a month and count the one that goes on. */
export const RANGE_OPTIONS: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "30m", label: "Last 30 minutes" }, { key: "today", label: "Today" }, { key: "yesterday", label: "Yesterday" }, { key: "week", label: "This week" }, { key: "month", label: "This month" }, { key: "year", label: "This year" }, { key: "all", label: "All time" },
  { key: "24h", label: "Last 24 hours" }, { key: "7d", label: "Last 7 days" }, { key: "30d", label: "Last 30 days" }, { key: "90d", label: "Last 90 days" }, { key: "3m", label: "Last 3 months" }, { key: "6m", label: "Last 6 months" }, { key: "12m", label: "Last 12 months" },
];

/** So many of them at most can have a star, which puts them beside the button. */
export const STARS = 5;

/** One clock for each time zone. Making one takes far longer than reading it, and the points of a year read it two thousand times. */
const clocks = new Map<string, Intl.DateTimeFormat>();
const clockIn = (timeZone: string) => clocks.get(timeZone) ?? clocks.set(timeZone, new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })).get(timeZone)!;
const parts = (at: Date, timeZone: string) => {
  const map: Record<string, number> = {};
  for (const part of clockIn(timeZone).formatToParts(at)) if (part.type !== "literal") map[part.type] = Number(part.value);
  return map;
};

const offsetAt = (at: Date, timeZone: string) => {
  const p = parts(at, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
};

/** The moment at which a clock on the wall says that it is `clock` milliseconds after midnight. */
function localTime(year: number, month: number, day: number, clock: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day) + clock;
  const first = new Date(guess - offsetAt(new Date(guess), timeZone));
  return new Date(guess - offsetAt(first, timeZone));
}
/**
 * The moment at which a day begins on the clocks of a place. That is midnight, and the first of the two where they go back to
 * it. Where they jump over midnight, as they do in Chile, the day begins with the jump.
 */
export function localMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day), [before, after] = [-DAY, DAY].map(far => offsetAt(new Date(guess + far), timeZone));
  const at = (offset: number) => new Date(guess - offset), real = (offset: number) => offsetAt(at(offset), timeZone) === offset;
  return at(before === after || real(before) || !real(after) ? before : after);
}

export const localDate = (at: Date, timeZone: string) => { const p = parts(at, timeZone); return { year: p.year, month: p.month, day: p.day, hour: p.hour, weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() }; };
export const isoDate = (at: Date, timeZone: string) => { const { year, month, day } = localDate(at, timeZone); return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`; };

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, HALF_HOUR = 30 * MINUTE;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A moment with its zone. In an address a plus sign that nobody encoded arrives as a space. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[ +-]\d{2}:?\d{2})$/;
/** A day or a moment, on a day that the calendar has. A computer makes 3 March of 2026-02-31, and that is a period nobody asked for. */
function isTime(text: unknown): text is string {
  if (typeof text !== "string" || !(DATE.test(text) || MOMENT.test(text))) return false;
  const [year, month, day] = text.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(5, 10) === text.slice(5, 10);
}
/** Nothing was counted before. A year with a digit too few is a slip of the hand, and no database knows the days that far back. */
export const EARLIEST = "1970-01-01";
/** Where a day or a moment begins, or with `over` where that day is over. What lies before all counting or in the next century is moved to its edge. */
function momentOf(text: string | null | undefined, timeZone: string, over = false): Date | null {
  if (!isTime(text)) return null;
  const day = DATE.exec(text), at = day ? localMidnight(+day[1], +day[2], +day[3] + (over ? 1 : 0), timeZone) : new Date(text.replace(" ", "+"));
  if (!Number.isFinite(at.getTime())) return null;
  const [first, last] = [1970, 2100].map(year => localMidnight(year, 1, 1, timeZone));
  return at < first ? first : at > last ? last : at;
}

/** What an address or a question says about time. `from` and `to` are days, and `to` counts as a whole one, or moments such as 2026-12-01T09:00:00+01:00, where it is the first that does not count. */
export interface RangeInput { range?: string | null; from?: string | null; to?: string | null; /** One of BUCKETS: how much time a point of the chart stands for. */ per?: string | null; /** One of VERSUS. */ versus?: string | null }

/** Whether it says which time a report is about. If not, it is the last 30 days, or what somebody chose the last time (remember.ts). */
export const namesPeriod = ({ range, from, to }: { range?: unknown; from?: unknown; to?: unknown }) => RANGE_OPTIONS.some(({ key }) => key === range) || (isTime(from) && isTime(to));

/** Periods that begin with the first day of a month and go until now, and those that begin so many days back. */
const MONTHS: Partial<Record<RangeKey, number>> = { month: 1, "3m": 3, "6m": 6, "12m": 12 }, DAYS: Partial<Record<RangeKey, number>> = { today: 0, yesterday: 1, "7d": 6, "30d": 29, "90d": 89 };
/** `since` is when the first thing happened. Only "All time" has to know, and `periodOf` looks it up. */
export function resolveRange(input: RangeInput, timeZone: string, now = new Date(), since: Date | null = null): Range {
  const today = localDate(now, timeZone), day = (back: number) => localMidnight(today.year, today.month, today.day - back, timeZone), month = (back: number) => localMidnight(today.year, today.month - back, 1, timeZone);
  const from = momentOf(input.from, timeZone), asked = momentOf(input.to, timeZone, true);
  // Whoever names an end that lies years ahead means until today. Held against as long a time before it, that would be the last century.
  const end = asked && from && from < now && asked > localMidnight(today.year + 1, today.month, today.day, timeZone) ? day(-1) : asked;
  if (from && end && from < end) {
    const to = end > now && from < now ? now : end, [first, last] = [isoDate(from, timeZone), isoDate(new Date(end.getTime() - 1), timeZone)];
    if (sinceMidnight(from, timeZone) || sinceMidnight(end, timeZone)) return finish({ key: "custom", from, to, until: end, label: `${first}, ${clockOf(from, timeZone)} to ${first === isoDate(end, timeZone) ? "" : `${isoDate(end, timeZone)}, `}${clockOf(end, timeZone)}`, months: 0 }, input, timeZone);
    const months = wholeMonths(from, end, timeZone), named = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone, ...options }).format(from);
    const label = months === 1 ? named({ month: "long", year: "numeric" }) : months === 12 && first.slice(5, 7) === "01" ? named({ year: "numeric" }) : first === last ? first : `${first} to ${last}`;
    return finish({ key: "custom", from, to, label, months }, input, timeZone);
  }
  const { key, label } = RANGE_OPTIONS.find(option => option.key === input.range) ?? RANGE_OPTIONS.find(option => option.key === "30d")!;
  // The minute that goes on and the 29 before it, so every point of the chart but the last is a whole one. So it is with the hours of a day.
  const start = key === "30m" ? new Date(topOf(MINUTE, now) + MINUTE - HALF_HOUR) : key === "24h" ? new Date(topOfHour(now, timeZone) - 23 * HOUR) : key === "all" ? (since && since < now ? midnightOf(since, timeZone) : day(0))
    : key === "year" ? month(today.month - 1) : key === "week" ? day((today.weekday + 6) % 7) : MONTHS[key] ? month(MONTHS[key] - 1) : day(DAYS[key]!);
  return finish({ key, from: start, to: key === "yesterday" ? day(0) : now, label, months: MONTHS[key] ?? (key === "year" ? 12 : 0) }, input, timeZone);
}

const topOf = (step: number, at: Date) => Math.floor(at.getTime() / step) * step;
const sinceMidnight = (at: Date, timeZone: string) => at.getTime() - midnightOf(at, timeZone).getTime();
/** What a clock on the wall says, in milliseconds after midnight. On a day when the clocks change that is not how long the day has lasted. */
const wall = (at: Date, timeZone: string) => { const { hour, minute, second } = parts(at, timeZone); return ((hour * 60 + minute) * 60 + second) * 1000 + at.getUTCMilliseconds(); };
/** So many days or years on or back, at the same time of day. */
const moved = (at: Date, years: number, days: number, timeZone: string) => { const { year, month, day } = localDate(at, timeZone); return localTime(year + years, month, day + days, wall(at, timeZone), timeZone).getTime(); };
/** The days from one time of day to the same time of day, and none when it is not the same. */
const evenDays = (from: Date, until: Date, timeZone: string) => (wall(from, timeZone) === wall(until, timeZone) ? daysBetween(from, until, timeZone) : 0);
const clockOf = (at: Date, timeZone: string) => { const { hour, minute } = parts(at, timeZone); return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`; };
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

/** Where a period ends that goes by the clock. Nothing for one of whole days, and the last 24 hours are held against the same hours of the day before. */
const endOf = ({ key, from, until }: Pick<Range, "key" | "from" | "until">) => key === "30m" ? new Date(from.getTime() + HALF_HOUR) : until;

function finish(range: Pick<Range, "key" | "from" | "to" | "label" | "months" | "until">, input: RangeInput, timeZone: string): Range {
  const { key, from, to, months } = range, length = Math.max(1, to.getTime() - from.getTime()), first = localDate(from, timeZone);
  // Nothing comes before all time.
  const versus: Versus = key === "all" || input.versus === "none" ? "none" : input.versus === "year" ? "year" : "before";
  // Whole days back, so a Tuesday morning is compared with an earlier morning and not with a full day. Months are held against as many months, however long those were.
  const [years, monthsBack, daysBack] = versus === "year" ? [1, 0, 0] : months ? [0, months, 0] : [0, 0, daysOf(range, timeZone)];
  const earlier = (monthsOn: number, daysOn: number) => localMidnight(first.year - years, first.month - monthsBack + monthsOn, first.day - daysBack + daysOn, timeZone).getTime();
  let start = earlier(0, 0) + sinceMidnight(from, timeZone);
  const over = wholeMonths(from, to, timeZone) === months;
  // Months that are over are held against all of the earlier ones, and one that goes on against as much as has passed by now.
  let end = !months ? earlier(0, daysBetween(from, to, timeZone)) + sinceMidnight(to, timeZone) : over ? earlier(months, 0) : Math.min(start + length, earlier(months, 0));
  const until = endOf(range), asked = until ? until.getTime() - from.getTime() : length;
  if (until) {
    // By the clock it is the stretch right before, as long, or as many days from one hour to the same hour.
    const days = evenDays(from, until, timeZone), before = (at: Date) => (years ? moved(at, -1, 0, timeZone) : days ? moved(at, 0, -days, timeZone) : at.getTime() - asked);
    start = before(from); end = to < until ? Math.min(start + length, before(until)) : before(until);
  }
  const fits: Record<Bucket, boolean> = { minute: asked <= 3 * HOUR, hour: key !== "30m" && length <= 14 * DAY + HOUR, day: length > DAY + HOUR && length <= 400 * DAY, week: length >= 14 * DAY - HOUR && length <= 2_800 * DAY, month: length >= 60 * DAY };
  const buckets = (Object.keys(BUCKETS) as Bucket[]).filter(bucket => fits[bucket]), usual: Bucket = until && fits.minute ? "minute" : length <= 2 * DAY + HOUR ? "hour" : length <= 100 * DAY ? "day" : length <= 200 * DAY ? "week" : "month";
  return {
    ...range, days: Math.max(1, Math.round(length / DAY)), versus, previousFrom: versus === "none" ? from : new Date(start), previousTo: versus === "none" ? from : new Date(end),
    buckets, usual, bucket: buckets.find(bucket => bucket === input.per) ?? usual,
  };
}

/** A moment as it stands in an address, no longer than it has to be. */
export const written = (at: Date) => at.toISOString().replace(/(:00)?\.000Z$/, "Z");
/** What an address has to say for a period. */
export type RangeAddress = Record<"range" | "from" | "to", string | null>;
/** The period right before this one or right after it, as long. Nothing comes after today, and nothing lies beside all time. */
export function beside(range: Pick<Range, "key" | "from" | "to" | "months" | "until">, direction: -1 | 1, timeZone: string, now = new Date()): RangeAddress | null {
  if (range.key === "all") return null;
  const until = endOf(range);
  if (until) {
    const long = until.getTime() - range.from.getTime(), days = evenDays(range.from, until, timeZone), [first, end] = [range.from, until].map(at => new Date(days ? moved(at, 0, direction * days, timeZone) : at.getTime() + direction * long));
    // The minutes that pass while somebody goes back and forth do not matter.
    return first >= now ? null : long === HALF_HOUR && end.getTime() > now.getTime() - 5 * MINUTE ? { range: "30m", from: null, to: null } : { range: "custom", from: written(first), to: written(end) };
  }
  // The last 24 hours lie in two days. The whole day before today lies beside them.
  const first = localDate(range.key === "24h" ? now : range.from, timeZone);
  const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10), today = isoDate(now, timeZone);
  const days = daysOf(range, timeZone), by = direction * (range.months || days);
  const from = range.months ? iso(first.year, first.month + by, 1) : iso(first.year, first.month, first.day + by), end = range.months ? iso(first.year, first.month + by + range.months, 0) : iso(first.year, first.month, first.day + by + days - 1);
  if (from > today) return null;
  const to = end < today ? end : today;
  // One that has a name of its own goes by it, so the way back from last month ends at "This month".
  const known = RANGE_OPTIONS.find(({ key }) => { if (key === "30m" || key === "24h" || key === "all") return false; const named = resolveRange({ range: key }, timeZone, now); return named.months === range.months && isoDate(named.from, timeZone) === from && isoDate(new Date(named.to.getTime() - 1), timeZone) === to; });
  return known ? { range: known.key, from: null, to: null } : { range: "custom", from, to };
}

/** The days that a period is held against, such as "26 Oct to 24 Nov 2026, until 12:47". The time of day stands there where a day does not count whole. Null when it is held against nothing. */
export function againstOf({ versus, previousFrom, previousTo }: Pick<Range, "versus" | "previousFrom" | "previousTo">, timeZone: string): string | null {
  if (versus === "none") return null;
  const last = new Date(previousTo.getTime() - 1), [first, end] = [previousFrom, last].map(at => localDate(at, timeZone)), [opens, closes] = [previousFrom, previousTo].map(at => (sinceMidnight(at, timeZone) ? clockOf(at, timeZone) : null));
  const day = (at: Date, year = true) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }).format(at), one = first.day === end.day && first.month === end.month && first.year === end.year, begins = day(previousFrom, first.year !== end.year);
  if (opens) return one ? `${day(last)}, ${opens} to ${closes ?? "24:00"}` : `${begins}, ${opens} to ${day(last)}, ${closes ?? "24:00"}`;
  return `${one ? "" : `${begins} to `}${day(last)}${closes ? `, until ${closes}` : ""}`;
}

/** What a chart has to know about its period, in days of the site's time zone. */
export interface ChartPeriod {
  bucket: Bucket; buckets: Bucket[]; usual: Bucket; versus: Versus; /** As from `againstOf`. */ against: string | null; first: string; last: string; running: boolean;
  /** Where the first point begins, when each stands for an hour or a minute. Without it nobody gets closer than a day. */ start?: number;
  /** It moves on with every minute, and stays the same period. */ renews?: boolean;
}
export const chartPeriod = (range: Range, timeZone: string): ChartPeriod => ({
  bucket: range.bucket, buckets: range.buckets, usual: range.usual, versus: range.versus, against: againstOf(range, timeZone), first: isoDate(range.from, timeZone), last: isoDate(new Date(range.to.getTime() - 1), timeZone), running: isRunning(range),
  ...(range.bucket === "minute" || range.bucket === "hour" ? { start: slotsOf({ ...range, to: new Date(range.from.getTime() + 1) }, timeZone)[0].start } : {}), ...(range.key === "30m" ? { renews: true } : {}),
});

/** What the heading of a page says about its period, and where its arrows lead. The browser works it out as well, for a page that is still on its way. */
export interface Heading { value: RangeKey; label: string; from: string; to: string; versus: Versus; /** As from `againstOf`. */ against: string | null; earlier: RangeAddress | null; later: RangeAddress | null }
export function headingOf(range: Range, timeZone: string, now = new Date()): Heading {
  const { first, last, versus, against } = chartPeriod(range, timeZone);
  return { value: range.key, label: range.label, from: first, to: last, versus, against, earlier: beside(range, -1, timeZone, now), later: beside(range, 1, timeZone, now) };
}

/** The period before, as a range of its own. */
export const before = (range: Range): Range => ({ ...range, from: range.previousFrom, to: range.previousTo, until: range.until && range.previousTo });

/** Whether a period goes by the clock. What is only known by day, such as what an ad cost, has no answer for it. */
export const byTheClock = (range: Pick<Range, "key" | "until">) => range.key === "30m" || !!range.until;
/** The whole hours that a period lies in, for what is counted by the hour and not closer. The same period when it is made of whole hours. */
export function wholeHours(range: Range, timeZone: string, now = new Date()): Range {
  const until = endOf(range);
  if (!until || (range.from.getTime() % HOUR === 0 && until.getTime() % HOUR === 0)) return range;
  return resolveRange({ from: written(new Date(topOf(HOUR, range.from))), to: written(new Date(topOf(HOUR, new Date(until.getTime() - 1)) + HOUR)), per: "hour", versus: range.versus }, timeZone, now);
}
/** The same with days. */
export function wholeDays(range: Range, timeZone: string, now = new Date()): Range {
  const until = endOf(range);
  return until ? resolveRange({ from: isoDate(range.from, timeZone), to: isoDate(new Date(until.getTime() - 1), timeZone), versus: range.versus }, timeZone, now) : range;
}
/** What somebody asked for, but in whole days and no closer than by the hour. For a page that strangers see: out of single minutes they could pick single people. */
export const farther = ({ range, from, to, per, versus }: RangeInput): RangeInput => ({ range: range === "30m" ? "24h" : range, from: from?.slice(0, 10), to: to?.slice(0, 10), per: per === "minute" ? null : per, versus });

/** Whether the period goes on right now, so the last bar or point of its chart is not over yet. */
export const isRunning = (range: Pick<Range, "to">) => Date.now() - range.to.getTime() < 60_000;

/** Where every bar or point of a chart begins: the moment, and the same in local time as YYYY-MM-DDTHH:MM. */
export function slotsOf({ from, to, bucket }: Pick<Range, "from" | "to" | "bucket">, timeZone: string): { at: string; start: number }[] {
  const first = parts(from, timeZone), monday = (localDate(from, timeZone).weekday + 6) % 7, hour = topOfHour(from, timeZone);
  const start = (i: number) => bucket === "minute" ? topOf(MINUTE, from) + i * MINUTE : bucket === "hour" ? hour + i * HOUR : localMidnight(first.year, bucket === "month" ? first.month + i : first.month, bucket === "month" ? 1 : bucket === "week" ? first.day - monday + i * 7 : first.day + i, timeZone).getTime();
  const slots: { at: string; start: number }[] = [], two = (n: number) => String(n).padStart(2, "0");
  for (let i = 0; i < 1_000 && start(i) < to.getTime(); i++) { const p = parts(new Date(start(i)), timeZone); slots.push({ at: `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`, start: start(i) }); }
  return slots;
}

/** The number of the slot that a moment falls in, or -1 when it lies before the first one. */
export function slotAt(slots: { start: number }[], at: number): number {
  let low = 0, high = slots.length;
  while (low < high) { const middle = (low + high) >> 1; if (slots[middle].start <= at) low = middle + 1; else high = middle; }
  return low - 1;
}
/**
 * The same in a question to the database, where `starts` stands for the parameter that holds `startsOf` the slots. By number, and
 * not by what a clock said: in the night in which it goes back it says everything between two and three twice.
 */
export const slotSql = (time: string, starts: string) => `width_bucket(${time}, ${starts}::timestamptz[]) - 1`;
export const startsOf = (slots: { start: number }[]) => slots.map(({ start }) => new Date(start));
