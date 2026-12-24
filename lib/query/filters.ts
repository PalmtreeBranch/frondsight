import type { Params } from "../core/db.ts";
import { countryCalled } from "../format.ts";
import { CHANNELS } from "../ingest/channel.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { hostOf, scrubPath } from "../ingest/privacy.ts";
import { tidyTag } from "../links.ts";
import { startOf } from "../names.ts";
import { fromProvider } from "../payments/names.ts";
import { serviceNamed, serviceSql, sourceSql } from "../services.ts";
import { aboutCustomers, aboutMoney, maybeMoney } from "./meaning.ts";
import { accountKeysSql, personSql, reachedSql, visitCountsSql } from "./people.ts";

/**
 * What every report can be narrowed by, and the one place that says what that means.
 *
 * How to use it. A page calls `narrowed()` of `lib/page.ts`, and a report for programs `narrowedBy()` of `lib/reports/args.ts`.
 * Both give the filters that can be followed (`filtersFor`), with a reason for each that cannot, and look up once whom a filter
 * about people lets through (`whom`). Hand those filters to every question. Its condition comes from one of these, by what it reads:
 *
 *   sessionWhere    the visits of a period
 *   eventsIn        the events of a period. It brings along what it needs beside them, see `eventSql`.
 *   accountsWhere   accounts
 *   userSql         users, by their account or else by their first visit
 *   linkedSql       what belongs to an account, such as a subscription
 *   peopleTests     what says who it was and nothing of a visit. Money and leads take the visit with the credit, see `attribution.ts`.
 *
 * A filter means the same in all of them:
 *
 *   Where from, pages, place, device, event   the visit itself. For an event without a visit and for an account, the visit that
 *                                             brought the account, as far as the account took it along.
 *   reached, visits, account:<property>       the person, whichever visit it is: see `personSql`.
 *
 * What a row cannot know passes only a filter that leaves something out. So "is Sweden" and "is not Sweden" are everything.
 */

/** The visit carried no such value, for example no campaign. */
export const NONE = "(none)";

/** The groups of the menu, in the order in which they are offered. */
export const GROUPS = { from: "Where from", pages: "Pages", place: "Place", device: "Device", did: "What they did", account: "Customers" } as const;
export type Group = keyof typeof GROUPS;

/** Dimensions of a visit that a report can be narrowed by. The keys are also the URL parameters. A service has no column of its own, see `columnOf`. */
export const DIMENSIONS = {
  channel: { label: "Channel", column: "channel", group: "from" },
  service: { label: "Service", column: null, group: "from" },
  referrer: { label: "Referring site", column: "referrer_host", group: "from" },
  utm_source: { label: "Campaign source", column: "utm_source", group: "from" },
  utm_medium: { label: "Campaign medium", column: "utm_medium", group: "from" },
  utm_campaign: { label: "Campaign", column: "utm_campaign", group: "from" },
  utm_content: { label: "Ad or link", column: "utm_content", group: "from" },
  utm_term: { label: "Search term", column: "utm_term", group: "from" },
  entry: { label: "First page", column: "entry_path", group: "pages" },
  exit: { label: "Last page", column: "exit_path", group: "pages" },
  host: { label: "Host", column: "hostname", group: "pages" },
  country: { label: "Country", column: "country", group: "place" },
  region: { label: "Region", column: "region", group: "place" },
  city: { label: "City", column: "city", group: "place" },
  device: { label: "Device", column: "device", group: "device" },
  browser: { label: "Browser", column: "browser", group: "device" },
  os: { label: "System", column: "os", group: "device" },
} as const satisfies Record<string, { label: string; column: string | null; group: Group }>;
export type Dimension = keyof typeof DIMENSIONS;

/** What can be asked besides, about something in the visit or about the person. */
const MORE = {
  page: { label: "Page seen", group: "pages" }, event: { label: "Event in the visit", group: "did" }, reached: { label: "Reached on any day", group: "did" }, visits: { label: "Number of visits", group: "did" },
} as const satisfies Record<string, { label: string; group: Group }>;
/** A property of the account, such as "account:plan". */
export type PropKey = `account:${string}`;
export type FilterKey = Dimension | keyof typeof MORE | PropKey;
/** Every field but the properties of accounts, which are different on every site. */
export const FILTER_KEYS = [...Object.keys(DIMENSIONS), ...Object.keys(MORE)] as Exclude<FilterKey, PropKey>[];
export const isDimension = (key: string): key is Dimension => Object.hasOwn(DIMENSIONS, key);
/** The name of the property that a filter is about, and null for every other filter. */
export const propOf = (key: string): string | null => (key.startsWith("account:") ? key.slice(8) : null);
const wordOf = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** `noun` is what the site calls an account. */
export const filterLabel = (key: FilterKey, noun = "account"): string => (isDimension(key) ? DIMENSIONS[key].label : propOf(key) !== null ? `${wordOf(noun)}: ${propOf(key)}` : MORE[key as keyof typeof MORE].label);
export const groupOf = (key: FilterKey): Group => (isDimension(key) ? DIMENSIONS[key].group : propOf(key) !== null ? "account" : MORE[key as keyof typeof MORE].group);

