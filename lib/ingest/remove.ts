import { randomUUID } from "node:crypto";
import { runSoon } from "../chores/soon.ts";
import { one, Params, sql } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { several } from "../format.ts";
import { ask, askOne, step } from "../query/ask.ts";
import { areAboutCustomers, columnOf, filterLabel, isPeople, NONE, sessionWhere, testsOf, type Filters } from "../query/filters.ts";
import { resolveRange } from "../query/range.ts";
import { sentBy } from "../way.ts";
import { newest, isOrigin, originName, sumOf, takeSome, type Origin, type WantPayments } from "../payments/drop.ts";
import { LIFECYCLE } from "./lifecycle.ts";
import { LEAD } from "./leads.ts";
import { visitOrigin } from "./origin.ts";

/**
 * Taking out what should never have been counted: visits that somebody made up, or an event that was only a test. It is said
 * first how much that is, then a chore does it in steps, so that new page views never wait for it, and it goes on after a restart.
 *
 * Nothing brings it back. The month of a plan stays as it was, or deleting would be a way to get events for free.
 */
export type Want = { kind: "visits"; from: string; to: string; filters: Filters; /** Visits of one page that lasted less than a second. */ short: boolean } | { kind: "events"; from: string; to: string; name: string; /** As the ids of a visitor stand in the tables. */ visitor?: string[] } | WantPayments;
export interface Removal { id: string; want: Want; /** In words, for the page. */ what: string; /** Null for more than MOST. */ of: number | null; done: number; at: string; /** When it came to its end, or was stopped. */ over?: string; stopped?: true }
/** So many are counted before somebody decides. */
export const MOST = 200_000;
const STEP = 5_000;

/** What a clock of the site shows, as a field for a day and a time wants it: 2026-05-01T14:30. */
export const clockText = (at: Date, timeZone: string): string => new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(at).replace(" ", "T");
/** The other way round. The second look is for the nights when the clocks change. */
function zoned(text: unknown, timeZone: string): string {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return String(text ?? "");
  const wanted = Date.parse(`${text}Z`);
  if (Number.isNaN(wanted)) return "";
  let at = wanted;
  for (let i = 0; i < 2; i++) at += wanted - Date.parse(`${clockText(new Date(at), timeZone)}Z`);
  return new Date(at).toISOString();
}
/** The period as people and programs write it: days of the site, moments with their zone, or what a clock of the site shows. */
export function periodOf(site: Pick<Site, "timezone">, from: unknown, to: unknown, now = new Date()): { from: Date; to: Date; label: string } {
  const range = resolveRange({ from: zoned(from, site.timezone), to: zoned(to, site.timezone) }, site.timezone, now);
  if (range.key !== "custom") throw new Error("Say from when until when, as days such as 2026-05-01 or as moments such as 2026-05-01T14:30:00Z. The first has to come before the second.");
  return range;
}

const short = "s.pageviews <= 1 and s.custom_events = 0 and s.last_at < s.started_at + interval '1 second'";
/** Who they are does not change while they go: nothing about a person, whose other visits may be gone by then. */
function visitsWhere(params: Params, siteId: string, want: Extract<Want, { kind: "visits" }>): string {
  return `${sessionWhere(params, siteId, new Date(want.from), new Date(want.to), want.filters)}${want.short ? ` and ${short}` : ""}`;
}
/** What a page or your own server sent. A connected database or a payment company would bring its events back. */
const OURS = "source in ('browser', 'server') and revenue is null";
function eventsWhere(params: Params, siteId: string, { from, to, name, visitor }: Extract<Want, { kind: "events" }>): string {
  return `site_id = ${params.add(siteId)} and name = ${params.add(name)} and ts >= ${params.add(new Date(from))} and ts < ${params.add(new Date(to))}${visitor ? ` and visitor_id = any(${params.add(visitor)})` : ""}`;
}

