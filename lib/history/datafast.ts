import type { Answer } from "../core/outside.ts";
import { TAGS, type Tag } from "../links.ts";
import { isoDate } from "../query/range.ts";
import { countryCode, tidy } from "./clean.ts";
import { largestOf, lookOf, type DayLook, type Look } from "./look.ts";
import { askOutside, countOf, isPause, listIn, objectIn, Pause, wordsOf, type Asking, type Choice, type Given, type Read, type Reader, type Reading } from "./reader.ts";
import { each, isDay, moveDay, shared, type Days, type Kind, type Line } from "./rows.ts";

/**
 * DataFast has no export, but its series by day can be narrowed to one value, and that is enough for sums by day: one question for
 * every country, browser, page and source. It was written from their documents alone. No real account ever answered it, so it
 * checks itself: a list whose visits come to more than there were is left out, and the page says so.
 */
const WHO = "DataFast", API = "https://datafa.st/api/v1", HOSTS = ["datafa.st"], MOST = 1_000;

interface Key { key: string; website?: string }
const WHERE = "It stands in the address of your dashboard at DataFast, after /dashboard/.";
/** A key for one website does not say which one that is, and some questions want to know. */
export const NO_ID = `This key does not say which website it is for. Give the id of the website as well. ${WHERE}`;
function keyOf({ key, website = "" }: Given): string {
  const text = key.trim(), id = website.trim();
  if (!/^dft?_[\w-]{8,300}$/.test(text)) throw new Error("This is not a key of DataFast. It begins with dft_ or df_, and you make it in DataFast under Account settings, API.");
  if (id && (!/^[\w-]{6,64}$/.test(id) || id.startsWith("dfid_"))) throw new Error(`This is not the id of a website at DataFast. ${WHERE}`);
  return JSON.stringify({ key: text, ...(id ? { website: id } : {}) } satisfies Key);
}
/** A key for the whole account has to say which website it means. */
const forAccount = (key: string) => key.startsWith("dft_");

/** What an answer that is no answer means. `right` is what the key would need, and `what` can be left out of an import when it has not got it. */
function problemOf(answer: Answer, right: string, what?: string): Error {
  if (answer.status === 403 && what) return new Pause(`The token may not read ${what}. Tick ${right} at DataFast, or go on without them.`);
  if (answer.status === 401) return new Pause("DataFast does not accept this key any more. Make a new one in DataFast, and paste it here.");
  if (answer.status === 403) return new Pause(`This key may not read that at DataFast. It needs the permission ${right} for this website, and a plan with their API.`);
  if (answer.status === 404) return new Pause("DataFast does not know this website. It was deleted, or the key belongs to another one.");
  if (answer.status >= 500) return new Pause(`${WHO} does not answer right now.`, 3, true);
  const said = objectIn(WHO, answer);
  return new Pause(`DataFast did not understand the question. ${wordsOf(said.error?.message ?? said.message)}`.trim());
}
const readable = (answer: Answer): any => { try { return answer.json(); } catch { return null; } };

