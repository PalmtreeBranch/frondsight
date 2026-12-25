import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { ORIGINS, valueLabel, type Origin } from "../labels.ts";
import { accountTotals, silentIn } from "./accounts.ts";
import { ask, askOne } from "./ask.ts";
import { eventTitle, type Titles } from "./conditions.ts";
import { besideAccount, eventsIn, isActivity, sessionWhere, silentEvent, type Filters } from "./filters.ts";
import { noMoney } from "./meaning.ts";
import { asNumber, visitorsOf, visitorsSql } from "./people.ts";
import { slotsOf, slotSql, startsOf, type Range } from "./range.ts";

/** Who an event is counted by. A click on the website often comes from a visitor who has no account yet. */
export type Who = "account" | "visitor";
const WHO: Record<Who, string> = { account: "e.account_id", visitor: "e.visitor_id" };
export const whoOf = async (siteId: string, name: string): Promise<Who> => (await askOne<{ known: boolean }>(siteId, "select coalesce(bool_or(account_id is not null), false) as known from (select account_id from frondsight.events where site_id = $1 and name = $2 order by ts desc limit 500) x", [siteId, name]))!.known ? "account" : "visitor";

const KINDS = Object.keys(ORIGINS) as Origin[];
const BITS = `bit_or(case e.source ${KINDS.map((origin, i) => `when '${origin}' then ${1 << i}`).join(" ")} end)`;
const originsOf = (bits: number | null) => KINDS.filter((_, i) => (bits ?? 0) & (1 << i));

export interface EventRow { name: string; count: number; previous: number; accounts: number; visitors: number; /** What these events themselves carry, in the currency of the site. */ revenue: number; /** Whether they show that an account is active. What a payment company tells does not. */ activity: boolean; last: Date; origins: Origin[]; trend: number[] }
export interface EventList { rows: EventRow[]; /** What came in during the period before, and not in this one. */ missing: { name: string; previous: number; last: Date }[] }

/** Events of one name, or of every name but page views. The filters ask for the visit of an event, and for one without a visit the visit that brought its account. */
const which = (params: Params, site: Site, { from, to }: { from: Date; to: Date }, filters: Filters, name?: string, beside = "") => `${eventsIn(params, site.id, from, to, filters, beside)} and e.name ${name === undefined ? "<> '$pageview'" : `= ${params.add(name)}`}`;

/** Of how many events in the period, or how many of one name, nobody knows what the filters ask. They come from a server, about an account that nobody saw on the website. Without `money` no payment is among them. */
export function silentEvents(site: Site, range: Pick<Range, "from" | "to">, filters: Filters, name?: string, money = true) {
  const params = new Params(), asked = silentEvent(filters, "e");
  return asked.length ? silentIn(site.id, asked, `${which(params, site, range, {}, name, besideAccount("e"))}${money ? "" : ` and ${noMoney("e")}`}`, params.values) : Promise.resolve(null);
}

/** Everything that happened in a period except page views, from every place events come from. */
export async function eventList(site: Site, range: Range, filters: Filters = {}): Promise<EventList> {
  const read = <T>(from: Date, to: Date, write: (events: string, params: Params) => string) => {
    const params = new Params(), text = write(which(params, site, { from, to }, filters), params);
    return ask<T>(site.id, text, params.values);
  };
  const slots = slotsOf(range, site.timezone), [points, people, before] = await Promise.all([
    read<{ name: string; slot: number; count: number; last: Date; origins: number }>(range.from, range.to, (events, params) => `
      select e.name, ${slotSql("e.ts", params.add(startsOf(slots)))} as slot, count(*) as count, max(e.ts) as last, ${BITS} as origins from ${events} group by 1, 2`),
    read<{ name: string; accounts: number; visitors: number; revenue: number; activity: boolean }>(range.from, range.to, (events, params) => `
      select name, count(distinct account) as accounts, ${visitorsOf("x")} as visitors, coalesce(sum(revenue), 0)::float8 as revenue, bool_and(activity) as activity
      from (select e.name, case when e.currency = ${params.add(site.currency)} then e.revenue end as revenue, ${isActivity("e")} as activity, ${asNumber("e.account_id")} as account, ${asNumber("e.visitor_id")} as visitor, ${asNumber("e.user_id")} as person from ${events}) x group by 1`),
    read<{ name: string; count: number; last: Date }>(range.previousFrom, range.previousTo, events => `select e.name, count(*) as count, max(e.ts) as last from ${events} group by 1`),
  ]);
  const counted = new Map(people.map(row => [row.name, row])), earlier = new Map(before.map(row => [row.name, row.count]));
  const rows = new Map<string, Omit<EventRow, "origins"> & { origins: number }>();
  for (const { name, slot, count, last, origins } of points) {
    const row = rows.get(name) ?? { name, count: 0, previous: earlier.get(name) ?? 0, accounts: counted.get(name)?.accounts ?? 0, visitors: counted.get(name)?.visitors ?? 0, revenue: counted.get(name)?.revenue ?? 0, activity: counted.get(name)?.activity ?? false, last, origins: 0, trend: slots.map(() => 0) };
    row.count += count; row.trend[slot] += count; row.origins |= origins; if (last > row.last) row.last = last;
    rows.set(name, row);
  }
  return {
    rows: [...rows.values()].map(row => ({ ...row, origins: originsOf(row.origins) })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1)),
    missing: before.filter(row => !rows.has(row.name)).map(row => ({ name: row.name, previous: row.count, last: row.last })).sort((a, b) => b.previous - a.previous || (a.name < b.name ? -1 : 1)),
  };
}

