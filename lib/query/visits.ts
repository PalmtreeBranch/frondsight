import { isUuid, Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { duration } from "../format.ts";
import { chancesOf } from "../insights/chances.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { placeOf } from "../places/show.ts";
import type { Viewer } from "../share/view.ts";
import { openTimes, tell, type StoryEntry, type StoryLater } from "../story.ts";
import { isLasting } from "../visitor.ts";
import { ask, askOne } from "./ask.ts";
import { eventTitle, type Titles } from "./conditions.ts";
import { filterSql, LATE, meanwhile, notExcluded, testsOf, type Filters } from "./filters.ts";
import { mayFollow, namesAll, payersIn, person, toEvent, toPerson, type LiveEvent, type LivePerson, type PersonRow } from "./live.ts";

export const PER_PAGE = 50;
/** One question looks at no more visits than this. A filter that hardly anybody matches would go through all of them. */
const LOOKED = 50_000;
/** Of one visit so many events are shown, and so many other visits. */
const ENTRIES = 500, OTHERS = 20, DID = 3;
const NEWEST = "s.started_at desc, s.id desc";

export interface Visit extends LivePerson { entry: string | null; campaign: string | null; /** What they did, each once, in the order in which it happened first. */ did: string[]; /** What else they did. */ more: number; /** What the account has paid in all. Null without an account, and for whoever may not see money. */ paid: number | null; /** Who signed in, for whoever may see accounts. */ user: string | null; /** When it happened, and how many seconds into the visit, where the list is about one event. */ doneAt?: string; secondsToIt?: number }
export interface Visits {
  /** Null where visits may not be looked at one by one. */ visits: Visit[] | null;
  /** The filter leads to a place where few people live, so that a single visit from there could tell who it was. */ few?: true;
  /** The visit after which the next page begins. */ next: string | null; /** It stopped looking there, though there may be older ones that match. */ until?: string;
}
type VisitRow = PersonRow & { entry_path: string | null; campaign: string | null; names: string[]; paid: number | null; user_id: string | null; done?: Date | null };

const toVisit = (site: Site, viewer: Viewer, row: VisitRow, called: Titles): Visit => {
  const done = [...new Set(row.names.map(name => eventTitle(name, called)))];
  return { ...toPerson(site, viewer, row), entry: row.entry_path, campaign: row.campaign, did: done.slice(0, DID), more: Math.max(0, done.length - DID), paid: row.account_id && viewer.accounts && viewer.money ? row.paid ?? 0 : null, user: viewer.accounts ? row.user_id : null, ...(row.done ? { doneAt: new Date(row.done).toISOString(), secondsToIt: Math.max(0, Math.round((new Date(row.done).getTime() - new Date(row.started_at).getTime()) / 1000)) } : {}) };
};
/**
 * Everything that happened in visit `s`: what the page sent, and what a server, a database or a payment company told of the account
 * in the meantime. The filter "Event in the visit" goes by the same rule.
 */
const happened = (viewer: Viewer, columns: string) => `(select ${columns} from frondsight.events e where e.session_id = s.id and e.site_id = s.site_id${viewer.accounts ? `
  union all select ${columns} from frondsight.events e where ${meanwhile("e", "s")}` : ""})`;
/** What stands beside a visit in a list: what was done in it, and what its account has paid. */
const beside = (site: Site, viewer: Viewer, params: Params) => `s.entry_path, s.user_id, s.utm_campaign as campaign,
  (select coalesce(json_agg(name order by first, name), '[]'::json) from (select e.name, min(e.ts) as first from ${happened(viewer, "e.name, e.ts")} e where e.name <> '$pageview' group by 1) d) as names,
  ${viewer.money && viewer.accounts ? `(select sum(e.revenue)::float8 from frondsight.events e where e.site_id = s.site_id and e.account_id = s.account_id and e.revenue is not null and e.currency = ${params.add(site.currency)})` : "null::float8"} as paid`;

/** The one event that a list is about, so that it can say when that happened. */
export const aboutOne = (filters: Filters): string | null => { const asked = testsOf(filters).filter(({ key }) => key === "event"); return asked.length === 1 && asked[0].test === "is" && asked[0].values.length === 1 ? asked[0].values[0] : null; };
/** Whose visits a list is narrowed to, by ids that are no filter of the reports. */
export interface Whose { account?: string; user?: string; /** The lasting id of a browser. */ visitor?: string }

/** Single visits, the latest first. `after` is the last visit of the page before, so that new visits move nothing. */
export async function listVisits(site: Site, viewer: Viewer, range: { from: Date; to: Date }, filters: Filters = {}, { after, account, user, visitor, limit = PER_PAGE }: Whose & { after?: string; limit?: number } = {}): Promise<Visits> {
  if (!mayFollow(site, viewer)) return { visits: null, next: null };
  if (!namesAll(filters)) return { visits: [], few: true, next: null };
  // Whoever is asked for and cannot be looked for has no visits here. Those of everybody would stand under that name.
  if ((account || user) && !viewer.accounts || visitor && !isLasting(visitor)) return { visits: [], next: null };
  // As text, because a date here knows milliseconds and one in the database microseconds.
  const last = after && isUuid(after) ? await askOne<{ at: string }>(site.id, "select started_at::text as at from frondsight.sessions where site_id = $1 and id = $2", [site.id, after]) : undefined;
  const near = (params: Params, from: string) => [`s.site_id = ${params.add(site.id)}`, `s.started_at >= ${from}`, `s.started_at < ${params.add(range.to)}`, ...(last ? [`(s.started_at, s.id) < (${params.add(last.at)}::timestamptz, ${params.add(after)}::uuid)`] : []), ...(account ? [`s.account_id = ${params.add(account)}`] : []), ...(user ? [`s.user_id = ${params.add(user)}`] : []), ...(visitor ? [`s.visitor_id = ${params.add(visitor)}`] : [])].join(" and ");
  const params = new Params(), one = aboutOne(filters), from = params.add(range.from), label = params.add(site.account_label_prop ?? ""), tests = [notExcluded("s"), ...filterSql(params, site.id, filters, "s", from)].join(" and ");
  const rows = await ask<VisitRow>(site.id, `with page as materialized (select s.* from (select s.* from frondsight.sessions s where ${near(params, from)} order by ${NEWEST} limit ${LOOKED}) s where ${tests} order by ${NEWEST} limit ${limit + 1})
    select ${person(label)}, ${beside(site, viewer, params)}${one ? `, (select min(e.ts) from ${happened(viewer, "e.name, e.ts")} e where e.name = ${params.add(one)}) as done` : ""} from page s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id order by ${NEWEST}`, params.values);
  const called = await titles(site.id), visits = rows.slice(0, limit).map(row => toVisit(site, viewer, row, called)), chances = await chancesOf(site, viewer, visits);
  for (const visit of visits) { const chance = chances.get(visit.id); if (chance) visit.chance = chance; }
  if (rows.length > limit) return { visits, next: visits[visits.length - 1].id };
  const rest = new Params(), end = await askOne<{ id: string; at: Date }>(site.id, `select s.id, s.started_at as at from frondsight.sessions s where ${near(rest, rest.add(range.from))} order by ${NEWEST} offset ${LOOKED - 1} limit 1`, rest.values);
  return end ? { visits, next: end.id, until: end.at.toISOString() } : { visits, next: null };
}

export interface VisitEntry { id: number; at: string; name: string; title: string; path: string | null; source: string; props: Record<string, string>; amount?: number | null; currency?: string | null; payer?: LiveEvent["payer"]; /** For how many seconds a page was open, as far as it can be told. */ open: number | null }
export interface WholeVisit extends Visit {
  /** What happened, in a few sentences. */ story: string[]; entries: VisitEntry[]; /** There were more events than are shown. */ cut: boolean; /** How many. */ left: number; /** What ad platforms put on the click, where the site keeps that. */ clickIds: Record<string, string>;
  referrer: string | null; tags: { source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null }; hostname: string | null;
  /** By what somebody is known again. An id of the day can belong to several people behind one connection. */ known: StoryLater["by"]; others: LivePerson[];
}
type WholeRow = VisitRow & Record<"referrer_host" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term" | "hostname", string | null> & { click_ids: Record<string, unknown> | null };

/** One visit from its first page on, with the other visits of the same somebody. Null when it is not there, or may not be looked at. */
export async function visitOf(site: Site, viewer: Viewer, id: string): Promise<WholeVisit | null> {
  if (!mayFollow(site, viewer) || !isUuid(id)) return null;
  const params = new Params(), own = params.add(site.id), which = params.add(id), label = params.add(site.account_label_prop ?? "");
  const row = await askOne<WholeRow>(site.id, `select ${person(label)}, ${beside(site, viewer, params)}, s.referrer_host, s.utm_source, s.utm_medium, s.utm_campaign, s.utm_content, s.utm_term, s.hostname, s.click_ids
    from frondsight.sessions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id where s.site_id = ${own} and s.id = ${which} and ${notExcluded("s")}`, params.values);
  if (!row) return null;
  const called = await titles(site.id), visit = toVisit(site, viewer, row, called), account = viewer.accounts ? row.account_id : null, user = viewer.accounts ? row.user_id : null, known = account ? "account" : user ? "user" : visit.lasting ? "visitor" : "day";
  const [column, value] = account ? ["account_id", account] : user ? ["user_id", user] : ["visitor_id", row.visitor_id], same = `s.site_id = $1 and s.${column} = $2 and s.id <> $3`;
  const [events, others, later, life, [{ all }]] = await Promise.all([
    ask<Record<string, any> & { source: string }>(site.id, `select e.* from frondsight.sessions s cross join lateral ${happened(viewer, "e.id, e.ts, e.name, e.source, e.path, e.props, e.revenue, e.currency")} e where s.site_id = $1 and s.id = $2 order by e.ts, e.id limit ${ENTRIES + 1}`, [site.id, id]).then(rows => payersIn(site, viewer, rows)),
    ask<PersonRow>(site.id, `select ${person("$4")} from frondsight.sessions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id where ${same} order by ${NEWEST} limit ${OTHERS}`, [site.id, value, id, site.account_label_prop ?? ""]),
    askOne<{ visits: number; last: Date | null }>(site.id, `select count(*)::int as visits, max(s.started_at) as last from frondsight.sessions s where ${same} and s.started_at > (select started_at from frondsight.sessions where site_id = $1 and id = $3)`, [site.id, value, id]),
    account ? ask<Record<string, any>>(site.id, `select id, ts, name, source, path, props, revenue, currency, ts < $3::timestamptz as before from frondsight.events where site_id = $1 and account_id = $2 and (ts > $4::timestamptz + interval '${LATE}' or (ts > $4 and session_id is not null) or (ts < $3 and revenue > 0)) and (session_id is null or session_id <> $5)
      and (revenue is not null or name in ($6, 'lead', '${LIFECYCLE.join("', '")}')) order by ts, id limit 200`, [site.id, account, row.started_at, row.last_at, id, site.signup_event]) : [],
    ask<{ all: number }>(site.id, `select count(*)::int as all from frondsight.sessions s cross join lateral ${happened(viewer, "e.id")} e where s.site_id = $1 and s.id = $2`, [site.id, id]),
  ]);
  const shown = events.slice(0, ENTRIES), told = (event: Record<string, any>): StoryEntry => ({ at: event.ts, name: event.name, title: eventTitle(event.name, called), source: event.source, path: event.path, to: event.props?.to ?? null, lead: event.name === "lead" ? event.props?.kind ?? null : null, amount: event.revenue === null ? null : Number(event.revenue), currency: event.currency, renewal: event.props?.reason === "renewal" });
  const entries = shown.map(told), open = openTimes(entries, row.last_at);
  const chance = (await chancesOf(site, viewer, [visit])).get(visit.id);
  return {
    ...visit, ...(chance ? { chance } : {}), known, cut: events.length > ENTRIES, left: Math.max(0, all - ENTRIES), clickIds: viewer.accounts ? Object.fromEntries(Object.entries(row.click_ids ?? {}).map(([key, value]) => [key, String(value)])) : {}, referrer: row.referrer_host, hostname: row.hostname, tags: { source: row.utm_source, medium: row.utm_medium, campaign: row.utm_campaign, content: row.utm_content, term: row.utm_term },
    others: others.map(other => toPerson(site, viewer, other)),
    entries: shown.map((event, i) => { const { ts, name, source, path, props, amount, currency, payer } = toEvent(site, viewer, { ...event, session_id: id, visitor_id: null, account_id: null, label: null }); return { id: event.id, at: ts, name, title: name === "$pageview" ? path ?? "/" : eventTitle(name, called), path, source, props, ...(viewer.money ? { amount, currency } : {}), ...(payer ? { payer } : {}), open: open[i] === null ? null : Math.round(open[i]!) }; }),
    story: tell({ startedAt: row.started_at, lastAt: row.last_at, channel: row.channel, source: row.utm_source, referrer: row.referrer_host, campaign: row.utm_campaign, device: row.device, account: visit.account?.name ?? null, user, customer: life.some(event => event.before), entries, later: { by: known, visits: later?.visits ?? 0, last: later?.last ?? null, entries: life.filter(event => !event.before).map(told) } }, { site, viewer, place: placeOf(row) }),
  };
}
/** How long it took until they did what the list is about. */
export const toIt = ({ secondsToIt }: Pick<Visit, "secondsToIt">): string => (secondsToIt === undefined ? "" : secondsToIt < 1 ? "At once" : duration(secondsToIt));
/** "Here now", or how long it took. */
export const lengthOf = ({ since, last }: Pick<LivePerson, "since" | "last">, now: number): number | null => (now - Date.parse(last) < 5 * 60_000 ? null : (Date.parse(last) - Date.parse(since)) / 1_000);

/**
 * What an id that somebody typed belongs to: a visit, an account, a user, or the lasting id out of a browser, with or without its
 * first letter. A whole id only, and nobody learns of an account or a user who may not see them.
 */
export async function findId(site: Site, viewer: Viewer, given: string): Promise<{ visit: string } | Required<Pick<Whose, "account">> | Required<Pick<Whose, "user">> | Required<Pick<Whose, "visitor">> | null> {
  const id = given.trim().slice(0, 300), lasting = isLasting(id) ? id : `p${id}`;
  if (!id || !mayFollow(site, viewer)) return null;
  const [found] = await ask<{ visit: boolean; account: boolean; user: boolean; visitor: boolean }>(site.id, `select ${isUuid(id) ? "exists(select 1 from frondsight.sessions s where s.site_id = $1 and s.id = lower($2)::uuid)" : "false"} as visit, exists(select 1 from frondsight.accounts a where a.site_id = $1 and a.id = $2) as account,
    exists(select 1 from frondsight.users u where u.site_id = $1 and u.id = $2) as user, exists(select 1 from frondsight.sessions s where s.site_id = $1 and s.visitor_id = $3) as visitor`, [site.id, id, lasting]);
  if (found.visit) return { visit: id.toLowerCase() };
  if (viewer.accounts && found.account) return { account: id };
  if (viewer.accounts && found.user) return { user: id };
  return found.visitor ? { visitor: lasting } : null;
}