/** Sixty questions a minute are allowed, and every answer says how many are left. What several answers at once say is told in any order, so the smallest number counts. */
interface Rate { left: number; until: number; most: number }
const rateOf = ({ memory }: Pick<Asking, "memory">) => memory.get("rate") as Rate | undefined;
const minutesTo = (until: number) => Math.min(15, Math.max(.1, (until - Date.now()) / 60_000));
/** A step that would run out of questions in the middle waits until the minute is over. Nothing is wrong then, so nothing is said. */
function hasRoom(at: Pick<Asking, "memory">, questions: number) {
  const rate = rateOf(at);
  if (rate && rate.left < Math.min(questions, rate.most - 4) && rate.until > Date.now()) throw new Pause("", minutesTo(rate.until));
}
function noteRate({ memory }: Pick<Asking, "memory">, answer: Answer) {
  const number = (name: string) => { const text = answer.headers.get(name); return text !== null && /^\d+$/.test(text.trim()) ? Number(text) : null; };
  const left = answer.status === 429 ? 0 : number("x-ratelimit-remaining"), reset = number("x-ratelimit-reset") ?? (answer.status === 429 ? countOf(readable(answer)?.reset) : 0);
  if (left === null) return;
  const until = reset ? reset * 1_000 : Date.now() + 60_000, before = rateOf({ memory });
  memory.set("rate", { left: before?.until === until ? Math.min(before.left, left) : left, until, most: number("x-ratelimit-limit") || 60 } satisfies Rate);
}
/** One question. With `doubtful`, null comes back when they do not understand it, because one odd value must not hold up everything else. */
export function askDatafast(secret: string, path: string, params: Record<string, string | number>, at: Pick<Asking, "memory" | "signal">, more?: { right?: string; what?: string }): Promise<Record<string, any>>;
export function askDatafast(secret: string, path: string, params: Record<string, string | number>, at: Pick<Asking, "memory" | "signal">, more: { right?: string; what?: string; doubtful: true }): Promise<Record<string, any> | null>;
export async function askDatafast(secret: string, path: string, params: Record<string, string | number>, at: Pick<Asking, "memory" | "signal">, { right = "analytics:read", what, doubtful = false }: { right?: string; what?: string; doubtful?: boolean } = {}): Promise<Record<string, any> | null> {
  const { key, website }: Key = JSON.parse(secret);
  hasRoom(at, 1);
  const query = new URLSearchParams([...Object.entries(params).map(([name, value]) => [name, String(value)]), ...(forAccount(key) && website && !path.startsWith("/admin/") ? [["websiteId", website]] : [])]);
  const answer = await askOutside(WHO, `${API}${path}${query.size ? `?${query}` : ""}`, HOSTS, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, most: 6_000_000, signal: at.signal });
  noteRate(at, answer);
  if (answer.status === 429) throw new Pause("", minutesTo(rateOf(at)!.until));
  if (doubtful && answer.status === 400) return null;
  // A key for one website is refused everything about another one, and has every right for its own.
  if (path.startsWith("/admin/") && !forAccount(key) && [403, 404].includes(answer.status)) throw new Pause(`This key belongs to another website than the one with this id. ${WHERE}`);
  if (!answer.ok) throw problemOf(answer, right, what);
  const said = objectIn(WHO, answer);
  if (said.status !== undefined && said.status !== "success") throw new Pause(`DataFast did not understand the question. ${wordsOf(said.error?.message ?? said.message)}`.trim());
  return said;
}
/** Several questions at once, but not so many that somebody over there would wonder. When the time is up the last ones are missing, and the first four never are. */
async function together<T, R>(list: T[], work: (item: T) => Promise<R>, until = Infinity): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length && (!i || performance.now() < until); i += 4) out.push(...await Promise.all(list.slice(i, i + 4).map(work)));
  return out;
}

/** Visitors, visits and page views of a day. */
type Three = [visitors: number, visits: number, pageviews: number];
type Series = Map<string, Three>;
interface Span { first: string; last: string }
const span = (days: Days): Span => ({ first: days[0][0], last: days.at(-1)![1] });
export const within = ({ first, last }: Span, timezone: string) => ({ startAt: first, endAt: last, timezone });
/** A moment as a day over there. It stands as midnight with a Z behind it, whatever the time zone. */
const dayOf = (text: unknown, timezone: string): string | null => {
  if (typeof text !== "string") return null;
  const day = text.length === 10 || /T00:00(:00(\.0+)?)?(Z|$)/.test(text) ? text.slice(0, 10) : Number.isFinite(Date.parse(text)) ? isoDate(new Date(text), timezone) : "";
  return isDay(day) ? day : null;
};
/** So many questions a series takes. */
const pagesFor = (days: Days) => { const { first, last } = span(days); return Math.ceil(((Date.parse(last) - Date.parse(first)) / 86_400_000 + 2) / MOST); };
/** The series by day, for everybody or for whoever has these values. Only wanted days with something in them come back, and null when they do not know what is meant. */
async function series(key: string, at: Asking & { days: Days }, filters: Record<string, string> = {}): Promise<Series | null> {
  const wanted = each(at.days), { first, last } = span(at.days), found: Series = new Map();
  for (let offset = 0, before = ""; ;) {
    // A single day would come as hours.
    const said = await askDatafast(key, "/analytics/timeseries", { fields: "visitors,pageviews,sessions", interval: "day", ...within({ first: first === last ? moveDay(first, -1) : first, last }, at.timezone), limit: MOST, offset, ...filters }, at, { doubtful: true });
    if (!said) { if (Object.keys(filters).length) return null; throw new Pause("DataFast did not understand the question for its days."); }
    const rows = listIn(said.data), total = said.pagination?.total, start = JSON.stringify(rows[0] ?? "");
    // The same page once more would count every day twice.
    if (!rows.length || (offset && start === before)) return found;
    before = start;
    for (const row of rows) {
      const day = dayOf(row?.timestamp, at.timezone), three: Three = [countOf(row?.visitors), countOf(row?.sessions), countOf(row?.pageviews)];
      if (day && wanted.has(day) && three.some(n => n > 0)) { const there = found.get(day); found.set(day, there ? there.map((n, i) => n + three[i]) as Three : three); }
    }
    offset += rows.length;
    if (offset >= (typeof total === "number" ? total : rows.length < MOST ? 0 : Infinity) || offset > 20 * MOST) return found;
  }
}
const lineFor = (day: string, kind: Kind, [visitors, visits, pageviews]: Three, more: Partial<Line> = {}): Line => ({ day, kind, visitors, visits, pageviews, ...more });

