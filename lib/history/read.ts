import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask, askOne } from "../query/ask.ts";
import { passes, testsOf, type FilterKey, type Filters } from "../query/filters.ts";
import { visitorsSql } from "../query/people.ts";
import { isoDate, localMidnight, type Bucket, type Range } from "../query/range.ts";
import { COUNTS, howMany, joined, moveDay, shared, without, type Counts, type Days, type Kind, type Source } from "./rows.ts";

/**
 * What the sums of days add to a report: those of another tool, and those that FrondSight made of its own visits before they
 * became too old. A sum knows one thing at a time, so a question about two of them, such as Sweden on a phone, has no answer in
 * here. Nobody can tell either whether somebody came back on another day, so visitors are counted by day.
 */
export const OTHERS = "(others)";
/** What a list can be about: whatever a report can be narrowed by. */
export type ListKey = FilterKey;

const TAG_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
/** Which kind of row knows a filter or a list, and in which column. No tool tells regions and cities by day, and none knows our names for services or who somebody was. */
const PLACE = {
  channel: ["source", "channel"], referrer: ["source", "referrer_host"], ...Object.fromEntries(TAG_KEYS.map(tag => [tag, ["source", tag]])),
  ...Object.fromEntries((["entry", "exit", "country", "device", "browser", "os", "page", "event", "host"] as const).map(kind => [kind, [kind, "value"]])),
} as Partial<Record<ListKey, [kind: Kind, column: string]>>;

/**
 * The one kind of row that can answer, or null when sums have to stay out: every filter and the list have to be about the same
 * thing. Rows of a page or an event say nothing about the rest of a visit, and no sum knows the hour.
 */
export function kindFor(filters: Filters, per: Bucket, list?: ListKey): Kind | null {
  const kinds = new Set(testsOf(filters).map(({ key }) => PLACE[key]?.[0]));
  if (per === "minute" || per === "hour" || kinds.has("page") || kinds.has("event")) return null;
  if (list) kinds.add(PLACE[list]?.[0]);
  return kinds.size > 1 || kinds.has(undefined) ? null : [...kinds][0] ?? "all";
}

/** The days that lie wholly in a period, in the time zone of the site. A sum cannot be cut, so half a day has none. The last one is before the first when there is none. */
export function wholeDays({ from, to }: Pick<Range, "from" | "to">, timeZone: string): [first: string, last: string] {
  const day = (at: Date) => isoDate(at, timeZone), first = day(from);
  return [day(new Date(from.getTime() - 1)) === first ? moveDay(first, 1) : first, moveDay(day(to), -1)];
}

/** When a day begins on the clocks of the site. */
export const midnight = (day: string, timeZone: string): Date => { const [year, month, date] = day.split("-").map(Number); return localMidnight(year, month, date, timeZone); };
/** Since when visits count in a period: those from before are being deleted, and the totals of their days count already. As a date and not as a question to the database, which would guess wrong how many visits are left and take three times as long. With `ahead`, days up to that one are read from their totals although their visits are there. */
export const visitsSince = (site: Pick<Site, "gone_until" | "timezone">, from: Date, ahead: string | null = null): Date => [site.gone_until, ahead && midnight(moveDay(ahead, 1), site.timezone)].reduce<Date>((since, at) => (at && at > since ? at : since), from);

/** A period of more days than this reads what `makeAhead` has added up. It goes by the days and not by how long a question takes, so the same address gives the same numbers twice. */
export const LONG = 92;
/** Whether our own totals can answer. They hold no hosts, and `kindFor` says the rest. */
const ownTell = ({ filters = {}, per = "day", list }: Asked) => { const kind = kindFor(filters, per, list); return kind !== null && kind !== "host"; };
/**
 * The last day of a long period that is read from totals although its visits are still there, or null when visits answer for all of
 * it. Only a large site has such totals. Those from `redo_from` on are no longer right, and those that begin later than the visits do are not whole.
 */
