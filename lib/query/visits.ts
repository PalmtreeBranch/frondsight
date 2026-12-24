import { isUuid, Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { placeOf } from "../places/show.ts";
import type { Viewer } from "../share/view.ts";
import { openTimes, tell, type StoryEntry, type StoryLater } from "../story.ts";
import { ask, askOne } from "./ask.ts";
import { humanEvent } from "./conditions.ts";
import { filterSql, notExcluded, type Filters } from "./filters.ts";
import { mayFollow, namesAll, payersIn, person, toEvent, toPerson, type LiveEvent, type LivePerson, type PersonRow } from "./live.ts";

export const PER_PAGE = 50;
/** One question looks at no more visits than this. A filter that hardly anybody matches would go through all of them. */
const LOOKED = 50_000;
/** Of one visit so many events are shown, and so many other visits. */
const ENTRIES = 500, OTHERS = 20, DID = 3;
/** Somebody pays or signs up, and the word of it comes a moment after the last page. */
const LATE = "1 minute";
const NEWEST = "s.started_at desc, s.id desc";

export interface Visit extends LivePerson { entry: string | null; campaign: string | null; /** What they did, each once, in the order in which it happened first. */ did: string[]; /** What else they did. */ more: number; /** What the account has paid in all. Null without an account, and for whoever may not see money. */ paid: number | null }
export interface Visits {
  /** Null where visits may not be looked at one by one. */ visits: Visit[] | null;
  /** The filter leads to a place where few people live, so that a single visit from there could tell who it was. */ few?: true;
  /** The visit after which the next page begins. */ next: string | null; /** It stopped looking there, though there may be older ones that match. */ until?: string;
}
type VisitRow = PersonRow & { entry_path: string | null; campaign: string | null; names: string[]; paid: number | null };

const toVisit = (site: Site, viewer: Viewer, row: VisitRow): Visit => {
  const titles = [...new Set(row.names.map(name => humanEvent(name)))];
  return { ...toPerson(site, viewer, row), entry: row.entry_path, campaign: row.campaign, did: titles.slice(0, DID), more: Math.max(0, titles.length - DID), paid: row.account_id && viewer.accounts && viewer.money ? row.paid ?? 0 : null };
};
/**
 * Everything that happened in visit `s`: what the page sent, and what a server, a database or a payment company told of the account
 * in the meantime, because they know nothing of visits. What another person of the same account did is not part of it.
 */
const happened = (viewer: Viewer, columns: string) => `(select ${columns} from frondsight.events e where e.session_id = s.id and e.site_id = s.site_id${viewer.accounts ? `
  union all select ${columns} from frondsight.events e where e.site_id = s.site_id and e.account_id = s.account_id and e.session_id is null and e.ts >= s.started_at and e.ts <= s.last_at + interval '${LATE}' and (e.user_id is null or s.user_id is null or e.user_id = s.user_id)` : ""})`;
/** What stands beside a visit in a list: what was done in it, and what its account has paid. */
const beside = (site: Site, viewer: Viewer, params: Params) => `s.entry_path, s.utm_campaign as campaign,
  (select coalesce(json_agg(name order by first, name), '[]'::json) from (select e.name, min(e.ts) as first from ${happened(viewer, "e.name, e.ts")} e where e.name <> '$pageview' group by 1) d) as names,
  ${viewer.money && viewer.accounts ? `(select sum(e.revenue)::float8 from frondsight.events e where e.site_id = s.site_id and e.account_id = s.account_id and e.revenue is not null and e.currency = ${params.add(site.currency)})` : "null::float8"} as paid`;

/** Single visits, the latest first. `after` is the last visit of the page before, so that new visits move nothing. */
export async function listVisits(site: Site, viewer: Viewer, range: { from: Date; to: Date }, filters: Filters = {}, { after, account, limit = PER_PAGE }: { after?: string; account?: string; limit?: number } = {}): Promise<Visits> {
  if (!mayFollow(site, viewer)) return { visits: null, next: null };
  if (!namesAll(filters)) return { visits: [], few: true, next: null };
  // As text, because a date here knows milliseconds and one in the database microseconds.
  const last = after && isUuid(after) ? await askOne<{ at: string }>(site.id, "select started_at::text as at from frondsight.sessions where site_id = $1 and id = $2", [site.id, after]) : undefined;
  const near = (params: Params, from: string) => [`s.site_id = ${params.add(site.id)}`, `s.started_at >= ${from}`, `s.started_at < ${params.add(range.to)}`, ...(last ? [`(s.started_at, s.id) < (${params.add(last.at)}::timestamptz, ${params.add(after)}::uuid)`] : []), ...(account && viewer.accounts ? [`s.account_id = ${params.add(account)}`] : [])].join(" and ");
  const params = new Params(), from = params.add(range.from), label = params.add(site.account_label_prop ?? ""), tests = [notExcluded("s"), ...filterSql(params, filters, "s", from)].join(" and ");
  const rows = await ask<VisitRow>(site.id, `with page as materialized (select s.* from (select s.* from frondsight.sessions s where ${near(params, from)} order by ${NEWEST} limit ${LOOKED}) s where ${tests} order by ${NEWEST} limit ${limit + 1})
    select ${person(label)}, ${beside(site, viewer, params)} from page s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id order by ${NEWEST}`, params.values);
  const visits = rows.slice(0, limit).map(row => toVisit(site, viewer, row));
  if (rows.length > limit) return { visits, next: visits[visits.length - 1].id };
  const rest = new Params(), end = await askOne<{ id: string; at: Date }>(site.id, `select s.id, s.started_at as at from frondsight.sessions s where ${near(rest, rest.add(range.from))} order by ${NEWEST} offset ${LOOKED - 1} limit 1`, rest.values);
  return end ? { visits, next: end.id, until: end.at.toISOString() } : { visits, next: null };
}

export interface VisitEntry { id: number; at: string; name: string; title: string; path: string | null; source: string; props: Record<string, string>; amount?: number | null; currency?: string | null; payer?: LiveEvent["payer"]; /** For how many seconds a page was open, as far as it can be told. */ open: number | null }
export interface WholeVisit extends Visit {
  /** What happened, in a few sentences. */ story: string[]; entries: VisitEntry[]; /** There were more events than are shown. */ cut: boolean; user: string | null;
  referrer: string | null; tags: { source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null }; hostname: string | null;
  /** By what somebody is known again. An id of the day can belong to several people behind one connection. */ known: StoryLater["by"]; others: LivePerson[];
}
type WholeRow = VisitRow & Record<"referrer_host" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term" | "hostname" | "user_id", string | null>;

/** One visit from its first page on, with the other visits of the same somebody. Null when it is not there, or may not be looked at. */
export async function visitOf(site: Site, viewer: Viewer, id: string): Promise<WholeVisit | null> {
  if (!mayFollow(site, viewer) || !isUuid(id)) return null;
  const params = new Params(), own = params.add(site.id), which = params.add(id), label = params.add(site.account_label_prop ?? "");
  const row = await askOne<WholeRow>(site.id, `select ${person(label)}, ${beside(site, viewer, params)}, s.referrer_host, s.utm_source, s.utm_medium, s.utm_campaign, s.utm_content, s.utm_term, s.hostname, s.user_id
    from frondsight.sessions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id where s.site_id = ${own} and s.id = ${which} and ${notExcluded("s")}`, params.values);
  if (!row) return null;
  const visit = toVisit(site, viewer, row), account = viewer.accounts ? row.account_id : null, user = viewer.accounts ? row.user_id : null, known = account ? "account" : user ? "user" : visit.lasting ? "visitor" : "day";
  const [column, value] = account ? ["account_id", account] : user ? ["user_id", user] : ["visitor_id", row.visitor_id], same = `s.site_id = $1 and s.${column} = $2 and s.id <> $3`;
  const [events, others, later, life] = await Promise.all([
    ask<Record<string, any> & { source: string }>(site.id, `select e.* from frondsight.sessions s cross join lateral ${happened(viewer, "e.id, e.ts, e.name, e.source, e.path, e.props, e.revenue, e.currency")} e where s.site_id = $1 and s.id = $2 order by e.ts, e.id limit ${ENTRIES + 1}`, [site.id, id]).then(rows => payersIn(site, viewer, rows)),
    ask<PersonRow>(site.id, `select ${person("$4")} from frondsight.sessions s left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id where ${same} order by ${NEWEST} limit ${OTHERS}`, [site.id, value, id, site.account_label_prop ?? ""]),
    askOne<{ visits: number; last: Date | null }>(site.id, `select count(*)::int as visits, max(s.started_at) as last from frondsight.sessions s where ${same} and s.started_at > (select started_at from frondsight.sessions where site_id = $1 and id = $3)`, [site.id, value, id]),
    account ? ask<Record<string, any>>(site.id, `select id, ts, name, source, path, props, revenue, currency, ts < $3::timestamptz as before from frondsight.events where site_id = $1 and account_id = $2 and (ts > $4::timestamptz + interval '${LATE}' or (ts > $4 and session_id is not null) or (ts < $3 and revenue > 0)) and (session_id is null or session_id <> $5)
      and (revenue is not null or name in ($6, 'lead', '${LIFECYCLE.join("', '")}')) order by ts, id limit 200`, [site.id, account, row.started_at, row.last_at, id, site.signup_event]) : [],
  ]);
  const shown = events.slice(0, ENTRIES), told = (event: Record<string, any>): StoryEntry => ({ at: event.ts, name: event.name, title: humanEvent(event.name), source: event.source, path: event.path, to: event.props?.to ?? null, lead: event.name === "lead" ? event.props?.kind ?? null : null, amount: event.revenue === null ? null : Number(event.revenue), currency: event.currency, renewal: event.props?.reason === "renewal" });
  const entries = shown.map(told), open = openTimes(entries, row.last_at);
  return {
    ...visit, user, known, cut: events.length > ENTRIES, referrer: row.referrer_host, hostname: row.hostname, tags: { source: row.utm_source, medium: row.utm_medium, campaign: row.utm_campaign, content: row.utm_content, term: row.utm_term },
    others: others.map(other => toPerson(site, viewer, other)),
    entries: shown.map((event, i) => { const { ts, name, source, path, props, amount, currency, payer } = toEvent(site, viewer, { ...event, session_id: id, visitor_id: null, account_id: null, label: null }); return { id: event.id, at: ts, name, title: name === "$pageview" ? path ?? "/" : humanEvent(name), path, source, props, ...(viewer.money ? { amount, currency } : {}), ...(payer ? { payer } : {}), open: open[i] === null ? null : Math.round(open[i]!) }; }),
    story: tell({ startedAt: row.started_at, lastAt: row.last_at, channel: row.channel, source: row.utm_source, referrer: row.referrer_host, campaign: row.utm_campaign, device: row.device, account: visit.account?.name ?? null, user, customer: life.some(event => event.before), entries, later: { by: known, visits: later?.visits ?? 0, last: later?.last ?? null, entries: life.filter(event => !event.before).map(told) } }, { site, viewer, place: placeOf(row) }),
  };
}
/** "Here now", or how long it took. */
export const lengthOf = ({ since, last }: Pick<LivePerson, "since" | "last">, now: number): number | null => (now - Date.parse(last) < 5 * 60_000 ? null : (Date.parse(last) - Date.parse(since)) / 1_000);