/** The lists that they have, what a value is called in it, and what narrows a series to one of its values. There is none of last pages, and that of first pages is made from the pages. */
const LISTS = {
  device: { path: "devices", field: "device", filter: "device" }, browser: { path: "browsers", field: "browser", filter: "browser" }, os: { path: "operating-systems", field: "operating_system", filter: "os" },
  country: { path: "countries", field: "country", filter: "country" }, source: { path: "referrers", field: "referrer", filter: "referrer" }, entry: { path: "pages", field: "path", filter: "entry_page" },
  host: { path: "hostnames", field: "hostname", filter: "hostname" }, page: { path: "pages", field: "path", filter: "page" },
} as const satisfies Partial<Record<Kind, { path: string; field: string; filter: string }>>;
type List = keyof typeof LISTS;
const ORDER = Object.keys(LISTS) as List[], TITLES: Record<List, string> = { device: "devices", browser: "browsers", os: "systems", country: "countries", source: "sources", entry: "first pages", host: "hosts", page: "pages" };
/** So many values of a list are asked for one by one, the most visited first. What is left of a day after them stands under "(others)". */
const VALUES: Record<List, number> = { device: 10, browser: 60, os: 40, country: 250, source: 300, entry: 200, host: 50, page: 300 }, CAMPAIGNS = 200;
/** A visit sees several pages, so their visits come to more than there were, and what belongs to the page alone nobody can tell. Only how many people saw it is certain. */
const isSeen = (list: List) => list === "page" || list === "host";

/** The values of a list over all the days. Equal ones could change places from one answer to the next, so they get an order of our own. It is asked for once in a round. */
async function valuesOf(key: string, at: Asking, list: List, over: Span): Promise<unknown[]> {
  const { path, field } = LISTS[list], name = `${path} ${VALUES[list]} ${over.first} ${over.last}`, known = at.memory.get(name);
  if (known) return known as unknown[];
  const said = await askDatafast(key, `/analytics/${path}`, { ...within(over, at.timezone), limit: VALUES[list] }, at), rows = listIn(said.data).slice(0, VALUES[list]).map(row => [row?.[field], countOf(row?.visitors)] as const);
  // Two hosts can have the same page, and here as there a page is its path.
  const values = [...new Set(rows.sort(([a, n], [b, m]) => m - n || (String(a) < String(b) ? -1 : 1)).map(([value]) => value))], is = (name: string) => (value: unknown) => typeof value === "string" && value.trim().toLowerCase() === name;
  // Whoever asks for Safari gets Mobile Safari with it.
  const kept = list === "browser" && values.some(is("safari")) ? values.filter(value => !is("mobile safari")(value)) : values;
  at.memory.set(name, kept);
  return kept;
}
/** What to ask for to get one value. A comma stands between two values over there, so one that has a comma in it cannot be asked for. */
function wordFor(list: List, value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "", word = list === "country" ? countryCode(text) ?? text : list === "source" && /^direct ?\/ ?none$/i.test(text) ? "Direct/None" : text;
  return word && word.length <= 500 && !word.includes(",") && !/^(is|is_not|contains|does_not_contain|gte|lte):/.test(word) ? word : null;
}