export async function aheadTo(site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">, asked: Asked = {}): Promise<string | null> {
  const [first, last] = wholeDays(range, site.timezone);
  if (howMany([[first, last]]) <= LONG || isoDate(range.from, site.timezone) !== first || !ownTell(asked)) return null;
  return (await askOne<{ day: string }>(site.id, `select least(i.last_day, i.redo_from - 1, $4::date)::text as day from frondsight.imports i join frondsight.sites s on s.id = i.site_id
    where i.site_id = $1 and i.source = 'own' and i.ready and s.timezone = $2 and least(i.last_day, i.redo_from - 1) >= greatest(i.first_day, upper(i.days), $3::date)
      and not exists (select 1 from frondsight.sessions v where v.site_id = $1 and v.started_at >= greatest($5::timestamptz, s.gone_until) and v.started_at < i.first_day::timestamp at time zone s.timezone)`, [site.id, site.timezone, first, last, range.from]))?.day ?? null;
}

export interface Asked { filters?: Filters; /** What a point of the chart stands for. */ per?: Bucket; /** The list that is asked for. */ list?: ListKey; /** From `aheadTo`: totals up to this day count, also where the visits are still there. Whoever gives it starts the visits after it. */ ahead?: string | null; /** Who asks for a list of events. A shared page, and whoever says nothing, gets what the browser sent. */ sees?: Sees }
/** `members` may see everything but money, and `money` is for whoever may see accounts. */
export type Sees = "share" | "members" | "money";
/** What a rest row is for a test: some value, and never one that somebody asks for. So "is not" and "does not contain" let it through. */
const tested = (column: string) => (column === "channel" ? "(case when d.rest then coalesce(d.channel, chr(1)) else d.channel end)" : `(case when d.rest then chr(1) else d.${column} end)`);
/** The channel of a rest row is known when the tool told it. */
const shown = (column: string) => (column === "value" ? `case when d.rest then '${OTHERS}' else d.value end` : column === "channel" ? `case when d.rest then coalesce(d.channel, '${OTHERS}') else d.channel end` : `d.${column}`);

export interface PastSql {
  /** What stands behind "from", with `d` for a row. Without an answer no row passes. */ from: string;
  /** What the list shows of a row: null for what is not known, and for referrers and tags also where there was none. */ value: string;
  /** The same as `from`, for the visitors that a share is a part of. Ask for it only when it is used, because it adds to `params`. */ whole(): string;
}
/** The rows that count for a question, for a statement of your own. */
export function pastSql(params: Params, site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">, { filters = {}, per = "day", list, sees = "share", ahead = null }: Asked = {}): PastSql {
  const [first, last] = wholeDays(range, site.timezone), tests = testsOf(filters), kind = kindFor(filters, per, list), column = (list && PLACE[list]?.[1]) ?? "value";
  // Our own totals leave out hosts, so a list of them is about the other days alone. Their events say who may see them.
  const hosts = list === "host" || tests.some(({ key }) => key === "host") ? ["i.source <> 'own'"] : [], who = `(d.seen_by is null or d.seen_by = any('{${sees === "money" ? "members,money" : sees}}'))`;
  // A day of the site is another one in another time zone, so a question that names its own gets no sums.
  const of = (kind: Kind | null) => `frondsight.imported d join frondsight.imports i on i.id = d.import_id and i.ready and (i.days is null or i.days @> d.day${ahead ? ` or i.source = 'own' and d.day <= ${params.add(ahead)}::date` : ""}) where ${kind === null || last < first ? "false"
    : [`d.site_id = ${params.add(site.id)}`, `(select timezone from frondsight.sites where id = d.site_id) = ${params.add(site.timezone)}`, `d.kind = ${params.add(kind)}`, `d.day between ${params.add(first)}::date and ${params.add(last)}::date`, ...hosts, ...(kind === "event" ? [who] : []), ...tests.map(test => passes(params, tested(PLACE[test.key]![1]), test))].join(" and ")}`;
  // With a filter the whole is everybody who passes, and without one it is every visitor. A list that has no answer here is only about visits, and so is its whole.
  return { from: of(kind), value: shown(column), whole: () => of(kind && (tests.length ? kind : "all")) };
}