export interface Everybody { visitors: number; accounts: number }
/** All visitors of a period, and all accounts that did anything in it: what a share of those who did one thing is a share of. */
export async function everybody(site: Site, range: Pick<Range, "from" | "to">, filters: Filters = {}): Promise<Everybody> {
  const visits = new Params(), where = sessionWhere(visits, site.id, range.from, range.to, filters), params = new Params(), any = Object.keys(filters).length > 0;
  const [came, active] = await Promise.all([
    askOne<{ visitors: number }>(site.id, `select ${visitorsSql("s")} as visitors from frondsight.sessions s where ${where}`, visits.values),
    // The filters ask for the visit of each event, so the accounts have to be counted by their events as well, or some who did it would not be among all.
    any ? askOne<{ active: number }>(site.id, `select count(distinct ${asNumber("e.account_id")}) as active from ${eventsIn(params, site.id, range.from, range.to, filters)} and e.account_id is not null and ${isActivity("e")}`, params.values) : accountTotals(site, range.from, range.to, {}),
  ]);
  return { visitors: came!.visitors, accounts: active!.active };
}
/** A share of them, and null where it would say little or nothing: of a few, and of fewer than did it. */
export const shareOf = (part: number, all: number): number | null => (all >= 30 && part <= all ? part / all : null);

/** The names of events in the order in which each came in for the first time. It decides which colour an event gets, so a filter or a period changes none. */
export const inOrderOfTime = (siteId: string): Promise<string[]> => kept(siteId, "events in their order", 60, async () => (await ask<{ name: string }>(siteId, `
  with recursive names as (
    (select name, 1 as n from frondsight.events where site_id = $1 order by name limit 1)
    union all select (select e.name from frondsight.events e where e.site_id = $1 and e.name > names.name order by e.name limit 1), n + 1 from names where names.name is not null and n < 2000
  ) select name from names cross join lateral (select min(e.ts) as first from frondsight.events e where e.site_id = $1 and e.name = names.name) f where name <> '$pageview' order by first, name`, [siteId])).map(row => row.name));

/** The list as it is asked for on the page, and the same for its file. */
export function pickEvents(rows: EventRow[], { origin, q, sort }: { origin?: string; q?: string; sort?: string }, titles?: Titles): EventRow[] {
  const words = (q ?? "").trim().toLowerCase(), picked = rows.filter(row => (!origin || row.origins.some(item => item === origin)) && (!words || row.name.toLowerCase().includes(words) || eventTitle(row.name, titles).toLowerCase().includes(words)));
  if (sort === "name") return picked.sort((a, b) => eventTitle(a.name, titles).localeCompare(eventTitle(b.name, titles)) || (a.name < b.name ? -1 : 1));
  if (sort === "change") return picked.sort((a, b) => b.count - b.previous - (a.count - a.previous) || b.count - a.count);
  return sort === "accounts" || sort === "visitors" || sort === "revenue" ? picked.sort((a, b) => b[sort] - a[sort] || b.count - a.count) : sort === "last" ? picked.sort((a, b) => b.last.getTime() - a.last.getTime()) : picked;
}