/** The tags of a visit over there: ours, and three that do the work of a source. */
const THEIRS = [...TAGS, "ref", "source", "via"] as const;
type Tags = Partial<Record<(typeof THEIRS)[number], string>>;
export const tagsOf = (campaign: any): Tags => Object.fromEntries(THEIRS.flatMap(tag => (typeof campaign?.[tag] === "string" && campaign[tag].trim() ? [[tag, campaign[tag].trim()]] : [])));
/** Whether everybody who has `more` also has `less`, and something else besides. */
const isWithin = (more: Tags, less: Tags) => Object.keys(more).length > Object.keys(less).length && Object.entries(less).every(([tag, value]) => more[tag as Tag] === value);
/** `?via=anna` is how partners are named over there and here. */
export const tagLine = ({ ref, source, via, ...tags }: Tags): Partial<Line> => ({ ...tags, utm_source: tags.utm_source ?? source ?? ref ?? via, utm_medium: tags.utm_medium ?? (via && !(tags.utm_source ?? source ?? ref) ? "partner" : undefined) });
/** What is left of a day when parts of it are taken away. Who came with a tag and without one stands in both, so there is at least one person for the visits that are left, and at most one for each. */
function less(all: Three, parts: (Three | undefined)[]): Three | null {
  const [visitors, visits, pageviews] = all.map((n, i) => Math.max(0, n - parts.reduce((sum, part) => sum + (part?.[i] ?? 0), 0)));
  return visits ? [Math.min(visits, Math.max(1, visitors)), visits, Math.max(visits, pageviews)] : null;
}

/** Series of one referrer that wait for the others of it: the place of a campaign in its list, and numbers. */
type Kept = [campaign: number, days: [day: string, ...Three][]][];
/** What a cursor may hold of them. After that, the campaigns that are left count as the referrer alone. */
const KEPT = 40_000;
const LONG = [...ORDER.filter(list => list !== "entry"), "goals", "campaigns"] as const;
type Lengths = Record<List | "goals" | "campaigns", number>;
/** Where the reader goes on. There are only numbers and days in it, because nothing that they send has passed the guard yet. */
interface Cursor {
  /** "lengths" asks how long the lists are, "visits" goes through the days for their bounces, their length and their goals, and then comes one list after the other. */
  part: "lengths" | "visits" | List;
  /** In "visits" the next day, and in a list the place of the next value. */ day?: string; at?: number;
  /** How long the lists are, how many visits there were, and how many the values of this list have by now. */ long: Lengths; visits: number; sum?: number;
  /** A list is asked for over the same days until it is through, or its values would change places. */ over?: Span;
  /** Of a referrer: the campaigns that are done. */ campaign?: number; kept?: Kept;
  /** Values that could not be asked for. */ odd?: number;
}

/** The totals by day. */
async function begin(key: string, at: Reading): Promise<Read> {
  const all = (await series(key, at))!, visits = [...all.values()].reduce((sum, [, n]) => sum + n, 0);
  return { lines: [...all].map(([day, three]) => lineFor(day, "all", three)), cursor: { part: "lengths", long: {} as Lengths, visits } satisfies Cursor, done: 0, of: 1 };
}
/** How long every list is. The first pages are taken from the list of pages. */
async function lengths(key: string, at: Asking & { until?: number }, over: Span, there: Partial<Lengths> = {}): Promise<Partial<Lengths>> {
  const found = await together(LONG.filter(name => there[name] === undefined), async name => {
    const ask = (limit: number) => askDatafast(key, `/analytics/${name in LISTS ? LISTS[name as List].path : name}`, { ...within(over, at.timezone), limit }, at), { data, pagination } = await ask(5);
    at.memory.set(`first ${name}`, listIn(data));
    // When they do not say how long it is, it has to be counted.
    return [name, typeof pagination?.total === "number" ? countOf(pagination.total) : listIn(data).length < 5 ? listIn(data).length : listIn((await ask(MOST)).data).length] as const;
  }, at.until), long = { ...there, ...Object.fromEntries(found) };
  return { ...long, ...(long.page === undefined ? {} : { entry: long.page }) };
}
async function lengthsOf(key: string, at: Reading, cursor: Cursor): Promise<Read> {
  const long = await lengths(key, at, span(at.days), cursor.long) as Lengths, next: Cursor = LONG.every(name => long[name] !== undefined) ? { part: "visits", day: span(at.days).last, long, visits: cursor.visits } : { ...cursor, long };
  return { lines: [], cursor: next, ...far(next, at) };
}