/** For a "union all" of the visits that pass, called `s`, and the sums beside them: the same six columns on both sides, and what a report makes of the two together. */
export const OWN = `${visitorsSql("s")} as visitors, count(*) as visits, coalesce(sum(s.pageviews), 0) as pageviews,
    count(*) filter (where s.pageviews <= 1 and s.custom_events = 0) as bounces, coalesce(sum(extract(epoch from s.last_at - s.started_at)), 0) as seconds, 0 as imported`;
/** The visitors of a row whose visits are not there. */
export const COUNTED = "case when i.source <> 'own' or i.days @> d.day then d.visitors else 0 end";
export const PAST = `coalesce(sum(d.visitors), 0), coalesce(sum(d.visits), 0), coalesce(sum(d.pageviews), 0), coalesce(sum(d.bounces), 0), coalesce(sum(d.seconds), 0), coalesce(sum(${COUNTED}), 0)`;
/** `imported` is how many of the visitors came on days that have no visits. Nobody knows what they did next, so a rate has `visitors - imported` below the line. */
export const BOTH = `coalesce(sum(visitors), 0)::bigint as visitors, coalesce(sum(visits), 0)::bigint as visits, coalesce(sum(pageviews), 0)::bigint as pageviews,
    coalesce(sum(bounces) / nullif(sum(visits), 0), 0)::float8 as "bounceRate", coalesce(sum(seconds) / nullif(sum(visits), 0), 0)::float8 as duration, coalesce(sum(imported), 0)::bigint as imported`;

const SUMS = COUNTS.map(name => `coalesce(sum(d.${name}), 0)::bigint as ${name}`).join(", ");
/** Everything together, or with `chart` one row for each point that has something, and with `list` one for each value, the most visitors first. For whoever adds the two up in a program. `seconds` is how long all visits took together. */
export interface PastRow extends Counts { /** As in a chart: 2026-11-01T00:00. */ at?: string; /** Null when it is not known. */ value?: string | null }
export async function pastSums(site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">, { chart = false, ...asked }: Asked & { chart?: boolean } = {}): Promise<PastRow[]> {
  const params = new Params(), { from, value } = pastSql(params, site, range, asked), slot = `date_trunc('${asked.per ?? "day"}', d.day::timestamp)`;
  const by = [...(chart ? [`to_char(${slot}, 'YYYY-MM-DD"T"HH24:MI') as at`] : []), ...(asked.list ? [`${value} as value`] : [])];
  return ask<PastRow>(site.id, `select ${[...by, SUMS].join(", ")} from ${from}${by.length ? ` group by ${by.map((_, i) => i + 1).join(", ")} order by ${chart ? "1, " : ""}visitors desc, pageviews desc${asked.list ? `, ${chart ? 2 : 1}` : ""}` : ""}`, params.values);
}

/** Who counted which days of a period, the oldest first, for a line under the chart. Empty when all of it are visits. */
export async function whoCounted(site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">): Promise<{ source: Source; days: Days }[]> {
  const [first, last] = wholeDays(range, site.timezone);
  return last < first ? [] : counted(site, first, last);
}
async function counted(site: Pick<Site, "id">, first: string, last: string): Promise<{ source: Source; days: Days }[]> {
  const rows = await ask<{ source: Source; from: string; to: string }>(site.id, `select i.source, lower(r.days)::text as from, (upper(r.days) - 1)::text as to from frondsight.imports i
    cross join lateral unnest(coalesce(i.days, datemultirange(daterange(i.first_day, i.last_day, '[]')))) as r (days) where i.site_id = $1 and i.ready and r.days && daterange($2, $3, '[]') order by 2`, [site.id, first, last]);
  return rows.map(({ source, from, to }) => ({ source, days: shared([[from, to]], [[first, last]]) }));
}