export interface EventTotals { count: number; accounts: number; visitors: number; revenue: number }
export interface EventReport { totals: EventTotals; previous: EventTotals; points: (EventTotals & { at: string })[]; previousPoints: (EventTotals & { at: string })[]; origins: Origin[]; /** As in EventRow. */ activity: boolean; first: Date; last: Date }
const NOTHING: EventTotals = { count: 0, accounts: 0, visitors: 0, revenue: 0 };

/** One event over time, and undefined when it never came in. With filters, `first` and `last` still say when it came in at all. */
export async function eventReport(site: Site, range: Range, name: string, filters: Filters = {}): Promise<EventReport | undefined> {
  const known = await askOne<{ first: Date | null; last: Date | null }>(site.id, "select min(ts) as first, max(ts) as last from frondsight.events where site_id = $1 and name = $2", [site.id, name]);
  if (!known?.last) return undefined;
  const figures = (params: Params) => `count(*) as count, count(distinct ${asNumber("e.account_id")}) as accounts, ${visitorsSql("e")} as visitors, coalesce(sum(e.revenue) filter (where e.currency = ${params.add(site.currency)}), 0)::float8 as revenue`;
  const within = (part: { from: Date; to: Date }, params: Params) => which(params, site, part, filters, name);
  const whole = (part: { from: Date; to: Date }) => { const params = new Params(); return askOne<EventTotals & { origins: number | null; activity: boolean | null }>(site.id, `select ${figures(params)}, ${BITS} as origins, bool_and(${isActivity("e")}) as activity from ${within(part, params)}`, params.values); };
  const line = async (part: Range) => {
    const params = new Params(), slots = slotsOf(part, site.timezone), rows = await ask<EventTotals & { slot: number }>(site.id, `select ${slotSql("e.ts", params.add(startsOf(slots)))} as slot, ${figures(params)} from ${within(part, params)} group by 1`, params.values);
    const found = new Map(rows.map(({ slot, ...row }) => [slot, row]));
    return slots.map(({ at }, i) => ({ at, ...(found.get(i) ?? NOTHING) }));
  };
  const earlier = { ...range, from: range.previousFrom, to: range.previousTo }, [now, past, points, previousPoints] = await Promise.all([whole(range), whole(earlier), line(range), line(earlier)]);
  const { origins, activity, ...totals } = now!, { origins: _, activity: __, ...previous } = past!;
  return { totals, previous, points, previousPoints, origins: originsOf(origins), activity: !!activity, first: known.first!, last: known.last };
}

/** What an event can be split by, next to its own properties ("prop:plan") and those of the account ("account:plan"). */
const EVENT_BY = {
  channel: { label: "Channel", value: "coalesce(a.channel, e.channel)" }, page: { label: "Page", value: "e.path" }, country: { label: "Country", value: "e.country" },
  device: { label: "Device", value: "e.device" }, origin: { label: "Sent from", value: "e.source" },
} as const;
export const isEventBy = (by: unknown): by is string => typeof by === "string" && (Object.hasOwn(EVENT_BY, by) || /^(prop|account):.{1,64}$/.test(by));

/** An id has another value in almost every event, so a split by it says little. Payments of every provider carry such ones. */
const isId = (key: string) => /(^|_)id$|^(customer|payment|invoice|charge|guess)$/i.test(key);
/** What there is to split this event by, the most telling first. */
export function splitsOf({ props, accountProps, origins, noun }: { props: string[]; accountProps: string[]; origins: Origin[]; noun: string }): { value: string; label: string }[] {
  const general = (["channel", ...(origins.includes("browser") ? ["page", "country", "device"] : []), ...(origins.length > 1 ? ["origin"] : [])] as (keyof typeof EVENT_BY)[]).map(value => ({ value, label: EVENT_BY[value].label }));
  const own = (ids: boolean) => props.filter(key => isId(key) === ids).map(key => ({ value: `prop:${key}`, label: key }));
  return [...own(false), ...general, ...accountProps.map(key => ({ value: `account:${key}`, label: `${noun.charAt(0).toUpperCase()}${noun.slice(1)}: ${key}` })), ...own(true)];
}
export const splitName = (by: string) => by.includes(":") ? by.slice(by.indexOf(":") + 1) : EVENT_BY[by as keyof typeof EVENT_BY].label;
export const splitLabel = (by: string, value: string | null) => value === null ? (by.includes(":") ? `No ${splitName(by)}` : valueLabel(by, by === "channel" ? "(unknown)" : "(none)")) : by === "origin" ? ORIGINS[value as Origin] ?? value : value === "" ? "Empty" : valueLabel(by, value);