/** How many questions every part takes, more or less. */
function questions(long: Lengths, days: Days): Record<"visits" | List, number> {
  const { first, last } = span(days), pages = pagesFor(days), values = (list: List) => Math.min(VALUES[list], long[list]);
  return { visits: ((Date.parse(last) - Date.parse(first)) / 86_400_000 + 1) * (long.goals ? 2 : 1), ...Object.fromEntries(ORDER.map(list => [list, values(list) * pages + (list === "source" && long.campaigns ? values(list) + Math.min(long.campaigns, MOST) * pages : 0)])) } as Record<"visits" | List, number>;
}
function far({ part, day, at: place = 0, long }: Cursor, { days }: Pick<Reading, "days">): { done: number; of: number } {
  if (part === "lengths") return { done: 0, of: 1 };
  const { first, last } = span(days), each = questions(long, days), parts = ["visits", ...ORDER] as const, sum = (some: readonly ("visits" | List)[]) => some.reduce((sum, name) => sum + each[name], 1);
  const inside = part === "visits" ? (Date.parse(last) - Date.parse(day!)) / Math.max(1, Date.parse(last) - Date.parse(first)) : place / Math.max(1, Math.min(VALUES[part], long[part]));
  return { done: Math.round(sum(parts.slice(0, parts.indexOf(part))) + each[part] * Math.min(1, inside)), of: Math.round(sum(parts)) };
}

const DAYS = 10;
/** Bounces, length and goals of some days, one question or two for each. The rows of a day are added up in the end. */
async function visitsOf(key: string, at: Reading, cursor: Cursor): Promise<Read> {
  const wanted = each(at.days), some: string[] = [], { first } = span(at.days);
  for (let day = cursor.day!; day >= first && some.length < DAYS; day = moveDay(day, -1)) if (wanted.has(day)) some.push(day);
  hasRoom(at, some.length * (cursor.long.goals ? 2 : 1));
  const heard = await together(some, async (day): Promise<Line[]> => {
    const over = within({ first: day, last: day }, at.timezone), visits = await askDatafast(key, "/analytics/overview", { ...over, fields: "sessions,bounce_rate,avg_session_duration" }, at), goals = cursor.long.goals ? await askDatafast(key, "/analytics/goals", { ...over, limit: MOST }, at) : null;
    const { sessions, bounce_rate, avg_session_duration } = listIn(visits.data)[0] ?? {}, n = countOf(sessions);
    return [{ day, kind: "all", bounces: Math.min(n, Math.round(n * (Number(bounce_rate) || 0) / 100)), seconds: Math.round(n * Math.max(0, Number(avg_session_duration) || 0)) }, ...listIn(goals?.data).map((goal): Line => ({ day, kind: "event", value: typeof goal?.goal === "string" ? goal.goal : null, visitors: countOf(goal?.visitors), events: countOf(goal?.completions) }))];
  }, at.until);
  // Days that nobody wants are passed over, and there may be nothing but such days left.
  const day = heard.length < some.length || some.length === DAYS ? moveDay(some[heard.length - 1], -1) : moveDay(first, -1), ended = day < first, next: Cursor = ended ? listCursor(cursor, ORDER[0], at) : { ...cursor, day };
  return { lines: heard.flat(), cursor: next, ...far(next, at), whole: ended ? first : moveDay(day, 1) };
}
const listCursor = ({ long, visits }: Cursor, part: List, { days }: Reading): Cursor => ({ part, at: 0, long, visits, over: span(days) });