/** What a report has to say about the days that it did not count from visits. */
export interface Told {
  /** Days that are in the numbers as sums, by who counted them. */ counted: { source: Source; days: Days }[];
  /** Days of ours that were added up ahead, because the period is long. */ ahead: Days;
  /** Days that have nothing but sums, and those cannot say what was asked for. Their visitors are missing, which is not the same as none. */ missing: Days;
  /** Days whose visits are deleted, and that have nothing in their place. Whoever came then is missing. */ lost: Days; /** The first day after them, which can be after the period. */ lostUntil?: string;
  /** How many visitors these sums have in a row for the rest, so nobody knows whether the filters fit them. */ unplaced?: number;
  /** The days on which that is everybody. */ blank?: Days;
}
/**
 * What is too small for a row of its own is in none, and on a quiet day neither country nor device is kept. So a filter for Sweden
 * finds nobody there, which is not the same as nobody from Sweden. A value that has its row on a day has all its visitors of that day in it.
 */
async function unplaced(site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">, filters: Filters, ahead: string | null): Promise<Pick<Told, "unplaced" | "blank">> {
  const tests = testsOf(filters), asked = tests.filter(({ key }) => key !== "channel"), only = tests.length === 1 && asked[0]?.test === "is" && PLACE[asked[0].key]![1] === "value" ? asked[0] : null;
  const params = new Params(), { from } = pastSql(params, site, range, { list: tests[0].key, ahead });
  // The rest of a source still has its channel, unless another tool did not tell it.
  const channel = asked.length ? tests.filter(({ key }) => key === "channel").map(test => `(d.channel is null or ${passes(params, "d.channel", test)})`) : ["d.channel is null"];
  const lone = only ? [`(select count(*) from frondsight.imported k where k.site_id = d.site_id and k.kind = d.kind and k.day = d.day and k.import_id = d.import_id and not k.rest and ${passes(params, "k.value", only)}) < ${params.add(only.values.length)}::int`] : [];
  const rows = await ask<{ day: string; n: number; alone: boolean }>(site.id, `select d.day::text as day, sum(d.visitors)::bigint as n, not exists (select 1 from frondsight.imported k where k.site_id = d.site_id and k.kind = d.kind and k.day = d.day and k.import_id = d.import_id and not k.rest) as alone
    from ${[from, "d.rest", ...channel, ...lone].join(" and ")} group by d.site_id, d.kind, d.import_id, d.day`, params.values), blank = joined(rows.filter(({ alone }) => alone).map(({ day }) => [day, day]));
  return rows.length ? { unplaced: rows.reduce((sum, { n }) => sum + Number(n), 0), ...(blank.length ? { blank } : {}) } : {};
}

/** The same choice as in `pastSql`, in words that a page and a program can show. */
export async function toldBy(site: Pick<Site, "id" | "timezone">, range: Pick<Range, "from" | "to">, asked: Asked = {}): Promise<Told> {
  const [first, last] = wholeDays(range, site.timezone), begins = isoDate(range.from, site.timezone), ends = isoDate(new Date(range.to.getTime() - 1), site.timezone);
  const [all, ahead, home] = await Promise.all([counted(site, begins, ends), aheadTo(site, range, asked), askOne<{ timezone: string; lost_until: Date | null }>(site.id, "select timezone, lost_until from frondsight.sites where id = $1", [site.id])]);
  const kind = home?.timezone === site.timezone ? kindFor(asked.filters ?? {}, asked.per ?? "day", asked.list) : null, whole: Days = last < first ? [] : [[first, last]];
  const told = all.map(({ source, days }) => ({ source, days: kind && (source !== "own" || kind !== "host") ? shared(days, whole) : [] })).filter(({ days }) => days.length);
  const inside = told.flatMap(({ days }) => days), start = all.filter(({ source }) => source === "own").flatMap(({ days }) => days);
  const filters = asked.filters ?? {}, rest = (told.length || ahead) && testsOf(filters).length ? await unplaced(site, range, filters, ahead) : {};
  const until = home?.lost_until ? isoDate(home.lost_until, site.timezone) : "", lost = without(until <= begins ? [] : [[begins, until <= ends ? moveDay(until, -1) : ends]], all.flatMap(({ days }) => days));
  return { counted: told, ahead: ahead ? without([[first, ahead]], start) : [], missing: without(all.flatMap(({ days }) => days), inside), lost, ...(lost.length ? { lostUntil: until } : {}), ...rest };
}
