import { chancesOf, type Chance } from "../insights/chances.ts";
import { goalIn, resultsOf, type Result } from "../aim.ts";
import { Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import { plural, type Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { accountName } from "../names.ts";
import { isProvider } from "../payments/names.ts";
import { withPayers, type Payer } from "../payments/payer.ts";
import type { PaidUntil } from "../payments/soon.ts";
import { mayName, placeName, placeOf } from "../places/show.ts";
import { setupState } from "../setup.ts";
import type { Viewer } from "../share/view.ts";
import { isLasting, visitorLook, visitorName, type Look } from "../visitor.ts";
import { ask, askOne } from "./ask.ts";
import { DIMENSIONS, eventsIn, filterSql, meanwhile, NONE, notExcluded, placeIn, testsOf, type FilterKey, type Filters } from "./filters.ts";
import { noMoney } from "./meaning.ts";
import { outcomes } from "./outcomes.ts";
import { visitorsSql } from "./people.ts";
import { periodOf } from "./period.ts";
import { isoDate } from "./range.ts";
import { whom } from "./whom.ts";

/**
 * Who is on the site at this moment. Whoever did something in the last five minutes counts as there, because a page that is
 * only being read sends nothing. All of it can be narrowed to one page, one source, one country and so on, or to one visit.
 */
export const PRESENT = "5 minutes";
/** Of each list the largest, of the people the latest, and of the places those with the most people. */
export const LISTED = 8, PEOPLE = 100, PLACES = 300, EVENTS = 40;
/** Among how many of the latest visits it looks for those that pass a filter. */
const LOOKED = 5_000;
/** Which events the log shows. A signup or a payment would go under among the pages that are opened meanwhile, so each kind has its own latest ones. */
export const LOGS = { all: "All", events: "Events", signups: "Signups", payments: "Payments" } as const;
export type LogOf = keyof typeof LOGS;
/** How many visits of one person are counted. */
const VISITS = 1_000;
const STEP = 15 * 60_000, HOURS = 8, PROPS = 6, LONG = 80;

/** One row of a list. `key` is the filter that a click on it sets, and without one it cannot be clicked. */
export interface LiveCount { value: string | null; visitors: number; key?: FilterKey }
export type LiveList = "page" | "source" | "channel" | "country" | "device" | "browser";
/** Where somebody is, as close as it may be said of a single visit. Without lat and lon only the country is known. */
export interface LivePlace { country: string | null; name: string; lat?: number; lon?: number; visitors: number; /** When somebody did something there for the last time. */ last: string }
export interface LiveMoment { at: string; visitors: number; lists: Record<LiveList, LiveCount[]>; places: LivePlace[] }
export interface LivePerson {
  /** The visit, and not the visitor. */ id: string;
  name: string; look: Look; /** They agreed to be recognised, so the name stays the same tomorrow. */ lasting: boolean;
  account: { id: string; name: string } | null; page: string | null; source: string | null; channel: string; country: string | null; place: string;
  device: string | null; browser: string | null; os: string | null; since: string; last: string; pages: number; /** What they did besides opening pages. */ events: number;
  /** How many visits they have made by now, with this one, as far as they were recognised. Only of those who are here. */ visits?: number;
  /** How likely they are to pay. Only where something is known about it, and only in lists that look it up. */ chance?: Chance;
  /** The last thing they did besides opening pages, also when a server or a payment company told of it. Only of those who are here. */ lastEvent?: Pick<LiveEvent, "name" | "ts" | "amount" | "currency">;
}
export interface LiveEvent {
  id: number; ts: string; name: string; source: string; path: string | null; country: string | null; device: string | null;
  /** The visit it belongs to, and the name that this visitor has here. */ visit: string | null; who: string | null; account: { id: string; name: string } | null;
  props: Record<string, string>; /** Left out for whoever may not see money. */ amount?: number | null; currency?: string | null; /** A payment that came by itself, and not from somebody at work. */ renewal?: true;
  /** Who it was, as the payment provider knows them. Only for whoever may see both accounts and money. */ payer?: Payer;
}
export interface LiveNow extends LiveMoment {
  /** Visitors in each of the last 30 minutes, the oldest first. */ minutes: number[];
  /** How fresh the payments are, where a provider is connected and whoever looks may see money. Only the page has it. */ paid?: PaidUntil | null;
  /** Null where visits may not be looked at one by one. */ people: LivePerson[] | null; events: LiveEvent[] | null; /** Which events these are. */ log: LogOf; /** With filters it looks no further back than until here, on a site where a lot happens. It is there only where the list has room left, because of a full one nobody misses anything. */ since?: string;
  /** The visit that everything is narrowed to, also when it is over. */ visit?: LivePerson | null;
  /** They are not shown because the filters lead to a place where too few people live. */ few?: true;
}
/** What the page is narrowed to. A visit is known by its id and is no filter of the reports. */
export interface LiveOnly { filters?: Filters; visit?: string | null; /** Which events are listed. It narrows nothing else. */ log?: LogOf }

/** Counts for each moment in `here`, which holds one row for each visitor there. A tag says more about a source than the site that the click came from. */
const LISTS = `select at, what, value, n from (
  select h.at, v.what, v.value, count(*)::int as n, row_number() over (partition by h.at, v.what order by count(*) desc, v.value) as place
  from here h cross join lateral (values ('exit', h.exit_path), ('channel', h.channel), ('country', h.country), ('device', h.device), ('browser', h.browser), ('utm_source', h.utm_source), ('referrer', case when h.utm_source is null then h.referrer_host end)) v(what, value)
  where v.value is not null or v.what in ('country', 'device', 'browser') group by 1, 2, 3) c where place <= ${LISTED}`;
const SPOTS = `select at, country, region, city, n, last from (
  select h.at, h.country, h.region, h.city, count(*)::int as n, max(h.last_at) as last, row_number() over (partition by h.at order by count(*) desc, max(h.last_at) desc) as place
  from here h group by 1, 2, 3, 4) p where place <= ${PLACES}`;
const all = (query: string) => `(select coalesce(json_agg(x), '[]'::json) from (${query}) x)`;
interface Count { at: string; what: string; value: string | null; n: number }
interface Spot { at: string; country: string | null; region: string | null; city: string | null; n: number; last: string }

/** Tells moments apart by their time, however Postgres and JavaScript write it. */
const iso = (time: string) => new Date(time).toISOString();
const byMoment = <T extends { at: string }>(rows: T[]) => { const found = new Map<string, T[]>(); for (const row of rows) { const at = iso(row.at); found.set(at, [...(found.get(at) ?? []), row]); } return found; };

function lists(rows: Count[]): Record<LiveList, LiveCount[]> {
  const of = (...keys: FilterKey[]) => rows.filter(row => keys.includes(row.what as FilterKey)).sort((a, b) => b.n - a.n || String(a.value).localeCompare(String(b.value))).slice(0, LISTED).map(row => ({ value: row.value, visitors: row.n, key: row.what as FilterKey }));
  return { page: of("exit"), source: of("utm_source", "referrer"), channel: of("channel"), country: of("country"), device: of("device"), browser: of("browser") };
}

export const called = ({ country, region, city }: { country: string | null; region?: string; city?: string }) => (country ? placeName(city ? { country, city } : { country, region }) : "Unknown place");
/** Several cities can be one place here, because only large ones may be named. */
function places(rows: Spot[]): LivePlace[] {
  const found = new Map<string, LivePlace>();
  for (const { n, last, ...spot } of rows) {
    const place = placeOf(spot), name = called(place), key = `${place.country} ${name}`, there = found.get(key), when = iso(last);
    if (there) { there.visitors += n; if (when > there.last) there.last = when; }
    else found.set(key, { country: place.country, name, ...(place.region || place.city ? { lat: place.lat, lon: place.lon } : {}), visitors: n, last: when });
  }
  return [...found.values()].sort((a, b) => b.visitors - a.visitors || (a.name < b.name ? -1 : 1));
}

/** Everything that a visit has to pass. `s` is the row of the visit. */
const passed = (params: Params, site: Site, { filters = {}, visit }: LiveOnly) => ["true", ...filterSql(params, site.id, filters), ...(visit ? [`s.id = ${params.add(visit)}`] : [])].join(" and ");
const isNarrow = ({ filters = {}, visit }: LiveOnly) => !!visit || testsOf(filters).length > 0;

/** `s` is the row of a visit, `a` its account. Only the one property that names the account is read, because all of them can be a lot. */
export const person = (label: string) => `s.id, s.visitor_id, s.account_id, a.props ->> ${label} as label, s.exit_path, s.channel, coalesce(s.utm_source, s.referrer_host) as source, s.country, s.region, s.city, s.device, s.browser, s.os, s.started_at, s.last_at, s.pageviews, s.custom_events`;
export type PersonRow = Record<"id" | "visitor_id" | "channel" | "started_at" | "last_at", string> & Record<"account_id" | "label" | "exit_path" | "source" | "country" | "region" | "city" | "device" | "browser" | "os", string | null> & Record<"pageviews" | "custom_events", number> & { visits?: number; last_event?: { name: string; ts: string; revenue: number | null; currency: string | null } | null };
const accountOf = (site: Site, viewer: Viewer, id: string | null, label: string | null) => (id && viewer.accounts ? { id, name: accountName(site, id, site.account_label_prop ? { [site.account_label_prop]: label } : null) } : null);
export const toPerson = (site: Site, viewer: Viewer, row: PersonRow): LivePerson => ({
  id: row.id, name: visitorName(row.visitor_id), look: visitorLook(row.visitor_id), lasting: isLasting(row.visitor_id), account: accountOf(site, viewer, row.account_id, row.label),
  page: row.exit_path, source: row.source, channel: row.channel, country: row.country, place: called(placeOf(row)), device: row.device, browser: row.browser, os: row.os,
  since: iso(row.started_at), last: iso(row.last_at), pages: row.pageviews, events: row.custom_events, ...(row.visits === undefined ? {} : { visits: row.visits }),
  ...(row.last_event ? { lastEvent: { name: row.last_event.name, ts: iso(row.last_event.ts), ...(viewer.money && row.last_event.revenue !== null && row.last_event.currency ? { amount: row.last_event.revenue, currency: row.last_event.currency } : {}) } } : {}),
});

/** Who paid, for whoever may ask the provider about it. */
export const payersIn = <E extends { source: string; props?: Record<string, unknown> | null }>(site: Site, viewer: Viewer, rows: E[]): Promise<E[]> => (viewer.accounts && viewer.money ? withPayers(site.id, rows) : Promise.resolve(rows));
/** Of a payment: ids that only the provider knows, and what is noted here to find its visit. Both say nothing to whoever reads along. */
export const HIDDEN = new Set(["customer", "payment", "subscription", "invoice", "guess", "total", "charge", "via"]);
const words = (value: unknown) => { const text = typeof value === "object" && value !== null ? JSON.stringify(value) : String(value); return text.length > LONG ? `${text.slice(0, LONG)}…` : text; };
export function toEvent(site: Site, viewer: Viewer, row: Record<string, any>): LiveEvent {
  const props = Object.entries((row.props ?? {}) as Record<string, unknown>), paid = isProvider(row.source);
  return {
    id: row.id, ts: iso(row.ts), name: row.name, source: row.source, path: row.path, country: row.country, device: row.device, visit: row.session_id, who: row.visitor_id ? visitorName(row.visitor_id) : null, account: accountOf(site, viewer, row.account_id, row.label),
    // Whoever may not see accounts gets no properties either, because a site can write anything into them.
    props: viewer.accounts ? Object.fromEntries(props.filter(([key]) => !paid || key !== "reason" && !HIDDEN.has(key)).slice(0, PROPS).map(([key, value]) => [key, words(value)])) : {},
    ...(viewer.money ? { amount: row.revenue === null ? null : Number(row.revenue), currency: row.currency } : {}), ...(paid && row.props?.reason === "renewal" ? { renewal: true as const } : {}),
    ...(row.payer && viewer.accounts && viewer.money ? { payer: row.payer } : {}),
  };
}

/**
 * Everything that happened in visit `s`: what the page sent, and what a server, a database or a payment company told of the account
 * in the meantime. The filter "Event in the visit" goes by the same rule. Whoever may see no customers hears of no payment.
 */
export const happened = (viewer: Viewer, columns: string) => `(select ${columns} from frondsight.events e where e.session_id = s.id and e.site_id = s.site_id${viewer.accounts ? `
  union all select ${columns} from frondsight.events e where ${meanwhile("e", "s")}` : ` and ${noMoney("e")}`})`;
/** How many visits the person of visit `s` has made, by what they are known as there. */
const soFar = (viewer: Viewer) => { const by = (column: string) => `(select count(*)::int from (select 1 from frondsight.sessions v where v.site_id = s.site_id and v.${column} = s.${column} limit ${VISITS}) v)`; return viewer.accounts ? `case when s.user_id is not null then ${by("user_id")} when s.account_id is not null then ${by("account_id")} else ${by("visitor_id")} end` : by("visitor_id"); };

/** The last event of visit `s` that is no page. The latest events of the site are no place to look for it: there it goes under as soon as others open pages. */
const lastAct = (viewer: Viewer, seen: string) => `(select to_json(d) from (select e.name, e.ts, e.revenue::float8 as revenue, e.currency from ${happened(viewer, "e.*")} e where e.name <> '$pageview' and e.ts <= now() + interval '1 minute' and ${notExcluded("e")}${seen} order by e.ts desc, e.id desc limit 1) d)`;

/** Whether visits may be looked at one by one: by whoever asks, and on this site at all. */
export const mayFollow = (site: Site, viewer: Viewer) => viewer.visits && site.single_visits;
/** Where few people live, whoever looks at a single visit from there could guess who it was. So a filter that leads to such a place shows sums only. */
export const namesAll = (filters: Filters = {}) => testsOf(filters).every(({ key, test, values }) => (key !== "region" && key !== "city") || (test === "is" && values.every(value => value !== NONE && mayName(placeIn(key, value)))));
/** What an answer depends on besides the site, so that nobody gets what was worked out for somebody who may see more. */
const asked = (what: string, viewer: Viewer, only: LiveOnly = {}) => JSON.stringify([`live ${what}`, viewer.visits, viewer.accounts, viewer.money, testsOf(only.filters ?? {}).map(({ name, values }) => [name, values]), only.visit ?? null, only.log ?? "all"]);

/** Now. Everybody who looks at the same view within two seconds gets the same answer. */
export const liveNow = (site: Site, viewer: Viewer, given: LiveOnly = {}): Promise<LiveNow> => kept(site.id, asked("now", viewer, given), 2, async () => {
  // Whoever may not see money cannot ask for payments alone either.
  const [filters, hidden] = await Promise.all([whom(site, viewer, given.filters ?? {}), hiddenEvents(site.id)]), only = { ...given, filters }, kind: LogOf = given.log === "payments" && !viewer.money ? "events" : given.log ?? "all";
  const may = mayFollow(site, viewer), follow = may && namesAll(only.filters), narrow = isNarrow(only), label = site.account_label_prop ?? "", here = new Params(), times = new Params(), log = new Params();
  // What the team hid is noise to them. Of a single visit they see everything, as on its own page.
  const unhidden = (params: Params) => (hidden.size && !only.visit ? ` and not (e.name = any(${params.add([...hidden])}))` : "");
  // Of each visitor the visit that they are in, and only then the filters. The other way round somebody who went on to another page would still be on the first one.
  const site1 = here.add(site.id), present = `select now() as at, s.* from (select distinct on (s.visitor_id) s.* from frondsight.sessions s
    where s.site_id = ${site1} and s.last_at > now() - interval '${PRESENT}' and ${notExcluded("s")} order by s.visitor_id, s.last_at desc, s.id) s where ${passed(here, site, only)}`;
  const site2 = times.add(site.id), minutes = `select floor(extract(epoch from now() - e.ts) / 60)::int as ago, count(distinct e.visitor_id)::int as n from frondsight.events e
    ${narrow ? `join frondsight.sessions s on s.id = e.session_id and ${passed(times, site, only)}` : ""}
    where e.site_id = ${site2} and e.ts > now() - interval '30 minutes' and e.ts <= now() and e.source = 'browser' and e.visitor_id is not null and ${notExcluded("e")} group by 1`;
  // How far back it looks has an end, or a filter that hardly anybody matches goes through a whole day of a large site.
  const day = Date.now() - 24 * 3_600_000, far = follow && narrow && !only.visit ? await askOne<{ at: Date | null }>(site.id, "select (select s.last_at from frondsight.sessions s where s.site_id = $1 and s.last_at > $2 order by s.last_at desc offset $3 limit 1) as at", [site.id, new Date(day), LOOKED]) : undefined;
  const site3 = log.add(site.id), name3 = log.add(label), columns = `e.id, e.ts, e.name, e.source, e.path, e.country, e.device, e.session_id, e.visitor_id, e.account_id, e.props, e.revenue, e.currency, a.props ->> ${name3} as label`, account = "left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id";
  const wanted = kind === "all" ? `true${unhidden(log)}` : kind === "signups" ? `e.name = ${log.add(site.signup_event)}` : kind === "payments" ? "e.revenue is not null" : `e.name <> '$pageview'${unhidden(log)}`, from = new Date(Math.max(day, far?.at?.getTime() ?? 0)), late = `${wanted} and e.ts <= now() + interval '1 minute' and ${notExcluded("e")}${viewer.accounts ? "" : ` and ${noMoney("e")}`} order by e.ts desc, e.id desc limit ${EVENTS}`;
  const events = only.visit ? `select ${columns} from frondsight.sessions s cross join lateral ${happened(viewer, "e.*")} e ${account} where s.last_at > now() - interval '24 hours' and ${passed(log, site, only)} and s.site_id = ${site3} and ${late}`
    // An event without a visit passes as it does in every other report: by what its account took along.
    : narrow ? `select ${columns} from ${eventsIn(log, site.id, from, new Date(day + 25 * 3_600_000), only.filters, ` ${account}`)} and e.site_id = ${site3} and ${late}`
    // Pages are most of what happens, so the latest of everything else are found name by name, and not by going through the pages.
    : kind === "events" ? `with recursive names as ((select name, 1 as n from frondsight.events where site_id = ${site3} order by name limit 1)
      union all select (select e.name from frondsight.events e where e.site_id = ${site3} and e.name > names.name order by e.name limit 1), n + 1 from names where names.name is not null and n < 2000)
      select ${columns} from names cross join lateral (select * from frondsight.events e where e.site_id = ${site3} and e.name = names.name and e.ts > now() - interval '24 hours' and e.ts <= now() + interval '1 minute' order by e.ts desc, e.id desc limit ${2 * EVENTS}) e ${account} where ${late}`
    : `select ${columns} from frondsight.events e ${account} where e.site_id = ${site3} and e.ts > now() - interval '24 hours' and ${late}`;
  const [now, bars, latest, picked] = await Promise.all([
    askOne<{ at: Date; visitors: number; counts: Count[]; spots: Spot[]; people: PersonRow[] | null }>(site.id, `with here as materialized (${present})
      select now() as at, (select count(*)::int from here) as visitors, ${all(LISTS)} as counts, ${all(SPOTS)} as spots,
        ${follow ? all(`select ${person(here.add(label))}, ${soFar(viewer)} as visits, ${lastAct(viewer, unhidden(here))} as last_event from here s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id order by s.last_at desc, s.id limit ${PEOPLE}`) : "null::json"} as people`, here.values),
    ask<{ ago: number; n: number }>(site.id, minutes, times.values), follow ? ask<{ source: string; props: Record<string, unknown> }>(site.id, events, log.values).then(rows => payersIn(site, viewer, rows)) : null,
    follow && only.visit ? askOne<PersonRow>(site.id, `select ${person("$3")}, ${soFar(viewer)} as visits, ${lastAct(viewer, "")} as last_event from frondsight.sessions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id where s.site_id = $1 and s.id = $2 and ${notExcluded("s")}`, [site.id, only.visit, label]) : null,
  ]);
  const each = Array.from({ length: 30 }, () => 0);
  for (const row of bars) if (row.ago >= 0 && row.ago < 30) each[29 - row.ago] = row.n;
  const people = now!.people?.map(row => toPerson(site, viewer, row)) ?? null, alone = picked ? toPerson(site, viewer, picked) : null, chances = await chancesOf(site, viewer, [...people ?? [], ...(alone ? [alone] : [])]);
  for (const somebody of [...people ?? [], ...(alone ? [alone] : [])]) { const chance = chances.get(somebody.id); if (chance) somebody.chance = chance; }
  return {
    at: iso(now!.at as unknown as string), visitors: now!.visitors, lists: lists(now!.counts), places: places(now!.spots), minutes: each,
    people, events: latest?.map(row => toEvent(site, viewer, row)) ?? null, log: kind, ...(far?.at && (latest?.length ?? EVENTS) < EVENTS ? { since: iso(from as unknown as string) } : {}),
    ...(only.visit && follow ? { visit: alone } : {}), ...(may && !follow ? { few: true as const } : {}),
  };
});

/** The small number in the menu. Every open tab asks for it, so it costs as little as it can. */
export const liveBrief = (site: Site): Promise<{ visitors: number; minutes: number[] }> => kept(site.id, "live brief", 5, async () => {
  const [now, bars] = await Promise.all([
    askOne<{ n: number }>(site.id, `select count(distinct s.visitor_id)::int as n from frondsight.sessions s where s.site_id = $1 and s.last_at > now() - interval '${PRESENT}' and ${notExcluded("s")}`, [site.id]),
    ask<{ ago: number; n: number }>(site.id, `select floor(extract(epoch from now() - e.ts) / 60)::int as ago, count(distinct e.visitor_id)::int as n from frondsight.events e
      where e.site_id = $1 and e.ts > now() - interval '30 minutes' and e.ts <= now() and e.source = 'browser' and e.visitor_id is not null and ${notExcluded("e")} group by 1`, [site.id]),
  ]), minutes = Array.from({ length: 30 }, () => 0);
  for (const row of bars) if (row.ago >= 0 && row.ago < 30) minutes[29 - row.ago] = row.n;
  return { visitors: now!.n, minutes };
});

/** What a visit can be narrowed by, besides the page that it was on: what it says, and who it was. */
const TRAITS = [...new Set(Object.values(DIMENSIONS).flatMap(({ column }) => (column && column !== "exit_path" ? [column as string] : [])).concat("campaign_id", "visitor_id", "user_id", "account_id"))];
/** What the past is read as: sums that say nothing of a single visitor. */
const SUMS: Viewer = { kind: "member", role: null, money: false, visits: false, accounts: false };
/** The last eight hours in steps of a quarter, worked out in one go and at most once a minute. Who it was is not part of it. */
export const liveHistory = (site: Site, given: Pick<LiveOnly, "filters"> = {}, now = new Date()): Promise<LiveMoment[]> => kept(site.id, asked(`history ${Math.floor(now.getTime() / STEP)}`, SUMS, given), 60, async () => {
  const only = { filters: await whom(site, SUMS, given.filters ?? {}) };
  const params = new Params(), to = Math.floor(now.getTime() / STEP) * STEP, from = to - HOURS * 3_600_000, id = params.add(site.id), start = params.add(new Date(from)), end = params.add(new Date(to));
  // The last page of a visit is, at that moment, the page of the last thing they had done by then. The windows never touch, so
  // whatever happened belongs to one moment at most, and the visits it belongs to are among those that ended after the first one.
  const found = await askOne<{ steps: { at: string; n: number }[]; counts: Count[]; spots: Spot[] }>(site.id, `
    with here as materialized (select s.* from (
      select distinct on (e.at, e.visitor_id) e.at, s.id, s.site_id, e.ts as last_at, coalesce(e.path, s.exit_path) as exit_path, ${TRAITS.map(column => `s.${column}`).join(", ")}
      from (select e.*, date_bin('15 minutes', e.ts - interval '1 microsecond', ${start}::timestamptz) + interval '15 minutes' as at from frondsight.events e
        where e.site_id = ${id} and e.ts > ${start}::timestamptz - interval '${PRESENT}' and e.ts <= ${end} and e.source = 'browser' and e.visitor_id is not null) e
      join frondsight.sessions s on s.id = e.session_id and s.site_id = ${id} and s.last_at > ${start}::timestamptz - interval '${PRESENT}' and ${notExcluded("s")}
      where e.ts > e.at - interval '${PRESENT}'
      order by e.at, e.visitor_id, e.ts desc, e.id desc) s where ${passed(params, site, only)})
    select ${all("select at, count(*)::int as n from here group by 1")} as steps, ${all(LISTS)} as counts, ${all(SPOTS)} as spots`, params.values);
  const steps = byMoment(found!.steps), counts = byMoment(found!.counts), spots = byMoment(found!.spots);
  return Array.from({ length: (HOURS * 3_600_000) / STEP + 1 }, (_, i) => { const at = new Date(from + i * STEP).toISOString(); return { at, visitors: steps.get(at)?.[0].n ?? 0, lists: lists(counts.get(at) ?? []), places: places(spots.get(at) ?? []) }; });
});

export interface LiveToday { visitors: number; pageviews: number; /** What came of the visits since midnight, without amounts for whoever may not see them. */ results: (Pick<Result, "key" | "label" | "unit"> & { value: number })[]; currency: string }
/** What today has brought so far, for a screen on the wall. */
export const liveToday = (site: Site, viewer: Viewer): Promise<LiveToday> => kept(site.id, asked(`today ${isoDate(new Date(), site.timezone)}`, viewer), 60, async () => {
  const [range, any] = await Promise.all([periodOf(site, { range: "today" }), setupState(site)]), goal = goalIn(undefined, site.aim), results = resultsOf(any, plural(site.account_noun), goal, await titles(site.id)).filter(result => viewer.money || (result.unit === "count" && result.key !== "customers"));
  const [visits, came] = await Promise.all([
    askOne<{ visitors: number; pageviews: number }>(site.id, `select ${visitorsSql("s")}::int as visitors, coalesce(sum(s.pageviews), 0)::int as pageviews from frondsight.sessions s where s.site_id = $1 and s.started_at >= $2 and ${notExcluded("s")}`, [site.id, range.from]),
    results.length ? outcomes(site, range, { goal }) : null,
  ]);
  return { ...visits!, results: results.map(({ key, label, unit }) => ({ key, label, unit, value: came!.totals[key] })), currency: site.currency };
});
