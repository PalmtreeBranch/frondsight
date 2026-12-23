import { one, sql, tx, type Queryable } from "../core/db.ts";
import { callOut, OutsideProblem } from "../core/outside.ts";

/**
 * What one euro was worth in about thirty other currencies: the reference rates of the European Central Bank. The bank tells
 * them once on each of its working days, at about four in the afternoon, and does not change them afterwards.
 *
 * What counts for a day is the last rate that the bank had told before that day began. The rate of the day itself is known only
 * in the afternoon, and a payment in the morning would then be worth something else the next time somebody works it out. So
 * a Sunday takes the rate of Friday, and so does the Monday after it.
 */
const HOST = "www.ecb.europa.eu", fileOf = (name: string) => `https://${HOST}/stats/eurofxref/${name}.xml`;
/** Every day since the euro began, eight megabytes. It is read once. */
export const EVERY_DAY = fileOf("eurofxref-hist");
/** The last ninety days, seventy kilobytes. */
export const LAST_DAYS = fileOf("eurofxref-hist-90d");
/** The first day with a rate. */
export const FIRST = "1999-01-04";

const DAY = 86_400_000;
export const dayOf = (at: Date | string) => (typeof at === "string" ? at.slice(0, 10) : at.toISOString().slice(0, 10));
export const plusDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
export const isDay = (text: string) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && dayOf(new Date(text)) === text;

/** Easter Sunday, by the rule that every calendar uses. */
function easter(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, l = (32 + 2 * e + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1)).toISOString().slice(0, 10);
}
/** Whether the bank works on a day. Since 2002 it has told rates on every such day and on no other. */
export function isBankDay(day: string): boolean {
  const weekday = new Date(day).getUTCDay(), sunday = easter(Number(day.slice(0, 4)));
  return weekday > 0 && weekday < 6 && !["01-01", "05-01", "12-25", "12-26"].includes(day.slice(5)) && day !== plusDays(sunday, -2) && day !== plusDays(sunday, 1);
}
/** The last working day of the bank before a day. */
export function bankDayBefore(day: string): string { let found = plusDays(day, -1); while (!isBankDay(found)) found = plusDays(found, -1); return found; }
/** The newest day that must have a rate by now. Four in the afternoon in Frankfurt is three in UTC, and two in summer. */
export function newestBankDay(now: Date): string { const today = dayOf(now); return isBankDay(today) && now.getUTCHours() * 60 + now.getUTCMinutes() >= 15 * 60 + 10 ? today : bankDayBefore(today); }

export interface Rate { day: string; currency: string; /** As it was written, because it has to stay exact. */ rate: string }
/** Since 1999 no currency of the bank has changed by more than seven tenths from one day to the next. Three times as much is a slip of the pen. */
const SLIP = 3;
/** A currency that the bank tells no more, such as one that became the euro, keeps its last rate for so many days. */
const LASTS = 10;

/**
 * Reads a file of the bank: `<Cube time="2026-12-22">` and in it one `<Cube currency="USD" rate="1.069"/>` for each currency.
 * What is no day, no currency or no rate is left out, and so is a rate that cannot be right after the one before it. The
 * oldest day comes first. It throws when the answer is not such a file, or only a part of one.
 */