/** Reads what somebody wants to take out, or throws a sentence. */
export function wantVisits(site: Pick<Site, "timezone">, given: { from?: unknown; to?: unknown; filters: Filters; short?: unknown }, now = new Date()): { want: Want; what: string } {
  const { from, to, label } = periodOf(site, given.from, given.to, now), tests = testsOf(given.filters);
  if (areAboutCustomers(given.filters) || tests.some(({ key }) => isPeople(key))) throw new Error("Visits are chosen by what they are: a source, a page, a host, a country, a device. Whoever is a customer is erased by their id.");
  const by = tests.map(({ key, test, values }) => `${key === "service" ? "source" : filterLabel(key).toLowerCase()} ${{ is: "", not: "not ", has: "with ", hasnt: "without ", least: "from ", most: "up to " }[test]}${values.map(value => (value !== NONE ? value : key === "service" ? "Direct" : "unknown")).join(" or ")}`);
  return { want: { kind: "visits", from: from.toISOString(), to: to.toISOString(), filters: given.filters, short: given.short === true }, what: [`Visits, ${label}`, ...by, ...(given.short === true ? ["one page in less than a second"] : [])].join(", ") };
}
/** Page views go with their visits, a lead has a page of its own, and what a subscription tells is money. */
export const deletable = (name: string): boolean => !name.startsWith("$") && name !== LEAD && !(LIFECYCLE as readonly string[]).includes(name);
export function wantEvents(site: Pick<Site, "timezone">, given: { from?: unknown; to?: unknown; name: unknown; visitor?: unknown }, now = new Date()): { want: Extract<Want, { kind: "events" }>; what: string } {
  const name = typeof given.name === "string" ? given.name.trim() : "", { from, to, label } = periodOf(site, given.from, given.to, now), visitor = typeof given.visitor === "string" ? given.visitor.trim() : "";
  if (!name || name.length > 200) throw new Error("Say which event.");
  if (name.startsWith("$")) throw new Error("Page views go together with their visits. Remove those under Settings, Exclusions.");
  if (name === LEAD) throw new Error("Remove a lead on the page Leads.");
  if ((LIFECYCLE as readonly string[]).includes(name)) throw new Error("What happens to a subscription is corrected where it was sent.");
  if (given.visitor !== undefined && !/^[\w-]{8,60}$/.test(visitor)) throw new Error("This is not the id of a visitor.");
  return { want: { kind: "events", from: from.toISOString(), to: to.toISOString(), name, ...(visitor ? { visitor: [...new Set([visitor, `p${visitor}`, `a${visitor}`])] } : {}) }, what: `${name}, ${label}${visitor ? ", of one visitor" : ""}` };
}

/** Payments by whose they are, when they were made and who tells of them. Both ends of a period or none. `session` is the visit that they came from. */
export async function wantPayments(site: Pick<Site, "id" | "timezone">, given: { from?: unknown; to?: unknown; account?: unknown; session?: string; source?: unknown }, now = new Date()): Promise<{ want: WantPayments; what: string }> {
  const has = (value: unknown) => value !== undefined && value !== null && value !== "", account = typeof given.account === "string" ? given.account.trim() : has(given.account) ? String(given.account) : "";
  if (has(given.from) !== has(given.to) || !(has(given.from) || account || given.session || has(given.source))) throw new Error("Say which payments: an id, an account, a visit, or both ends of a period.");
  if (has(given.source) && !isOrigin(given.source)) throw new Error("source must be server, sync or a payment provider such as stripe.");
  const period = has(given.from) ? periodOf(site, given.from, given.to, now) : null, source = has(given.source) ? given.source as Origin : undefined;
  return { want: { kind: "payments", last: await newest(site.id), ...(period && { from: period.from.toISOString(), to: period.to.toISOString() }), ...(account && { account }), ...(given.session && { session: given.session }), ...(source && { source }) },
    what: ["Payments", ...(period ? [period.label] : []), ...(source ? [`from ${originName(source)}`] : []), ...(account ? [`of ${account}`] : []), ...(given.session ? ["of one visit"] : [])].join(", ") };
}