/** Two in a hundred more than there were is what happens when a list changes while it is read. */
const isTooMany = ({ part, sum = 0, visits }: Cursor) => !isSeen(part as List) && sum > visits * 1.02 + 5;
/** A step of a list, or the end of it: what has to be said about it, and that it is of no use when its visits come to more than there were. */
function listed(cursor: Cursor, at: Reading, lines: Line[], ended: boolean): Read {
  const list = cursor.part as List, wrong = isTooMany(cursor), whole = span(at.days).first;
  if (!ended && !wrong) return { lines, cursor, ...far(cursor, at), whole, open: [list] };
  const after = ORDER[ORDER.indexOf(list) + 1], next = after && listCursor(cursor, after, at), odd = cursor.odd ?? 0, n = (value: number) => value.toLocaleString("en");
  return {
    lines: wrong ? [] : lines, ...(next ? { cursor: next, ...far(next, at) } : { done: 1, of: 1 }), whole, ...(wrong ? { drop: [list] } : {}),
    notes: wrong ? [`The ${TITLES[list]} of DataFast came to ${n(cursor.sum!)} visits, and there were only ${n(cursor.visits)}. So that list is left out.`] : [
      ...(odd ? [`DataFast could not be asked about ${n(odd)} of its ${TITLES[list]}, so ${odd === 1 ? "it stands" : "they stand"} under "(others)".`] : []),
      ...(cursor.long[list] > VALUES[list] ? [`Of ${n(cursor.long[list])} ${TITLES[list]} the ${VALUES[list]} largest ones came in, and the others stand together.`] : []),
    ],
  };
}

const AT_ONCE = 12;
/** So many series one step may ask for. It has to be less than a minute allows, or a step would never come to its end. */
const batchFor = (at: Reading) => Math.min(AT_ONCE, Math.max(1, Math.floor((rateOf(at)?.most ?? 60) * .6 / pagesFor(at.days))));
/** Some values of a list, each with a series of its own. */
async function listOf(key: string, at: Reading, cursor: Cursor): Promise<Read> {
  const list = cursor.part as List, { filter } = LISTS[list], values = cursor.long[list] ? await valuesOf(key, at, list, cursor.over!) : [], some = values.slice(cursor.at!, cursor.at! + batchFor(at));
  hasRoom(at, some.length * pagesFor(at.days));
  let sum = cursor.sum ?? 0, odd = cursor.odd ?? 0;
  const heard = await together(some, async (value): Promise<Line[]> => {
    const word = wordFor(list, value), found = word && await series(key, at, { [`filter_${filter}`]: word });
    if (!found) { if (value) odd++; return []; }
    return [...found].map(([day, three]) => { sum += three[1]; return isSeen(list) ? { day, kind: list, value: value as string, visitors: three[0] } : lineFor(day, list, three, { value: value as string }); });
  }, at.until), next: Cursor = { ...cursor, at: cursor.at! + heard.length, sum, odd };
  return listed(next, at, heard.flat(), next.at! >= values.length);
}

/** Several referrers, as long as the questions last. */
async function sourcesOf(key: string, at: Reading, cursor: Cursor): Promise<Read> {
  const values = cursor.long.source ? await valuesOf(key, at, "source", cursor.over!) : [], lines: Line[] = [];
  let next = cursor;
  for (let asked = 0; asked < 2 * AT_ONCE && next.at! < values.length && !isTooMany(next) && (!asked || performance.now() < (at.until ?? Infinity));) {
    let one: Awaited<ReturnType<typeof sourceOf>>;
    // What is there already is stored before it waits, or it would be asked for again and again.
    try { one = await sourceOf(key, at, next, values[next.at!]); } catch (error) { if (next !== cursor && isPause(error)) break; throw error; }
    lines.push(...one.lines); next = one.cursor; asked += one.asked;
  }
  return listed(next, at, lines, next.at! >= values.length);
}
/**
 * One referrer with the campaigns that came through it. A series for a campaign also has everybody whose link said more than that,
 * and the series of the referrer has them all. So what is larger is counted without what lies within it, and what is left in the
 * end came without a tag. The series wait in the cursor until all of them are there.
 */