export function readRates(text: string, now = new Date()): Rate[] {
  if (!/<\/(?:\w+:)?Envelope>\s*$/.test(text.slice(-200))) throw new Error(/<(?:\w+:)?Cube\b/.test(text) ? "The file of the European Central Bank broke off. It will be asked again." : "The European Central Bank answered with something else than its rates. It will be asked again.");
  const last = plusDays(dayOf(now), 1), days = new Map<string, Map<string, string>>();
  let day: Map<string, string> | undefined;
  for (const [, inside] of text.matchAll(/<(?:\w+:)?Cube\b([^>]*)>/g)) {
    const said: Record<string, string> = {};
    for (const [, name, double, single] of inside.matchAll(/([\w:]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) said[name] = double ?? single;
    if (said.time !== undefined) {
      day = undefined;
      if (isDay(said.time) && said.time >= FIRST && said.time <= last) { day = days.get(said.time) ?? new Map(); days.set(said.time, day); }
    } else if (day && /^[A-Z]{3}$/.test(said.currency ?? "") && said.currency !== "EUR" && /^\d{1,9}(\.\d{1,9})?$/.test(said.rate ?? "") && Number(said.rate) > 0) day.set(said.currency, said.rate);
  }
  const rates: Rate[] = [], before = new Map<string, { at: number; rate: number }>();
  for (const [name, currencies] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) for (const [currency, rate] of currencies) {
    const at = Date.parse(name), value = Number(rate), old = before.get(currency);
    if (old && at - old.at <= LASTS * DAY && Math.max(value / old.rate, old.rate / value) > SLIP) continue;
    before.set(currency, { at, rate: value });
    rates.push({ day: name, currency, rate });
  }
  if (!rates.length) throw new Error("The European Central Bank answered with a file that has no rates in it. It will be asked again.");
  return rates;
}

async function take(address: string, most: number, timeout: number, now: Date, signal?: AbortSignal): Promise<Rate[]> {
  const answer = await callOut(address, { ours: true, hosts: [HOST], most, timeout, signal, headers: { accept: "application/xml, text/xml" } }).catch(error => {
    throw error instanceof OutsideProblem ? new Error(`The European Central Bank could not be asked for its rates. ${error.message} It will be asked again.`, { cause: error }) : error;
  });
  if (!answer.ok) throw new Error(`The European Central Bank answered with ${answer.status} instead of its rates. It will be asked again.`);
  return readRates(answer.text(), now);
}

// Pages and the API are built as two programs in one process, so what they remember is kept outside, as in core/sites.ts.
const holder = globalThis as unknown as { __frondsightRates?: { found: Map<string, Found>; here: { first: string; last: string } | null; until: number } };
const memory = () => (holder.__frondsightRates ??= { found: new Map(), here: null, until: 0 });
export const forgetRates = () => { holder.__frondsightRates = undefined; };
const REMEMBERED = 20_000, AGAIN = 10_000;

const PIECE = 40_000;
/** Keeps what is not there yet, all of it or nothing. A rate that is there stays as it is, because amounts were worked out with it. */
export async function keepRates(rates: Rate[]): Promise<number> {
  const added = await tx(async db => {
    let added = 0;
    for (let i = 0; i < rates.length; i += PIECE) {
      const piece = rates.slice(i, i + PIECE), column = (name: keyof Rate) => piece.map(rate => rate[name]);
      added += (await db.query("insert into frondsight.rates (day, currency, rate) select * from unnest($1::date[], $2::text[], $3::numeric[]) on conflict do nothing", [column("day"), column("currency"), column("rate")])).rowCount ?? 0;
    }
    return added;
  });
  if (added) forgetRates();
  return added;
}

const plain: Queryable = { query: async (text, values) => { const rows = await sql(text, values); return { rows, rowCount: rows.length }; } };
/** The first and the last day that are here, and null before the bank was asked for the first time. */
export async function ratesHere(db: Queryable = plain): Promise<{ first: string; last: string } | null> {
  const [row] = (await db.query("select (select day from frondsight.rates order by day limit 1) as first, (select day from frondsight.rates order by day desc limit 1) as last")).rows;
  return Object.assign(memory(), { here: row?.first ? { first: row.first as string, last: row.last as string } : null, until: Date.now() + AGAIN }).here;
}

/** After so many days the short file may no longer reach back to the last day that is here. */
const REACH = 80;
/**
 * Asks the bank for what is missing, and for nothing when nothing is. The last days come first, so that today's payments are
 * counted even when the long file does not arrive. The long one is read once, and again only after a break so long that the
 * last days would leave a gap.
 */
export async function fetchRates({ now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {}): Promise<{ asked: number; added: number }> {
  const known = await ratesHere(), newest = newestBankDay(now), near = !known || known.last >= plusDays(newest, -REACH);
  let asked = 0, added = 0, whole = !known || known.first > FIRST || !near;
  if (near && (!known || known.last < newest)) {
    const lately = await take(LAST_DAYS, 1_000_000, 10_000, now, signal);
    asked++;
    if (known && known.last < bankDayBefore(lately[0].day)) whole = true; else added += await keepRates(lately);
  }
  // A euro has always been worth a euro. That row says that every year has been read, whatever the file began with.
  if (whole) { added += await keepRates([{ day: FIRST, currency: "EUR", rate: "1" }, ...(await take(EVERY_DAY, 60_000_000, 18_000, now, signal))]); asked++; }
  return { asked, added };
}

/** The rate that counts for a day and the day it is from. Or why there is none: `later` when it has not come yet, and `none` when the bank has none. */
export type Found = { rate: string; from: string } | "later" | "none";

/**
 * Looks up the rates for many days and currencies in one question. What it gives back is asked for each of them. Whoever holds
 * a transaction hands it over, or it would wait for a second connection while it keeps the first.
 */
export async function ratesFor(days: readonly string[], currencies: readonly string[], db: Queryable = plain): Promise<(day: string, currency: string) => Found> {
  const kept = memory(), answers = new Map<string, Found>(), wanted = new Set<string>(), others = [...new Set(currencies)].filter(currency => currency !== "EUR"), key = (day: string, currency: string) => `${day} ${currency}`;
  for (const day of new Set(days)) if (isDay(day)) for (const currency of others) { const known = kept.found.get(key(day, currency)); if (known) answers.set(key(day, currency), known); else wanted.add(day); }
  if (wanted.size) {
    const here = kept.until < Date.now() ? await ratesHere(db) : kept.here, asked: string[] = [];
    // The bank had told a rate before that day, and it is not here yet: neither the last days nor all the years.
    for (const day of wanted) { const before = bankDayBefore(day); if (before >= FIRST && (!here || here.last < before || (here.first > FIRST && here.first > before))) for (const currency of others) answers.set(key(day, currency), "later"); else asked.push(day); }
    const { rows } = asked.length ? await db.query(
      `select d.day::text as day, c.currency, r.rate::text as rate, r.day::text as "from" from unnest($1::date[]) as d (day) cross join unnest($2::text[]) as c (currency)
       cross join lateral (select r.rate, r.day from frondsight.rates r where r.day < d.day and r.day >= d.day - ${LASTS} and r.currency = c.currency order by r.day desc limit 1) r`, [asked, others]) : { rows: [] };
    const read = new Map((rows as { day: string; currency: string; rate: string; from: string }[]).map(row => [key(row.day, row.currency), { rate: row.rate, from: row.from }]));
    for (const day of asked) for (const currency of others) {
      const found: Found = read.get(key(day, currency)) ?? (here && here.first > FIRST && here.first > plusDays(day, -LASTS) ? "later" : "none");
      answers.set(key(day, currency), found);
      if (found !== "later") kept.found.set(key(day, currency), found);
    }
    while (kept.found.size > REMEMBERED) kept.found.delete(kept.found.keys().next().value!);
  }
  return (day, currency) => (currency === "EUR" && isDay(day) ? { rate: "1", from: bankDayBefore(day) } : answers.get(key(day, currency)) ?? "none");
}

/** The newest rate of a currency, for a price that stands beside another one. Null when there is none from the last days. */
export async function rateNow(currency: string, now = new Date()): Promise<{ rate: string; from: string } | null> {
  if (currency === "EUR") return { rate: "1", from: dayOf(now) };
  return (await one<{ rate: string; from: string }>(`select rate::text as rate, day::text as "from" from frondsight.rates where currency = $1 and day <= $2 and day >= $2::date - ${LASTS} order by day desc limit 1`, [currency, dayOf(now)])) ?? null;
}