export interface HowMany { /** Visits, or events for an event. Null for more than MOST. */ n: number | null; /** What goes along with the visits. */ events: number | null; /** In a sentence. */ said: string }
/** `money` is whether whoever asks may hear what payments come to. */
export async function howMany(site: Pick<Site, "id">, want: Want, money = true): Promise<HowMany> {
  const params = new Params(), most = MOST.toLocaleString("en-GB");
  if (want.kind === "payments") {
    const { n, trials, said } = await sumOf(site.id, want, money);
    if (!n && !trials) throw new Error("No payment fits all of this.");
    return { n: n + trials, events: null, said };
  }
  if (want.kind === "visits") {
    // `offset 0` holds Postgres to the index of the visit. Right after a flood it does not know yet how much there is, and would read all events of the site again for every visit.
    const row = (await askOne<{ n: number; events: number }>(site.id, `with v as materialized (select s.id from frondsight.sessions s where ${visitsWhere(params, site.id, want)} limit ${MOST + 1})
      select (select count(*) from v)::int as n, (select count(*) from v cross join lateral (select e.site_id, e.source, e.name from frondsight.events e where e.session_id = v.id offset 0) e where e.site_id = $1 and e.source = 'browser' and e.name <> '${LEAD}')::int as events`, params.values))!;
    if (!row.n) throw new Error("No visit fits all of this.");
    return row.n > MOST ? { n: null, events: null, said: `More than ${most} visits` } : { ...row, said: `${several(row.n, "visit")} with ${several(row.events, "event")}` };
  }
  const rows = await ask<{ source: string; money: boolean; n: number }>(site.id, `select source, revenue is not null as money, count(*)::int as n from frondsight.events where ${eventsWhere(params, site.id, want)} group by 1, 2`, params.values);
  const n = rows.reduce((sum, row) => (!row.money && ["browser", "server"].includes(row.source) ? sum + row.n : sum), 0), other = rows.find(row => !["browser", "server"].includes(row.source));
  if (rows.some(row => row.money)) throw new Error("Payments are corrected where they were sent.");
  if (!n) throw new Error(other ? `This event comes from ${other.source === "sync" ? "your database" : sentBy(other.source)}, which would bring it back. Change it there.` : "This event did not happen in that time.");
  return { n: n > MOST ? null : n, events: null, said: `${n > MOST ? `More than ${most} events` : several(n, "event")}${other ? `. Those that come from ${other.source === "sync" ? "your database" : sentBy(other.source)} stay` : ""}` };
}

/** Begins, or says why not. */
export async function startRemoval(site: Pick<Site, "id">, { want, what }: { want: Want; what: string }): Promise<Removal> {
  const { n } = await howMany(site, want), removal: Removal = { id: randomUUID(), want, what, of: n, done: 0, at: new Date().toISOString() };
  if (!(await one("update frondsight.sites set removing = $2 where id = $1 and (removing is null or removing ? 'over') returning 1 as ok", [site.id, JSON.stringify(removal)]))) throw new Error("Something is being removed already. Wait until that is done.");
  await runSoon("remove", site.id);
  return removal;
}
/** What is gone stays gone. */
export const stopRemoval = (siteId: string) => sql("update frondsight.sites set removing = removing || jsonb_build_object('over', now(), 'stopped', true) where id = $1 and not (removing ? 'over')", [siteId]);
/** How far it is, and for a day afterwards what was done. */
export async function removalOf(siteId: string, now = new Date()): Promise<Removal | null> {
  const removing = (await one<{ removing: Removal | null }>("select removing from frondsight.sites where id = $1", [siteId]))?.removing ?? null;
  return removing && !(removing.over && Date.parse(removing.over) < now.getTime() - 86_400_000) ? removing : null;
}