/** How a filter compares. It stands behind the name, as in "channel.not", and a name alone means that the value is the same. */
export const TESTS = { is: "is", not: "is not", has: "contains", hasnt: "does not contain", least: "is at least", most: "is at most" } as const;
export type Test = keyof typeof TESTS;
/** The ways to compare that make sense for a field. */
export const testsFor = (key: FilterKey): readonly Test[] => (key === "visits" ? ["is", "not", "least", "most"] : key === "reached" ? ["is", "not"] : ["is", "not", "has", "hasnt"]);
type Named = FilterKey | `${FilterKey}.${Test}`;
export type FilterName = Named | `~${Named}`;
/**
 * What a report is narrowed by. An address, a question over the API and this all write it the same way, for example
 * {"channel": "Email", "page.has": ["/blog", "/docs"]}. A visit has to pass every filter, with any one of its values.
 *
 * The filters of a segment stand beside the others, each with this sign before its name, so that both have to fit: a segment
 * of Swedes with Norway on top is nobody. No address and no question can write such a name, see `filtersFor`.
 */
export type Filters = { [name in FilterName]?: string | string[] };
const OF_SEGMENT = "~";
export interface FilterTest { name: FilterName; key: FilterKey; test: Test; values: string[]; /** It came with a segment. */ segment?: true }

/** A property can itself be called "plan.not". Then a filter that wants the value says so: "account:plan.not.is". */
const PROP = /^(account:.+?)(?:\.(is|not|has|hasnt))?$/s;
export const filterName = (key: FilterKey, test: Test = "is"): FilterName => (test === "is" && !(propOf(key) !== null && PROP.exec(key)?.[2]) ? key : `${key}.${test}`);
const NAMES = FILTER_KEYS.flatMap(key => testsFor(key).map(test => ({ name: filterName(key, test), key: key as FilterKey, test })));
/** All names but those for the properties of accounts. */
export const FILTER_NAMES: FilterName[] = NAMES.map(({ name }) => name);
const BY_NAME = new Map<string, Omit<FilterTest, "values">>(NAMES.map(item => [item.name, item]));
/** What a name asks and how, and undefined for what is no filter. */
export function parseName(name: string): Omit<FilterTest, "values"> | undefined {
  const known = BY_NAME.get(name), prop = known || name.length > 120 ? null : PROP.exec(name);
  if (!prop) return known;
  const key = prop[1] as PropKey, test = (prop[2] ?? "is") as Test;
  return { name: filterName(key, test), key, test };
}
export const isFilterName = (name: string): name is FilterName => parseName(name) !== undefined;

/** So many filters at once, so many values in each, so many signs in a value, and so many in the name of a segment. */
export const MOST_FILTERS = 10, MOST_VALUES = 50, MOST_SIGNS = 300, SEGMENT_NAME = 60;
const MOST_VISITS = 1_000;
const place = (key: FilterKey) => { const at = (FILTER_KEYS as FilterKey[]).indexOf(key); return at < 0 ? FILTER_KEYS.length : at; };