async function sourceOf(key: string, at: Reading, cursor: Cursor, value: unknown): Promise<{ lines: Line[]; cursor: Cursor; asked: number }> {
  const word = wordFor("source", value), pages = pagesFor(at.days), done = (more: Partial<Cursor> = {}): Cursor => ({ ...cursor, campaign: undefined, kept: undefined, at: cursor.at! + 1, ...more }), odd = () => done({ odd: (cursor.odd ?? 0) + (value ? 1 : 0) });
  if (!word) return { lines: [], cursor: odd(), asked: 0 };
  hasRoom(at, 1 + pages);
  const said = cursor.long.campaigns ? await askDatafast(key, "/analytics/campaigns", { ...within(cursor.over!, at.timezone), filter_referrer: word, limit: CAMPAIGNS }, at, { doubtful: true }) : null;
  // One with a tag that cannot be asked for counts as sent by the referrer alone.
  const campaigns = listIn(said?.data).map(one => ({ tags: tagsOf(one?.campaign), n: countOf(one?.visitors) })).filter(({ tags }) => Object.keys(tags).length && Object.values(tags).every(tag => wordFor("source", tag) === tag)).map(one => ({ ...one, text: JSON.stringify(one.tags) })).sort((a, b) => b.n - a.n || (a.text < b.text ? -1 : 1)).map(({ tags }) => tags);
  const place = cursor.campaign ?? 0, now = campaigns.slice(place, place + batchFor(at)), kept: Kept = cursor.kept ?? [];
  hasRoom(at, (now.length + 1) * pages);
  const heard = await together(now.map((tags, i) => [place + i, tags] as const), async ([i, tags]): Promise<Kept[number]> => {
    const found = await series(key, at, { filter_referrer: word, ...Object.fromEntries(Object.entries(tags).map(([tag, value]) => [`filter_${tag}`, value])) });
    return [i, [...found ?? []].map(([day, three]) => [day, ...three])];
  }, at.until), more: Kept = [...kept, ...heard], asked = 1 + heard.length * pages;
  if (place + heard.length < campaigns.length && more.reduce((sum, [, days]) => sum + days.length, 0) < KEPT) return { lines: [], cursor: { ...cursor, campaign: place + heard.length, kept: more }, asked };
  const all = await series(key, at, { filter_referrer: word });
  if (!all) return { lines: [], cursor: odd(), asked: asked + 1 };
  const own: { tags: Tags; days: Series }[] = [], lines: Line[] = [], visits = (days: Iterable<Three>) => [...days].reduce((sum, [, n]) => sum + n, 0), there = visits(all.values()), alone = { value: value as string };
  // Whoever has the most tags has nobody within it, so it comes first.
  for (const [i, days] of more.filter(([i]) => campaigns[i]).sort(([a], [b]) => Object.keys(campaigns[b]).length - Object.keys(campaigns[a]).length)) {
    const tags = campaigns[i], inside = own.filter(other => isWithin(other.tags, tags)), mine: Series = new Map();
    for (const [day, ...three] of days) { const left = less(three, inside.map(other => other.days.get(day))); if (left) { mine.set(day, left); lines.push(lineFor(day, "source", left, { ...alone, ...tagLine(tags) })); } }
    own.push({ tags, days: mine });
  }
  // Campaigns with more visits than their referrer say that a tag means something else over there than here.
  if (own.reduce((sum, { days }) => sum + visits(days.values()), 0) > there * 1.02 + 5) { own.length = 0; lines.length = 0; }
  for (const [day, three] of all) { const left = less(three, own.map(({ days }) => days.get(day))); if (left) lines.push(lineFor(day, "source", left, alone)); }
  return { lines, cursor: done({ sum: (cursor.sum ?? 0) + there }), asked: asked + pages };
}

const next: Reader["next"] = async (key, at) => {
  const cursor = at.cursor as Cursor | null;
  if (!at.days.length) return { lines: [], done: 1, of: 1 };
  if (!cursor) return begin(key, at);
  return cursor.part === "lengths" ? lengthsOf(key, at, cursor) : cursor.part === "visits" ? visitsOf(key, at, cursor) : cursor.part === "source" ? sourcesOf(key, at, cursor) : listOf(key, at, cursor);
};