export interface EventValue { value: string | null; count: number; people: number }
export interface Numbers { /** How many of the events had a number here. */ count: number; sum: number; mean: number; middle: number; low: number; high: number }
export interface EventSplit { rows: EventValue[]; /** Different values, also those that are not listed. */ values: number; numbers?: Numbers }

/** Steps of 1, 2 or 5 times a power of ten, so that about eight of them reach `span`. */
export function niceStep(span: number, whole: boolean): number {
  const rough = Math.max(span / 8, whole ? 1 : 1e-9), power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map(times => times * power).find(step => step >= rough * .999)!;
}

/** How often an event came with each value. A number that takes many values is put into ranges, which say more than a list. */
export async function splitEvent(site: Site, range: Range, name: string, by: string, who: Who, limit = 100, filters: Filters = {}): Promise<EventSplit> {
  const own = by.startsWith("prop:") ? by.slice(5) : undefined, theirs = by.startsWith("account:") ? by.slice(8) : undefined;
  const read = <T>(write: (value: string, from: string, params: Params) => string): Promise<T[]> => {
    const params = new Params(), key = own ?? theirs, value = key === undefined ? EVENT_BY[by as keyof typeof EVENT_BY].value : `${own === undefined ? "a" : "e"}.props->>${params.add(key)}`;
    const from = which(params, site, range, filters, name, value.includes("a.") ? " left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id" : "");
    return ask<T>(site.id, write(value, from, params), params.values);
  };
  const list = (write: (value: string, params: Params) => string, order: string) => read<EventValue & { values: number }>((value, from, params) => `
    with each as (select ${write(value, params)} as value, ${WHO[who]} as who, count(*) as times from ${from} group by 1, 2)
    select value::text as value, sum(times) as count, count(who) as people, count(*) over () as values from each group by each.value order by ${order} limit ${params.add(limit)}`);
  const plain = list(value => value, "2 desc, 1");
  if (own === undefined) { const rows = await plain; return { rows: rows.map(({ values: _, ...row }) => row), values: rows[0]?.values ?? 0 }; }

  const [rows, [figures]] = await Promise.all([plain, read<Numbers & { given: number; whole: boolean; usual: number }>((value, from) => `
    select count(v) as count, count(value) as given, coalesce(sum(v), 0) as sum, avg(v) as mean, percentile_cont(.5) within group (order by v) as middle, percentile_cont(.95) within group (order by v) as usual, min(v) as low, max(v) as high, bool_and(v = floor(v)) as whole
    from (select ${value} as value, case when jsonb_typeof(${value.replace("->>", "->")}) = 'number' then (${value})::float8 end as v from ${from}) x`)]);
  const values = rows[0]?.values ?? 0, { given, whole, usual, ...numbers } = figures, split: EventSplit = { rows: rows.map(({ values: _, ...row }) => row), values };
  if (!numbers.count || numbers.count < given * .9) return split;
  if (values <= 12 || numbers.high === numbers.low) return { ...split, numbers, rows: split.rows.sort((a, b) => (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) || Number(a.value) - Number(b.value)) };
  const step = niceStep(Math.max(usual, numbers.middle, numbers.low) - numbers.low, whole), base = Math.floor(numbers.low / step) * step, last = Math.max(1, Math.ceil((usual - base) / step));
  const write = (value: number) => Number(value.toPrecision(12)).toLocaleString("en-US", { maximumFractionDigits: 6 });
  const ranges = await list((value, params) => `case when jsonb_typeof(${value.replace("->>", "->")}) = 'number' then least(floor(((${value})::float8 - ${params.add(base)}::float8) / ${params.add(step)}::float8), ${params.add(last)}::float8)::int end`, "each.value nulls last");
  return { values, numbers, rows: ranges.map(({ value, count, people }) => {
    if (value === null) return { value, count, people };
    const low = base + Number(value) * step;
    return { value: Number(value) >= last ? `${write(low)} or more` : whole && step === 1 ? write(low) : `${write(low)} to ${write(low + step - (whole ? 1 : 0))}`, count, people };
  }) };
}