/** Names that nobody but us gives, so another spelling of one means the same. */
const SPELLED: Partial<Record<FilterKey, readonly string[]>> = {
  channel: CHANNELS, device: ["Desktop", "Mobile", "Tablet"], browser: ["Chrome", "Safari", "Firefox", "Edge", "Opera", "Samsung Internet", "Facebook app", "Instagram app", "Other"], os: ["macOS", "Windows", "iOS", "Android", "Linux", "ChromeOS", "Other"],
};
/** A value as visits hold it, from what somebody wrote into an address or a question: "sweden" is SE, "direct" is Direct, and a whole address is its page. What a list shows comes back as it is. */
function stored(key: FilterKey, value: string): string {
  const text = value.trim();
  if (key === "service") return serviceNamed(value);
  if (key.startsWith("utm_")) return tidyTag(value);
  if (key === "country") return countryCalled(text) ?? value;
  if (key === "region" || key === "city") return value.replace(/^[a-z]{2}(?=:)/, code => code.toUpperCase());
  if (key === "host" || key === "referrer") return hostOf(text.includes("://") ? text : `https://${text}`) ?? value;
  if (key === "page" || key === "entry" || key === "exit") {
    if (/^https?:\/\//i.test(text)) return scrubPath(text);
    // These signs, and a blank at the end, belong to a page that holds them. Read as an address they would be lost, and a page of the longest length can end in a slash.
    const page = value.startsWith("/") ? value : `/${text}`;
    return page.length >= MOST_SIGNS || /[?#%\\\t\n\r]|\s$/.test(page) ? page : scrubPath(page);
  }
  return SPELLED[key]?.find(name => name.toLowerCase() === text.toLowerCase()) ?? value;
}
/** Brings a value into the form in which it is compared, or gives undefined for one that nothing can be compared with. */
export function cleanValue({ key, test }: Pick<FilterTest, "key" | "test">, given: unknown): string | undefined {
  // A question over the API can write a number or a yes as what it is.
  if (typeof given !== "string" && typeof given !== "number" && typeof given !== "boolean") return undefined;
  // No text in the database can hold a sign without a number or half a letter, so nothing would be found and nothing could be asked or kept.
  const value = startOf(String(given).replaceAll("\0", ""), MOST_SIGNS).toWellFormed(), whole = test === "is" || test === "not";
  if (!value.trim()) return undefined;
  if (key === "visits") { const count = Number(value.trim()); return Number.isInteger(count) && count >= 1 && count <= MOST_VISITS ? String(count) : undefined; }
  if (typeof given !== "string" && propOf(key) === null) return undefined;
  return !whole || value === NONE ? value : stored(key, value);
}

/** Every filter that an address or a question names, whoever asks and whether it can be followed or not. `ours` are filters that were read before, where those of a segment stand beside the others. */
function readAll(input: URLSearchParams | Record<string, unknown>, ours = false): FilterTest[] {
  const found = new Map<string, FilterTest>(), address = input instanceof URLSearchParams;
  for (const name of address ? new Set(input.keys()) : Object.keys(input)) {
    const segment = ours && name.startsWith(OF_SEGMENT), known = parseName(segment ? name.slice(1) : name), given = address ? input.getAll(name) : input[name];
    if (!known) continue;
    const own = segment ? inSegment(known.name) : known.name, values = [...new Set([found.get(own)?.values ?? [], given].flat().flatMap(value => cleanValue(known, value) ?? []))].slice(0, known.test === "least" || known.test === "most" ? 1 : MOST_VALUES);
    if (values.length) found.set(own, { ...known, name: own, values, ...(segment ? { segment } : {}) });
  }
  return [...found.values()].sort((a, b) => Number(!!a.segment) - Number(!!b.segment) || place(a.key) - place(b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || testsFor(a.key).indexOf(a.test) - testsFor(b.key).indexOf(b.test));
}
const inSegment = (name: FilterName): FilterName => (name.startsWith(OF_SEGMENT) ? name : `${OF_SEGMENT}${name as Named}`);
export const filtersOfTests = (tests: Pick<FilterTest, "name" | "values">[]): Filters => Object.fromEntries(tests.map(({ name, values }) => [name, values.length > 1 ? values : values[0]]));
/** The filters one by one, in the order in which they are offered, and after them those of the segment. */
export const testsOf = (filters: Filters | URLSearchParams): FilterTest[] => readAll(filters, !(filters instanceof URLSearchParams));

/** Whether a filter says something about customers, which not everybody may ask. What events are called and how often they came is no secret. */
const isPrivate = ({ key, test, values }: FilterTest) => propOf(key) !== null || (key === "reached" && values.some(aboutCustomers)) || (key === "event" && values.some(test === "is" || test === "not" ? aboutMoney : maybeMoney));
/** Whoever does not say who is asking gets none of the filters about customers. */
export const readFilters = (input: URLSearchParams | Record<string, unknown>, viewer?: { accounts: boolean }): Filters => filtersOfTests(readAll(input).filter(test => viewer?.accounts || !isPrivate(test)).slice(0, MOST_FILTERS));

/**
 * What a report is made of, which decides what it can be asked: whole visits, money and customers with the visit that gets the
 * credit, visits that are shown one by one, events with those of a server among them, the way through a funnel, which goes by the
 * visit of its first step, or accounts, which keep a little of the visit that brought them.
 */
export type Subject = "visits" | "money" | "single" | "events" | "funnels" | "accounts" | "search";
const DEEP: FilterKey[] = ["exit", "page", "event", "city"], GOOGLES: FilterKey[] = ["page", "entry", "country", "device", "channel", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const KEEPS = "An account keeps its source, its first page, country, region and device. It does not keep its other pages and the city.";
/** Why a report cannot follow a filter, or null when it can. */
export function whyNot(subject: Subject, { key, test }: Pick<FilterTest, "key" | "test">): string | null {
  if (subject === "accounts" && DEEP.includes(key)) return KEEPS;
  if (subject === "search" && !GOOGLES.includes(key)) return "Google tells the page, the country and the device of a search, and nothing else.";
  if (subject === "single" && test !== "is" && (key === "region" || key === "city")) return "Where visits are shown one by one, a region or a city can be chosen, but not left out or searched.";
  return null;
}
/** What to know about a filter that is followed as far as it goes, or null. */
export const onlyPart = (subject: Subject, key: FilterKey): string | null => (DEEP.includes(key) ? PART[subject] ?? null : null);
const PART: Partial<Record<Subject, string>> = {
  money: "Customers and revenue are counted only where the visit is still stored.",
  events: "Only events that belong to a visit are counted. What your server sends without one is left out.",
  funnels: "Only people whose first step belongs to a visit are counted. What your server sends without one is left out.",
};
export const NO_RIGHT = "Only people who may see customers can use this.", TOO_MANY = "Ten filters are the most. Take one away first.";

export interface Said { name: FilterName; key: FilterKey; why: string; /** It is a filter of the segment. */ segment?: true }
/** The filters that a report follows. `left` are those it does not, each with the reason, and its numbers are those without them. `part` are those with something to know. */
export interface Asked { filters: Filters; left: Said[]; part: Said[]; /** One of those that are left would need the right to see customers. */ noRight: boolean }
/** Reads an address or a question. `segment` are the filters of the segment that it names, see `lib/segments.ts`. */
export const filtersFor = (subject: Subject, viewer: { accounts: boolean }, input: URLSearchParams | Record<string, unknown>, segment: Filters = {}): Asked => follow(subject, viewer, [...readAll(input), ...readAll(segment).map(item => ({ ...item, name: inSegment(item.name), segment: true as const }))]);
/** The same for filters that were read before, when a page is also made of something else. */
export const alsoFor = (subject: Subject, viewer: { accounts: boolean }, filters: Filters): Asked => follow(subject, viewer, testsOf(filters));
function follow(subject: Subject, viewer: { accounts: boolean }, tests: FilterTest[]): Asked {
  const kept: FilterTest[] = [], left: Said[] = [], part: Said[] = [];
  let noRight = false;
  for (const test of tests) {
    const { name, key, segment } = test, barred = !viewer.accounts && isPrivate(test), why = barred ? NO_RIGHT : whyNot(subject, test) ?? (kept.filter(item => item.segment === segment).length >= MOST_FILTERS ? TOO_MANY : null), know = onlyPart(subject, key), said = { name, key, ...(segment ? { segment } : {}) };
    noRight ||= barred;
    if (why) left.push({ ...said, why }); else { kept.push(test); if (know) part.push({ ...said, why: know }); }
  }
  return { filters: filtersOfTests(kept), left, part, noRight };
}
/** Whether some filters say something about customers, so that not everybody may use a segment that is made of them. */
export const areAboutCustomers = (filters: Filters): boolean => testsOf(filters).some(isPrivate);
/** The filters as they stand in a segment: what an address or a question says, cleaned, and nothing that is no filter. */
export const ofSegment = (input: URLSearchParams | Record<string, unknown>): Filters => filtersOfTests(readAll(input));

/** Whether two lists of values of a field can be compared by their letters alone: a visit has one of them, and nothing else is written another way. It has several pages and events, a page can end in a star, a place can be named without where it lies, and a campaign by its number. */
const plainly = (key: FilterKey, values: string[]) => key === "visits" || propOf(key) !== null || (isDimension(key) && key !== "entry" && key !== "exit" && (key !== "region" && key !== "city" || values.every(value => value === NONE || value.includes(":"))) && (key !== "utm_campaign" || !values.some(value => /^\d{7,}/.test(value))));
/** One set of filters that lets through whoever passes both, for a segment that is made of another one with more on top. Not everything can be written as one: "seen /a" and "seen /b" are two filters of one name. Then `why` says what is in the way. */
export function together(segment: Filters, above: Filters, called: (key: FilterKey) => string): { filters: Filters; why: null } | { filters: null; why: string } {
  const all = new Map(readAll(segment).map(item => [item.name, item]));
  for (const item of readAll(above)) {
    const { name, key, test } = item, there = all.get(name);
    if (!there || [...there.values].sort().join("\n") === [...item.values].sort().join("\n")) { all.set(name, item); continue; }
    const values = test === "not" || test === "hasnt" ? [...new Set([...there.values, ...item.values])] : test === "least" || test === "most" ? [String(Math[test === "least" ? "max" : "min"](Number(there.values[0]), Number(item.values[0])))]
      : test === "is" && plainly(key, [...there.values, ...item.values]) ? there.values.filter(value => item.values.includes(value)) : [];
    if (!values.length || values.length > MOST_VALUES) return { filters: null, why: `“${called(key)}” is in the segment and on top of it, and the two do not make one filter. Take one of them away first.` };
    all.set(name, { ...item, values });
  }
  return all.size > MOST_FILTERS ? { filters: null, why: TOO_MANY } : { filters: filtersOfTests([...all.values()]), why: null };
}

/** Something somebody did. A renewal that a payment provider collects by itself says nothing about whether the product is used. */
export const isActivity = (alias: string) => `not ${fromProvider(alias)} and ${alias}.name not in ('${LIFECYCLE.join("', '")}')`;
/** Accounts marked "exclude from reports" (your own, demos, tests) are left out of every number. */
export const notExcluded = (alias: string) => `not exists (select 1 from frondsight.accounts x where x.site_id = ${alias}.site_id and x.id = ${alias}.account_id and x.excluded)`;

/**
 * For the events in visits that began at `from` or later. Nothing in a visit is older than the visit, so everything before can
 * stay unread. Only a lead can bring an older time of its own.
 */
export const eventsSince = (alias: string, from: string, leads: boolean) => (leads ? `(${alias}.ts >= ${from} or ${alias}.name = 'lead')` : `${alias}.ts >= ${from}`);
/** Somebody pays or signs up, and the word of it comes a moment after the last page. */
export const LATE = "1 minute";
/**
 * What a server, a database or a payment provider told of the account while a visit went on. They know nothing of visits, but it
 * belongs to this one. What another person of the same account did is not part of it. Most visits have no account, and saying so
 * keeps Postgres from looking for the events of nobody a million times.
 */
export const meanwhile = (event: string, visit: string) => `${event}.site_id = ${visit}.site_id and ${visit}.account_id is not null and ${event}.account_id = ${visit}.account_id and ${event}.session_id is null and ${event}.ts >= ${visit}.started_at and ${event}.ts <= ${visit}.last_at + interval '${LATE}'
  and (${event}.user_id is null or ${visit}.user_id is null or ${event}.user_id = ${visit}.user_id)`;

/** What a table says about where somebody came from. A visit says everything. An account and a lead took along what is in here, and a cost knows what it was for. */
export type Kind = "visit" | "account" | "lead" | "cost";
const FROM = { channel: "channel", referrer: "referrer_host", utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_content: "utm_content", utm_term: "utm_term", entry: "landing_path" };
const COLUMNS: Record<Exclude<Kind, "visit">, Partial<Record<Dimension, string>>> = {
  lead: FROM, cost: { channel: "channel", utm_source: "utm_source", utm_campaign: "utm_campaign" },
  account: { ...FROM, host: "hostname", country: "country", region: "region", device: "device", browser: "browser", os: "os" },
};
/** The plain column, without what `columnOf` makes of it. Null for what the table does not have. */
const named = (key: Dimension, kind: Kind): string | null => (kind === "visit" ? DIMENSIONS[key].column : COLUMNS[kind][key] ?? null);
/**
 * What a row called `alias` says about a dimension, or null when it cannot say anything. The same region or city stands in many
 * countries, so both are written with where they lie: "SE:Stockholm", and for a city with its region, which can be empty:
 * "US:Illinois:Springfield".
 */
export function fieldOf(params: Params, key: Dimension, alias: string, kind: Kind): string | null {
  if (key === "service") return serviceSql(params, kind === "cost" ? `${alias}.utm_source` : sourceSql(alias));
  const column = named(key, kind);
  return column === null ? null : key === "region" ? `(${alias}.country || ':' || ${alias}.region)` : key === "city" ? `(${alias}.country || ':' || coalesce(${alias}.region, '') || ':' || ${alias}.city)` : `${alias}.${column}`;
}
/** The same for a visit, which can say everything. */
export const columnOf = (params: Params, key: Dimension, alias: string): string => fieldOf(params, key, alias, "visit")!;
/** The parts of such a name. No name of a region or a city holds a colon. */
export function placeIn(key: "region" | "city", value: string): { country: string; region: string | null; city: string | null } { const [country, region = "", city = ""] = value.split(":"); return { country, region: region || null, city: key === "city" ? city : null }; }

/** What stands in the text itself and does not mean "anything" there. */
const literal = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const PATHS: FilterKey[] = ["page", "entry", "exit"];
const leaves = (test: Test) => test === "not" || test === "hasnt";
const plain = (test: Test): Test => (test === "not" ? "is" : test === "hasnt" ? "has" : test);
const anyOf = (params: Params, column: string, values: string[]) => (values.length > 1 ? `${column} = any(${params.add(values)}::text[])` : `${column} = ${params.add(values[0])}`);

/**
 * Whether a column passes a filter. Without a value it passes only the filters that say what must not be there. The same holds
 * for a `column` that is null, because the table has none that could be compared. `*` at the end of a page is every page below it.
 */
export function passes(params: Params, column: string | null, { key, test, values }: Pick<FilterTest, "key" | "test" | "values">): string {
  if (leaves(test)) return column === null ? "true" : `(${passes(params, column, { key, test: plain(test), values })}) is not true`;
  if (column === null) return "false";
  if (test === "has") return `${column} ilike any(${params.add(values.map(value => `%${literal(value)}%`))}::text[])`;
  const exact: string[] = [], below: string[] = [], parts: string[] = [];
  for (const value of values) {
    if (value === NONE) parts.push(`${column} is null`);
    else if (PATHS.includes(key) && value.endsWith("*")) { const start = value.slice(0, -1); below.push(`${literal(start)}%`); if (/.\/$/.test(start)) exact.push(start.slice(0, -1)); }
    else exact.push(value);
  }
  if (exact.length) parts.push(anyOf(params, column, exact));
  if (below.length) parts.push(`${column} like any(${params.add(below)}::text[])`);
  return parts.length > 1 ? `(${parts.join(" or ")})` : parts[0];
}

/** Whether a row passes a filter about a dimension, by what its table knows. */
export function rowPasses(params: Params, alias: string, item: FilterTest & { key: Dimension }, kind: Kind): string {
  const { key, test, values } = item;
  if (key !== "service" && named(key, kind) === null) return passes(params, null, item);
  if (leaves(test)) return `(${rowPasses(params, alias, { ...item, test: plain(test) }, kind)}) is not true`;
  if (key === "region" || key === "city") {
    // Part of a name is looked for in the name, and not in the letters of the country before it.
    if (test === "has") return passes(params, `${alias}.${key}`, item);
    // A name alone means every place that is called so.
    const alone = values.filter(value => !value.includes(":") && value !== NONE), whole = values.filter(value => !alone.includes(value));
    const parts = [...(alone.length ? [`lower(${alias}.${key}) = any(${params.add(alone.map(value => value.toLowerCase()))}::text[])`] : []), ...(whole.length ? [passes(params, fieldOf(params, key, alias, kind), { ...item, values: whole })] : [])];
    return parts.length > 1 ? `(${parts.join(" or ")})` : parts[0];
  }
  const field = fieldOf(params, key, alias, kind);
  // A campaign goes by its number until somebody gives it a name, and whoever kept a link with the number still means that campaign.
  const numbers = key === "utm_campaign" && test === "is" ? values.filter(value => /^\d+$/.test(value)) : [];
  return numbers.length ? `(${passes(params, field, item)} or ${anyOf(params, `${alias}.campaign_id`, numbers)})` : passes(params, field, item);
}

/** The parameter that holds the site, added when it is first needed, because Postgres refuses one that stands nowhere. */
type SiteParam = () => string;
const siteIn = (params: Params, siteId: string): SiteParam => { let at: string | undefined; return () => (at ??= params.add(siteId)); };
/** `from` is the parameter that says since when the visits began, if that is asked for too. `each` is for a condition that is asked of one visit after the other, inside of another question. */
interface Around { site: SiteParam; from?: string; each?: boolean }
/** Whether something was seen or done in a visit. A page and an event are looked for among everything in the visit, with what a server told of it. */
function inVisit(params: Params, alias: string, { key, test, values }: FilterTest, { site, from, each }: Around): string {
  const wanted = plain(test), found = `${passes(params, key === "page" ? "f.path" : "f.name", { key, test: wanted, values })} and f.name ${key === "page" ? "=" : "<>"} '$pageview'`, not = leaves(test) ? "not " : "";
  const since = from ? ` and ${eventsSince("f", from, key === "event" && values.some(value => (wanted === "has" ? "lead".includes(value.toLowerCase()) : value === "lead")))}` : "";
  const own = `exists (select 1 from frondsight.events f where f.site_id = ${alias}.site_id and f.session_id = ${alias}.id and ${found}${since})`;
  if (key === "page") return `${not}${own}`;
  if (each) return `${not}(${own} or exists (select 1 from frondsight.events f where ${meanwhile("f", alias)} and ${found}))`;
  // As one list of visits, so that Postgres can read it once instead of asking about each visit twice.
  return `${not}exists (select 1 from (select f.session_id as id from frondsight.events f where f.site_id = ${site()} and f.session_id is not null and ${found}${since}
    union all select v.id from frondsight.events f join frondsight.sessions v on ${meanwhile("f", "v")} where f.site_id = ${site()} and v.site_id = ${site()} and f.session_id is null and ${found}${since}) d where d.id = ${alias}.id)`;
}

/** Whether a filter asks about the person and not about the visit. */
export const isPeople = (key: FilterKey) => key === "reached" || key === "visits" || propOf(key) !== null;
/** "Never reached" lets through whoever is not among those who did. Every other filter about people names whom it lets through. */
const othersThan = ({ key, test }: Pick<FilterTest, "key" | "test">) => key === "reached" && test === "not";
/** Everybody whom a filter about people names, as rows of `key`. */
export function peopleSql(params: Params, site: string, { key, test, values }: FilterTest): string {
  if (key === "reached") return reachedSql(params, site, values);
  if (key === "visits") return visitCountsSql(site, count => (test === "least" || test === "most" ? `${count} ${test === "least" ? ">=" : "<="} ${params.add(Number(values[0]))}` : `${test === "not" ? "not " : ""}(${count} = any(${params.add(values.map(Number))}::int[]))`));
  return accountKeysSql(site, passes(params, `a.props ->> ${params.add(propOf(key))}`, { key, test, values }));
}

/**
 * Whom the filters about people name, looked up before the questions by `whom()`. It hangs on the filters unseen, under what was
 * asked, so changed filters never meet an old answer: without one the condition stands in the question itself, and is only slower.
 */
const FOUND = Symbol("whom the filters name");
type Found = Map<string, string[]>;
export const askedOf = ({ key, test, values }: Pick<FilterTest, "key" | "test" | "values">) => JSON.stringify([filterName(key, test), ...values]);
export const withFound = (filters: Filters, found: Found): Filters => Object.defineProperty({ ...filters }, FOUND, { value: found });
/** The same filters without one of them. What was looked up about the others stays. */
export const without = (filters: Filters, name: FilterName): Filters => sameFound(filters, Object.fromEntries(Object.entries(filters).filter(([key]) => key !== name)));
/** One of the filters alone. */
export const only = (filters: Filters, name: FilterName): Filters => sameFound(filters, { [name]: filters[name] });
/**
 * For a list to choose from: without the filter that names values of this very field, so that a second one can be added to the
 * first. A visit has several pages and events, so a list of those shows the others anyway.
 */
export const besides = (filters: Filters, key: FilterKey): Filters => (isDimension(key) && filters[key] !== undefined ? without(filters, key) : filters);
/** The values that a filter names, whether it holds one or several. */
export const namedIn = (filters: Filters, name: FilterName): string[] => [filters[name] ?? []].flat();
const sameFound = (from: Filters, some: Filters): Filters => { const found = (from as { [FOUND]?: Found })[FOUND]; return found ? withFound(some, found) : some; };
const foundFor = (filters: Filters, item: FilterTest) => (filters as { [FOUND]?: Found })[FOUND]?.get(askedOf(item));
/** Whether a person passes a filter about people. `person` is an expression such as `personSql("s")`, and the same test can be asked of several, with one list for all of them. */
function personTest(params: Params, site: SiteParam, filters: Filters, item: FilterTest): (person: string) => string {
  const keys = foundFor(filters, item), others = othersThan(item), list = keys ? `any(${params.add(keys)}::text[])` : peopleSql(params, site(), item);
  return person => (!keys ? `${others ? "not " : ""}exists (select 1 from (${list}) k where k.key = ${person})` : others ? `(${person} = ${list}) is not true` : `${person} = ${list}`);
}
const personPasses = (params: Params, site: SiteParam, filters: Filters, item: FilterTest, person: string) => personTest(params, site, filters, item)(person);

/** What the filters ask about the person, one test for each, for an expression such as `personSql("l")`. A payment that names nobody passes only "never reached". */
export function peopleTests(params: Params, siteId: string, filters: Filters, person: string): string[] {
  const site = siteIn(params, siteId);
  return testsOf(filters).filter(({ key }) => isPeople(key)).map(item => personPasses(params, site, filters, item, person));
}
/** Whether the filters ask anything about the visit, and whether something without a known visit has to stay out, because one of them wants to know more than nothing. */
export const asksVisit = (filters: Filters) => testsOf(filters).some(({ key }) => !isPeople(key));
export const wantsVisit = (filters: Filters) => testsOf(filters).some(({ key, test }) => !isPeople(key) && !leaves(test));

const visitPasses = (params: Params, alias: string, item: FilterTest, around: Around) => (isDimension(item.key) ? rowPasses(params, alias, item as FilterTest & { key: Dimension }, "visit") : inVisit(params, alias, item, around));
/** The filters about the visit, one test for each, for a row of sessions called `alias`. For a question that also has to say which of them a visit passes. */
export const visitTests = (params: Params, siteId: string, filters: Filters, alias: string): string[] => testsOf(filters).filter(({ key }) => !isPeople(key)).map(item => visitPasses(params, alias, item, { site: siteIn(params, siteId), each: true }));
/** One test for each filter, for a row of sessions called `alias`. `from` is the parameter that says since when the visits began. */
export function filterSql(params: Params, siteId: string, filters: Filters, alias = "s", from?: string): string[] {
  const site = siteIn(params, siteId);
  return testsOf(filters).map(item => (isPeople(item.key) ? personPasses(params, site, filters, item, personSql(alias)) : visitPasses(params, alias, item, { site, from })));
}

/** Visits from before this moment are being deleted, and the totals of their days count already. */
const notGone = (alias: string, site: string) => `${alias}.started_at >= coalesce((select g.gone_until from frondsight.sites g where g.id = ${site}), '-infinity')`;
/** Nothing is deleted sooner, and a period of a few days need not ask. */
const SHORTEST = 27 * 86_400_000;
export function sessionWhere(params: Params, siteId: string, from: Date, to: Date, filters: Filters, alias = "s"): string {
  const site = params.add(siteId), start = params.add(from), end = params.add(to);
  return [`${alias}.site_id = ${site}`, `${alias}.started_at >= ${start}`, `${alias}.started_at < ${end}`, ...(from.getTime() < Date.now() - SHORTEST ? [notGone(alias, site)] : []), notExcluded(alias), ...filterSql(params, siteId, filters, alias, start)].join(" and ");
}

const accountPasses = (params: Params, alias: string, item: FilterTest) => (isDimension(item.key) ? rowPasses(params, alias, item as FilterTest & { key: Dimension }, "account") : passes(params, null, item));
const all = (list: string[]) => list.map(test => `coalesce(${test}, false)`).join(" and ");
/** The filters about the visit and those about the person, which are asked of different things. */
function apart(filters: Filters): { visit: FilterTest[]; people: FilterTest[] } { const tests = testsOf(filters); return { visit: tests.filter(({ key }) => !isPeople(key)), people: tests.filter(({ key }) => isPeople(key)) }; }
/**
 * The account of a row called `alias`, for a join. A row without one asks for a key that no account has, as an id never begins
 * with a blank: Postgres puts all rows without any key in the same place of the table that it joins by, and takes minutes over
 * them when there are many.
 */
const accountOf = (alias: string) => `coalesce(${alias}.account_id, ' ' || ${alias}.id)`;
/** What the account of an event took along, `b`, beside a row of events called `alias`. */
export const besideAccount = (alias: string) => ` left join frondsight.accounts b on b.site_id = ${alias}.site_id and b.id = ${accountOf(alias)}`;
/** The visit of an event, for a join. One without a visit asks for a key that no visit has, see `accountOf`. */
export const visitOf = (alias: string) => `coalesce(${alias}.session_id, md5(${alias}.id::text)::uuid)`;
/** Whether nobody knows the visit of an event. It belongs to none, or to one that is gone. */
export const unseen = (alias: string) => `not exists (select 1 from frondsight.sessions w where w.site_id = ${alias}.site_id and w.id = ${alias}.session_id)`;
/** What the account says, `b`, of an event whose visit nobody knows. Without an account there is nothing to go by. */
const accountInstead = (params: Params, visit: FilterTest[]) => `case when b.id is not null then ${all(visit.map(item => accountPasses(params, "b", item)))} else ${visit.every(({ test }) => leaves(test))} end`;
/** One test for each filter, for an event called `alias` whose visit nobody knows. It needs `besideAccount` next to it. */
export function unseenTests(params: Params, siteId: string, filters: Filters, alias: string): string[] {
  const site = siteIn(params, siteId);
  return testsOf(filters).map(item => (isPeople(item.key) ? personPasses(params, site, filters, item, personSql(alias)) : accountInstead(params, [item])));
}

/** The parameters that say which site and from when to when, for a question that has them already. */
export interface Within { site: string; from: string; to: string }
/**
 * Which visits, `s`, belong to what happened in a period, seen from an event called `alias`. What a browser sent lies between the
 * first and the last moment of its visit, and hardly any visit lasts for a day. Those are the `usual` ones, and nothing in them is
 * older than `since`, so nothing has to be read that is much older than the period. An event is `odd` when its visit can be another
 * one: a server can tell of something with a time of its own, and some visits go on for days.
 */
export function visitsAround({ site, from, to }: Within, alias: string): { since: string; usual: string; odd: string } {
  const since = `${from}::timestamptz - interval '1 day'`;
  return {
    since, usual: `s.started_at >= ${since} and s.started_at < ${to}`,
    odd: `(${alias}.source <> 'browser' or ${alias}.name = 'lead' or ${alias}.session_id = any(array(select s.id from frondsight.sessions s where s.site_id = ${site} and s.started_at < ${since} and s.last_at >= ${from})))`,
  };
}

/**
 * Whether an event passes, for rows of events called `alias` that happened `within` a period: by its visit, else by what its
 * account took along, else by nothing. `beside` has to stand next to them.
 *
 * It looks for the visits that fit first, and joins what happened in those. To ask of one event after the other whether its visit
 * saw a page takes minutes over a year. Whether somebody knows the visit of an event that is in none of them is asked last, for
 * the few that would pass by their account. With `offset 0` Postgres asks about the few odd visits one by one, and does not make a
 * list of all that would fit, as far back as it goes.
 */
export function eventSql(params: Params, within: Within, filters: Filters, alias = "e"): { beside: string; tests: string[] } {
  const { visit, people } = apart(filters), site = () => within.site, account = visit.length ? besideAccount(alias) : "";
  if (!visit.length && !people.length) return { beside: "", tests: [] };
  // Whom a filter about people lets through can be too many for a list. That one is asked of each event, by the visit beside it.
  const [listed, many] = [true, false].map(short => people.filter(item => !!foundFor(filters, item) === short)), who = listed.map(item => personTest(params, site, filters, item)), of = (person: string) => who.map(test => test(person));
  const { since, usual, odd } = visitsAround(within, alias), fit = (which: string[], around: Omit<Around, "site">) => [`s.site_id = ${within.site}`, ...which, ...of(personSql("s")), ...visit.map(item => visitPasses(params, "s", item, { site, ...around }))].join(" and ");
  const whose = many.length ? `coalesce(${personSql("v")}, case when ${odd} then (select ${personSql("s")} from frondsight.sessions s where s.site_id = ${within.site} and s.id = ${alias}.session_id) end, ${personSql(alias)})` : "";
  return {
    beside: ` left join (select s.id${many.length ? ", s.account_id, s.user_id, s.visitor_id" : ""} from frondsight.sessions s where ${fit([usual], { from: since })}) v on v.id = ${visitOf(alias)}${account}`,
    tests: [
      ...many.map(item => personPasses(params, site, filters, item, whose)),
      ...(visit.length || listed.length ? [`(v.id is not null
        or ${odd} and exists (select 1 from frondsight.sessions s where ${fit([`s.id = ${alias}.session_id`, `not (${usual})`], { each: true })} offset 0)
        or ${[...of(personSql(alias)), ...(visit.length ? [accountInstead(params, visit)] : []), unseen(alias)].join(" and ")})`] : []),
    ],
  };
}
/** Events of a period, `e`, with what stands beside them. Everything that happened counts, also what no browser sent. */
export function eventsIn(params: Params, siteId: string, from: Date, to: Date, filters: Filters, beside = ""): string {
  const within = { site: params.add(siteId), from: params.add(from), to: params.add(to) }, passes = eventSql(params, within, filters);
  return `frondsight.events e${passes.beside}${beside} where ${[`e.site_id = ${within.site}`, `e.ts >= ${within.from}`, `e.ts < ${within.to}`, notExcluded("e"), ...passes.tests].join(" and ")}`;
}

/** One test for each filter, for a row of accounts called `alias`. */
export function accountSql(params: Params, siteId: string, filters: Filters, alias = "a"): string[] {
  const site = siteIn(params, siteId);
  return testsOf(filters).map(item => { const prop = propOf(item.key); return prop !== null ? passes(params, `${alias}.props ->> ${params.add(prop)}`, item) : isPeople(item.key) ? personPasses(params, site, filters, item, `'a:' || ${alias}.id`) : accountPasses(params, alias, item); });
}
/**
 * The same for a row called `alias` that belongs to an account, such as a subscription. Its account is `a`, and that can be
 * missing: nobody knows then where it came from, or who it is. `beside` has to stand next to both.
 */
export const linkedSql = (params: Params, siteId: string, filters: Filters, alias: string): { beside: string; tests: string[] } => (!Object.keys(filters).length ? { beside: "", tests: [] } : {
  beside: ` left join (select b.id from frondsight.accounts b where ${accountsWhere(params, siteId, filters, "b")}) fits on fits.id = ${accountOf(alias)}`,
  tests: [`(fits.id is not null or a.id is null and ${testsOf(filters).every(({ key, test }) => leaves(test) && key !== "visits" && propOf(key) === null)})`],
});
/** One test for each filter, for a row of users called `alias`: by their account, and by their first visit when they have none. */
export function userSql(params: Params, siteId: string, filters: Filters, alias = "u"): string[] {
  const { visit, people } = apart(filters), site = siteIn(params, siteId);
  return [
    ...(visit.length ? [`coalesce((select ${all(visit.map(item => accountPasses(params, "b", item)))} from frondsight.accounts b where b.site_id = ${alias}.site_id and b.id = ${alias}.account_id),
      (select ${all(visit.map(item => visitPasses(params, "v", item, { site, each: true })))} from (select v.* from frondsight.sessions v where v.site_id = ${alias}.site_id and v.user_id = ${alias}.id order by v.started_at, v.id limit 1) v), ${visit.every(({ test }) => leaves(test))})`] : []),
    ...people.map(item => personPasses(params, site, filters, item, `coalesce('a:' || ${alias}.account_id, 'u:' || ${alias}.id)`)),
  ];
}
/** Whether an account cannot say anything about a dimension. Without a channel nobody ever saw the visit that brought it. Where it was and on what stands in columns of their own, which can be empty by themselves. */
export function silentSql(key: FilterKey, alias: string): string | null {
  if (!isDimension(key)) return null;
  if (key === "service" || key in FROM) return `${alias}.channel is null`;
  const column = COLUMNS.account[key];
  return column ? `${alias}.${column} is null` : null;
}
/** What the filters want of a row that it may not be able to say, each with the test for that. One that leaves something out, or that asks for what nobody knows, lets such a row in, so there nothing is missing. */
export const silentTests = (filters: Filters, silent: (key: FilterKey) => string | null): [FilterKey, string][] => [...new Map(testsOf(filters).flatMap(({ key, test, values }) => { const sql = leaves(test) || (test === "is" && values.includes(NONE)) ? null : silent(key); return sql ? [[key, sql] as const] : []; }))];
/** The same for a row of events called `alias` with `besideAccount` next to it: it belongs to no visit, and its account cannot say it either, or there is none. */
export const silentEvent = (filters: Filters, alias: string) => silentTests(filters, key => { const silent = silentSql(key, "b"); return silent && `(${alias}.session_id is null and ${silent})`; });
export const accountsWhere = (params: Params, siteId: string, filters: Filters, alias = "a"): string => [`${alias}.site_id = ${params.add(siteId)}`, `not ${alias}.excluded`, ...accountSql(params, siteId, filters, alias)].join(" and ");