/** The domain that a key is about. */
async function domainOf(key: string, at: Asking): Promise<string> {
  const { data } = await askDatafast(key, "/analytics/metadata", {}, at), domain = String((listIn(data)[0] ?? data)?.domain ?? "").trim().toLowerCase();
  return /^[\w.-]{1,100}$/.test(domain) ? domain : "";
}
const markFor = (domain: string) => `datafast.${domain}`;
const markOf: Reader["markOf"] = async (key, at) => markFor(await domainOf(key, at));

/** Long before DataFast began, because its customers can have brought their history there as well. */
export const FIRST = "2015-01-01";
async function look(key: string, at: Asking): Promise<Look> {
  const yesterday = moveDay(isoDate(at.now, at.timezone), -1), domain = await domainOf(key, at), nothing = () => new Error("There is nothing at DataFast yet for this website.");
  // By months first, because nobody knows when it began, and a day takes a row of the answer.
  const said = await askDatafast(key, "/analytics/timeseries", { fields: "visitors", interval: "month", ...within({ first: FIRST, last: yesterday }, at.timezone), limit: MOST }, at), months = listIn(said.data).filter(row => countOf(row?.visitors)).flatMap(row => dayOf(row.timestamp, at.timezone) ?? []).sort();
  if (!months.length) throw nothing();
  const days = (await series(key, { ...at, days: [[[months[0], yesterday].sort()[0], yesterday]] }))!, all = [...days.keys()].sort();
  if (!all.length) throw nothing();
  const over = { first: all[0], last: all.at(-1)! }, long = await lengths(key, at, over) as Lengths, few = (list: List, n: number) => Math.min(VALUES[list], long[list], n);
  const month = span(shared([[over.first, over.last]], [[moveDay(over.last, -29), over.last]])), people = countOf(listIn((await askDatafast(key, "/analytics/overview", { ...within(month, at.timezone), fields: "visitors" }, at)).data)[0]?.visitors), sum = [...days].reduce((sum, [day, [visitors]]) => (day >= month.first ? sum + visitors : sum), 0);
  // The first few of each list have come with its length.
  const largest = (list: "source" | "page") => {
    const sums = largestOf(), { field } = LISTS[list];
    sums.add(listIn(at.memory.get(`first ${list}`)).flatMap(row => tidy({ day: over.last, kind: list, value: typeof row?.[field] === "string" ? row[field] : null, visitors: countOf(row?.visitors) }) ?? []));
    return sums.few();
  };
  return lookOf([...days].map(([day, [visitors, visits, pageviews]]): DayLook => [day, visitors, visits, pageviews, 1 + ORDER.reduce((rows, list) => rows + few(list, isSeen(list) ? pageviews : visits), 0) + Math.min(long.goals, visits)]), {
    lists: ["all", ...ORDER.filter(list => long[list]), ...(long.goals ? ["event" as const] : [])], crowded: {}, bad: 0, problems: [], largest: { source: largest("source"), page: largest("page") }, without: 0, about: true, mark: markFor(domain), name: domain, timezone: at.timezone,
    minutes: Math.ceil(Object.values(questions(long, [[over.first, over.last]])).reduce((sum, n) => sum + n, 0) / 55),
    notes: people && people < sum ? [`DataFast says ${people.toLocaleString("en")} visitors for the last ${month.first === over.first ? "days" : "30 days"} that it has. The sum of its days is ${sum.toLocaleString("en")}, and that is how we count.`] : [],
  });
}

/** The websites of an account, for a key that is good for all of them. It needs the permission `websites:read`. */
async function choices(secret: string, at: Asking): Promise<Choice[]> {
  if (!forAccount((JSON.parse(secret) as Key).key)) return [];
  const said = await askDatafast(secret, "/admin/websites", {}, at, { right: "websites:read" });
  return listIn(said.data).flatMap(one => { const id = String(one?._id ?? one?.id ?? ""); return /^[\w-]{6,64}$/.test(id) ? [{ id, name: String(one.domain ?? one.name ?? id).slice(0, 100) }] : []; });
}

export const datafast: Reader = { keyOf, isOpen: key => { const { key: text, website }: Key = JSON.parse(key); return forAccount(text) && !website; }, choices, markOf, look, next };