export interface EventProp { key: string; /** How many of the events that were read have it. */ given: number; /** Different values. */ values: number; top: EventValue[] }
export interface EventProps { props: EventProp[]; /** How many events were read. */ read: number; /** There were more in the period than are read. */ more: boolean }
const READ = 20_000, SHOWN_PROPS = 40;
/**
 * All properties of an event at once, each with its most common values, from the latest events of the period. First the ones
 * whose values repeat most, because a plan says more than the number of an order.
 */
export async function eventProps(site: Site, range: Range, name: string, who: Who, filters: Filters = {}, top = 5): Promise<EventProps> {
  const params = new Params(), rows = await ask<{ key: string | null; value: string; count: number; people: number; values: number; given: number; read: number }>(site.id, `
    with latest as materialized (select e.props, ${WHO[who]} as who from ${which(params, site, range, filters, name)} order by e.ts desc limit ${READ + 1}),
    each as (select p.key, left(p.value, 300) as value, who, count(*) as times from latest, jsonb_each_text(latest.props) p where p.value is not null group by 1, 2, 3),
    per as (select key, value, sum(times) as count, count(who) as people from each group by 1, 2),
    ranked as (select *, count(*) over (partition by key) as values, sum(count) over (partition by key) as given, row_number() over (partition by key order by count desc, value) as n from per)
    select r.key, r.value, r.count, r.people, r.values, r.given, l.read from (select count(*) as read from latest) l left join (select * from ranked where n <= ${params.add(top)}) r on true order by r.key, r.n`, params.values);
  const found = new Map<string, EventProp>(), read = rows[0]?.read ?? 0;
  for (const { key, value, count, people, values, given } of rows) if (key !== null) { const prop = found.get(key) ?? { key, given, values, top: [] }; prop.top.push({ value, count, people }); found.set(key, prop); }
  // Those with another value each time, such as the id of an order, come last.
  const tells = ({ values, given }: EventProp) => (values === given && given > 1 ? 2 : values / given);
  return { props: [...found.values()].sort((a, b) => tells(a) - tells(b) || b.given - a.given || (a.key < b.key ? -1 : 1)).slice(0, SHOWN_PROPS), read: Math.min(read, READ), more: read > READ };
}

export interface EventAccount { id: string; props: Record<string, unknown> | null; count: number; first: Date; last: Date; revenue: number }

/** Who did it most in the period. */
export function eventAccounts(site: Site, range: Range, name: string, limit: number, filters: Filters = {}): Promise<EventAccount[]> {
  const params = new Params(), own = params.add(site.id), currency = params.add(site.currency);
  return ask<EventAccount>(site.id, `
  select x.*, a.props from (select e.account_id as id, count(*) as count, min(e.ts) as first, max(e.ts) as last, coalesce(sum(e.revenue) filter (where e.currency = ${currency}), 0)::float8 as revenue
    from ${which(params, site, range, filters, name)} and e.account_id is not null group by 1 order by 2 desc, 4 desc, 1 limit ${params.add(limit)}) x
  left join frondsight.accounts a on a.site_id = ${own} and a.id = x.id order by x.count desc, x.last desc, x.id`, params.values);
}

export interface LatestEvent { id: number; ts: Date; source: string; path: string | null; account_id: string | null; session_id: string | null; user_id: string | null; account_props: Record<string, unknown> | null; props: Record<string, unknown>; revenue: number | null; currency: string | null }

/** The newest ones as they came in, to see whether what a site sends arrives whole. */
export function latestEvents(site: Site, range: Range, name: string, limit = 20, filters: Filters = {}): Promise<LatestEvent[]> {
  const params = new Params(), own = params.add(site.id);
  return ask<LatestEvent>(site.id, `
  select x.*, a.props as account_props from (select e.id, e.ts, e.source, e.path, e.account_id, e.session_id, e.user_id, e.props, e.revenue, e.currency from ${which(params, site, range, filters, name)} order by e.ts desc, e.id desc limit ${params.add(limit)}) x
  left join frondsight.accounts a on a.site_id = ${own} and a.id = x.account_id order by x.ts desc, x.id desc`, params.values);
}