/** What happened in the visits that go and was not told by a page stays, without the visit. A lead keeps where the visit came from. */
const VISITS = (where: string) => [
  `update frondsight.leads l set visitor_id = null, session_id = null, ${visitOrigin.map(({ name, value }) => `${name} = case when l.channel is null then ${value} else l.${name} end`).join(", ")} from frondsight.sessions s where l.site_id = $1 and l.session_id = any($2::uuid[]) and s.site_id = $1 and s.id = l.session_id`,
  `delete from frondsight.events where site_id = $1 and session_id = any($2::uuid[]) and ${where} and name <> '${LEAD}'`,
  "update frondsight.events set visitor_id = null, session_id = null where site_id = $1 and session_id = any($2::uuid[])",
  "delete from frondsight.sessions where site_id = $1 and id = any($2::uuid[])",
];

/** One step. Gives back whether there is more to do. */
async function some(siteId: string): Promise<boolean> {
  return step(siteId, async db => {
    const removal = (await db.query("select removing from frondsight.sites where id = $1 and removing is not null and not (removing ? 'over')", [siteId])).rows[0]?.removing as Removal | undefined;
    if (!removal) return false;
    const { want } = removal, params = new Params();
    let gone: number, most = STEP;
    if (want.kind === "payments") gone = await takeSome(db, siteId, want, most = 1_000);
    else if (want.kind === "visits") {
      const ids = (await db.query(`select s.id from frondsight.sessions s where ${visitsWhere(params, siteId, want)} order by s.started_at limit ${STEP} for update of s`, params.values)).rows.map(row => row.id as string);
      if ((gone = ids.length)) for (const text of VISITS("source = 'browser' and revenue is null")) await db.query(text, [siteId, ids]);
    } else {
      const { rows } = await db.query(`with gone as (delete from frondsight.events where id = any(array(select id from frondsight.events where ${eventsWhere(params, siteId, want)} and ${OURS} limit ${STEP})) returning session_id),
          less as (update frondsight.sessions s set custom_events = greatest(0, s.custom_events - g.n) from (select session_id, count(*)::int as n from gone where session_id is not null group by 1) g where s.site_id = $1 and s.id = g.session_id)
        select count(*)::int as n from gone`, params.values);
      gone = rows[0].n;
    }
    const over = gone < most;
    await db.query(`update frondsight.sites set removing = removing || jsonb_build_object('done', (removing->>'done')::int + $3::int)${over ? " || case when removing ? 'over' then '{}' else jsonb_build_object('over', now()) end" : ""} where id = $1 and removing->>'id' = $2`, [siteId, removal.id, gone]);
    return !over;
  });
}
/** Works for about so long. True when something is left. */
export async function removeSome(siteId: string, signal: AbortSignal, forMs = 10_000): Promise<boolean> {
  const until = performance.now() + forMs;
  let more = true;
  try { while (more && !signal.aborted && performance.now() < until) more = await some(siteId); } finally { forgetKept(siteId); }
  return more;
}

/** What the fields of the form offer: what was seen most in the last days. */
export async function offered(siteId: string): Promise<Record<"service" | "page" | "host", string[]>> {
  const params = new Params(), service = columnOf(params, "service", "s"), site = params.add(siteId);
  const rows = await ask<{ kind: "service" | "page" | "host"; value: string }>(siteId, `with s as (select * from frondsight.sessions s where s.site_id = ${site} and s.started_at > now() - interval '8 days' order by s.started_at desc limit 50000)
    ${[["service", service], ["page", "s.entry_path"], ["host", "s.hostname"]].map(([kind, column]) => `(select '${kind}' as kind, ${column} as value from s where ${column} is not null group by 2 order by count(*) desc, 2 limit 30)`).join(" union all ")}`, params.values);
  return { service: [], page: [], host: [], ...Object.fromEntries(["service", "page", "host"].map(kind => [kind, rows.filter(row => row.kind === kind).map(row => row.value)])) };
}
