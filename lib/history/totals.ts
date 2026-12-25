import { one, Params, type Queryable } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { keptSince } from "../ingest/event.ts";
import { askOne, step } from "../query/ask.ts";
import { eventsSince, meanwhile, sessionWhere } from "../query/filters.ts";
import { noMoney } from "../query/meaning.ts";
import { asNumber, visitorsOf } from "../query/people.ts";
import { isoDate } from "../query/range.ts";
import { midnight } from "./read.ts";
import { moveDay } from "./rows.ts";

/**
 * What stays of a day when its visits go: how many there were, and one list for each thing that a page shows, added up. Nobody is
 * in there. The rows stand beside those that came from another tool, under the import `own` of the site, and `lib/history/read.ts`
 * adds them to the visits.
 *
 * `imports.days` are the days whose visits are gone, or going: reports take those from here. A large site has totals of more
 * days, up to `last_day`, from before its visits go. Those are only for speed. When something changes in such a day, the database
 * notes it as `redo_from` (`redo_totals` in the migration 023), and until it is made anew reports read its visits. When the visits
 * go, totals are made once more, so what stays is always counted from what was there last.
 */
export const LISTED = { source: 100, entry: 100, exit: 100, country: 50, device: 50, browser: 50, os: 50, page: 200, event: 50 } as const;
/** A day with fewer visitors has no countries and devices, because a list of three people can describe one of them. */
export const QUIET = 10;
/** An app may send for two days what happened while it had no network. A day that has been over for longer is finished. */
export const FINISHED = 3;
/** With so many page views and events in 30 days a site gets its totals ahead. */
export const LARGE = 250_000;

const CAME = ["channel", "auto_channel", "referrer_host", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const VISIT = { entry: "s.entry_path", exit: "s.exit_path", country: "s.country", device: "s.device", browser: "s.browser", os: "s.os" };
const WHO = ["country", "device", "browser", "os"].map(kind => `'${kind}'`).join(", ");
const visits = (alias: string) => `count(*) as visits, sum(${alias}.pageviews) as pageviews, sum(${alias}.bounce) as bounces, sum(${alias}.seconds) as seconds`;
const most = (kinds: (keyof typeof LISTED)[]) => `case kind ${kinds.map(kind => `when '${kind}' then ${LISTED[kind]}`).join(" ")} end`;

/** Adds up the visits that began in this time, exactly as `lib/query/web.ts` counts them, and writes them down for this day. */
async function addUp(db: Queryable, siteId: string, own: number, day: string, from: Date, to: Date): Promise<number> {
  const write = async (columns: string, ask: (base: string, params: Params) => string) => {
    const params = new Params(), where = sessionWhere(params, siteId, from, to, {}), given = `${params.add(own)}::bigint, ${params.add(siteId)}, ${params.add(day)}::date`;
    const base = `base as materialized (select s.*, ${asNumber("s.visitor_id")} as visitor, ${asNumber("s.user_id")} as person, (s.pageviews <= 1 and s.custom_events = 0)::int as bounce, extract(epoch from s.last_at - s.started_at) as seconds from frondsight.sessions s where ${where})`;
    return (await db.query(`with ${ask(base, params)} insert into frondsight.imported (import_id, site_id, day, ${columns}) select ${given}, ${columns} from rows`, params.values)).rowCount ?? 0;
  };
  const counts = "visitors, visits, pageviews, bounces, seconds";
  // What a source is made of stays together in one row. What is too small for a row of its own still says its channel, so channels are never cut.
  const sources = await write(`kind, ${CAME.join(", ")}, rest, ${counts}`, base => `${base},
    told as (select *, hashtextextended(concat_ws(chr(1), ${CAME.map(name => `coalesce(${name}, chr(2))`).join(", ")}), 0) as came from base),
    sums as (select came, ${CAME.join(", ")}, ${visitorsOf("b")} as visitors, ${visits("b")} from told b group by came, ${CAME.join(", ")}),
    places as (select *, row_number() over (order by visitors desc, visits desc, came) <= ${LISTED.source} as kept from sums),
    rows as (select 'all' as kind, ${CAME.map(name => `null as ${name}`).join(", ")}, false as rest, ${visitorsOf("b")} as visitors, ${visits("b")} from base b having count(*) > 0
      union all select 'source', ${CAME.join(", ")}, false, ${counts} from places where kept
      union all select 'source', b.channel, ${CAME.slice(1).map(() => "null").join(", ")}, true, ${visitorsOf("b")}, ${visits("b")} from told b where came in (select came from places where not kept) group by b.channel)`);
  if (!sources) return 0;
  const lists = await write(`kind, value, rest, ${counts}`, base => `${base},
    each as (select x.kind, x.value, coalesce(x.value, chr(1)) as called, b.visitor, b.person, b.pageviews, b.bounce, b.seconds from base b cross join lateral (values ${Object.entries(VISIT).map(([kind, column]) => `('${kind}', ${column.replace("s.", "b.")})`).join(", ")}) x (kind, value)),
    sums as (select kind, value, called, ${visitorsOf("e")} as visitors, ${visits("e")} from each e group by 1, 2, 3),
    places as (select *, row_number() over (partition by kind order by visitors desc, visits desc, called) <= ${most(["entry", "exit", "country", "device", "browser", "os"])} and not (kind in (${WHO}) and (select ${visitorsOf("base")} from base) < ${QUIET}) as kept from sums),
    rows as (select kind, value, false as rest, ${counts} from places where kept
      union all select e.kind, null, true, ${visitorsOf("e")}, ${visits("e")} from each e join places p on p.kind = e.kind and p.called = e.called and not p.kept group by e.kind)`);
  const pages = await write("kind, value, rest, visitors, visits, pageviews", (base, params) => `${base},
    each as (select e.path as value, base.id, base.visitor, base.person from base join frondsight.events e on e.session_id = base.id where e.name = '$pageview' and e.path is not null and e.site_id = ${params.add(siteId)} and ${eventsSince("e", params.add(from), false)}),
    sums as (select value, ${visitorsOf("e")} as visitors, count(distinct e.id) as visits, count(*) as pageviews from each e group by 1),
    places as (select *, row_number() over (order by visitors desc, pageviews desc, value) <= ${LISTED.page} as kept from sums),
    rows as (select 'page' as kind, value, false as rest, visitors, visits, pageviews from places where kept
      union all select 'page', null, true, ${visitorsOf("e")}, count(distinct e.id), count(*) from each e where value in (select value from places where not kept) having count(*) > 0)`);
  // The browser told some of them, and a server told others while the visit went on. A shared page knows only the first, and money is for whoever may see accounts.
  const events = await write("kind, value, rest, visitors, events, seen_by", (base, params) => { const site = params.add(siteId), since = params.add(from); return `${base},
    each as (select e.name, not ${noMoney("e")} as money, base.visitor, base.person, 1 as times, true as mine from base join frondsight.events e on e.session_id = base.id where e.name <> '$pageview' and e.site_id = ${site} and ${eventsSince("e", since, true)}
      union all select e.name, not ${noMoney("e")}, base.visitor, base.person, (row_number() over (partition by e.id order by base.started_at, base.id) = 1)::int, false from base join frondsight.events e on ${meanwhile("e", "base")} where e.site_id = ${site} and e.ts >= ${since} and e.name <> '$pageview'),
    places as (select name, row_number() over (order by ${visitorsOf("e")} desc, sum(times) desc, name) <= ${LISTED.event} as kept from each e group by 1),
    named as (select case when p.kept then e.name end as value, not p.kept as rest, e.money, e.visitor, e.person, e.times, e.mine from each e join places p on p.name = e.name),
    everybody as (select value, rest, money, ${visitorsOf("e")} as visitors, sum(times) as events from named e group by 1, 2, 3),
    page as (select value, rest, money, ${visitorsOf("e")} as visitors, sum(times) as events from named e where mine group by 1, 2, 3),
    rows as (select 'event' as kind, a.value, a.rest, a.visitors, a.events, case when a.money then 'money' when p.events is distinct from a.events or p.visitors is distinct from a.visitors then 'members' end as seen_by
        from everybody a left join page p on p.value is not distinct from a.value and p.rest = a.rest and p.money = a.money
      union all select 'event', p.value, p.rest, p.visitors, p.events, 'share' from page p join everybody a on p.value is not distinct from a.value and p.rest = a.rest and p.money = a.money where a.money or p.events <> a.events or p.visitors <> a.visitors)`; });
  return sources + lists + pages + events;
}

interface Own { id: number; first_day: string; last_day: string; gone: string | null; redo_from: string | null }
interface Held { timezone: string; keep_totals: boolean; gone_until: Date | null }
/** Two processes never work on the same site, and whoever changes something in a finished day waits for the day that is being made. */
async function hold(db: Queryable, siteId: string): Promise<{ site?: Held; own?: Own }> {
  await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`totals:${siteId}`]);
  const [site] = (await db.query("select timezone, keep_totals, gone_until from frondsight.sites where id = $1", [siteId])).rows;
  const [own] = (await db.query("select id, first_day::text, last_day::text, (upper(days) - 1)::text as gone, redo_from::text from frondsight.imports where site_id = $1 and source = 'own' for update", [siteId])).rows;
  return { site, own };
}
const begin = async (db: Queryable, siteId: string, day: string): Promise<Own> =>
  (await db.query("insert into frondsight.imports (site_id, source, first_day, last_day, days, ready) values ($1, 'own', $2, $2, '{}', true) returning id, first_day::text, last_day::text, null as gone, null as redo_from", [siteId, day])).rows[0];
/** Takes away the rows of days whose visits are still there, and gives back how many. */
const forget = async (db: Queryable, own: Own, day: string, to = day) => (await db.query("delete from frondsight.imported d using frondsight.imports i where i.id = $1 and d.import_id = i.id and d.site_id = i.site_id and d.day between $2 and $3 and not i.days @> d.day", [own.id, day, to])).rowCount ?? 0;
const changed = (db: Queryable, own: Own, by: number) => db.query("update frondsight.imports set rows = greatest(0, rows + $2) where id = $1", [own.id, by]);

/** A day cannot be cut. One with a million visits takes longer than a question may, and its visits have to go all the same. */
const WHOLE_DAY = { slow: true };

/**
 * Lets the oldest day go that is older than `since`: from here on reports take it from its totals, and `dropOldData` may delete its
 * visits. Gives back until when visits may be deleted, and whether another day waits. Without the switch everything goes at once and nothing stays.
 */
export async function letGo(siteId: string, since: Date): Promise<{ until: Date | null; more: boolean }> {
  return step(siteId, async db => {
    const { site, own: had } = await hold(db, siteId);
    if (!site) return { until: null, more: false };
    const { timezone: tz, gone_until: gone } = site, limit = midnight(isoDate(since, tz), tz), last = moveDay(isoDate(limit, tz), -1);
    if (gone && gone >= limit) return { until: gone, more: false };
    const to = async (until: Date) => { await db.query("update frondsight.sites set gone_until = $2 where id = $1", [siteId, until]); return { until, more: until < limit }; };
    if (!site.keep_totals) {
      // What was made ahead for a large site goes together with its visits.
      if (had) await changed(db, had, -(await forget(db, had, "1900-01-01", last)));
      await db.query("update frondsight.sites s set lost_until = greatest(lost_until, $2) where id = $1 and exists (select 1 from frondsight.sessions v where v.site_id = s.id and v.started_at >= coalesce(s.gone_until, '-infinity') and v.started_at < $2)", [siteId, limit]);
      return to(limit);
    }
    const [first] = (await db.query("select started_at as at from frondsight.sessions where site_id = $1 and started_at >= coalesce($2::timestamptz, '-infinity') and started_at < $3 order by started_at limit 1", [siteId, gone, limit])).rows;
    if (!first && !had) return to(limit);
    const day = first ? isoDate(first.at, tz) : last, own = had ?? await begin(db, siteId, day), over = midnight(moveDay(day, 1), tz);
    let rows = -(await forget(db, own, "1900-01-01", day));
    if (first) rows += await addUp(db, siteId, own.id, day, gone && gone > midnight(day, tz) ? gone : midnight(day, tz), over);
    // Days on which nobody came are known as well, and read as zero, but not those before the first visit: another tool may have counted them, and its history can still be brought along. When no other day waits, the time up to the limit is one of those.
    const more = !!(await db.query("select 1 from frondsight.sessions where site_id = $1 and started_at >= $2 and started_at < $3 limit 1", [siteId, over, limit])).rows.length, until = more ? day : last;
    if (!more) rows -= await forget(db, own, moveDay(day, 1), last);
    await db.query(`update frondsight.imports set days = days + datemultirange(daterange(least($2::date, $3::date, greatest($4::date, first_day)), $3::date, '[]')), first_day = least(first_day, $2::date), last_day = greatest(last_day, $3::date),
      redo_from = case when redo_from is not null and $3::date < last_day then greatest(redo_from, $3::date + 1) end where id = $1`, [own.id, day, until, gone && isoDate(gone, tz)]);
    await changed(db, own, rows);
    return to(more ? over : limit);
  }, WHOLE_DAY);
}

/** Makes the totals of the next finished day of a large site while its visits are still there. False when there is none. */
export async function makeAhead(siteId: string, now = new Date()): Promise<boolean> {
  return step(siteId, async db => {
    const { site, own: had } = await hold(db, siteId);
    if (!site) return false;
    const { timezone: tz, gone_until: gone } = site, last = moveDay(isoDate(now, tz), -FINISHED - 1);
    // Visits that were brought in later can be older than the first day. A day that is gone stays the first.
    if (had && !had.gone && had.redo_from) {
      const [older] = (await db.query("select (min(started_at) at time zone $3)::date::text as day from frondsight.sessions where site_id = $1 and started_at >= coalesce($2::timestamptz, '-infinity')", [siteId, gone, tz])).rows;
      if (older.day && older.day < had.first_day) { await db.query("update frondsight.imports set first_day = $2, redo_from = $2 where id = $1", [had.id, older.day]); had.redo_from = older.day; }
    }
    const next = had ? had.redo_from ?? moveDay(had.last_day, 1) : undefined, from = [next ? midnight(next, tz) : null, gone].reduce<Date | null>((a, b) => (a && b ? (a > b ? a : b) : a ?? b ?? null), null);
    const [first] = (await db.query("select started_at as at from frondsight.sessions where site_id = $1 and started_at >= coalesce($2::timestamptz, '-infinity') and started_at < $3 order by started_at limit 1", [siteId, from, midnight(moveDay(last, 1), tz)])).rows;
    // A day that another time zone cut in two stays with its visits.
    let day = first ? isoDate(first.at, tz) : last;
    if (gone && midnight(day, tz) < gone) day = moveDay(day, 1);
    if (day > last || (!first && (!had || (had.last_day >= last && !had.redo_from)))) return false;
    // The first time only the row is made. From the moment it is there, every change of a finished day is noted, so none is missed while the days are added up.
    if (!had) { const { id } = await begin(db, siteId, day); await db.query("update frondsight.imports set redo_from = first_day where id = $1", [id]); return true; }
    const own = had;
    const less = await forget(db, own, next && next < day ? next : day, day), rows = await addUp(db, siteId, own.id, day, midnight(day, tz), midnight(moveDay(day, 1), tz));
    await db.query("update frondsight.imports set last_day = greatest(last_day, $2::date), redo_from = case when redo_from is not null and $2::date < last_day then $2::date + 1 end where id = $1", [own.id, day]);
    await changed(db, own, rows - less);
    return true;
  }, WHOLE_DAY);
}

export interface Kept { days: number; first: string; last: string }
/** The days of which only totals are left. */
export const keptTotals = async (siteId: string): Promise<Kept | null> =>
  one<Kept>("select sum(upper(r) - lower(r))::int as days, min(lower(r))::text as first, (max(upper(r)) - 1)::text as last from frondsight.imports i cross join lateral unnest(i.days) as r where i.site_id = $1 and i.source = 'own' having count(*) > 0", [siteId]).then(row => row ?? null);

/** Takes the totals of days whose visits are gone away for good. From the first step on no report has them any more. */
export async function dropTotals(siteId: string): Promise<void> {
  const cut = await step(siteId, async db => {
    const { site, own } = await hold(db, siteId);
    if (!own?.gone) return null;
    await db.query("update frondsight.sites set lost_until = greatest(lost_until, $2) where id = $1", [siteId, midnight(moveDay(own.gone, 1), site!.timezone)]);
    await db.query("update frondsight.imports set days = '{}', first_day = least($2::date + 1, last_day) where id = $1", [own.id, own.gone]);
    return own;
  });
  // One that is broken off here leaves rows that nobody reads. They go with the next day that `letGo` works on.
  for (let gone = cut ? 20_000 : 0; gone === 20_000;) gone = await step(siteId, async db => (await db.query("delete from frondsight.imported where id = any(array(select id from frondsight.imported where import_id = $1 and day <= $2 limit 20000))", [cut!.id, cut!.gone])).rowCount ?? 0);
  if (cut) await step(siteId, async db => { await hold(db, siteId); await db.query("delete from frondsight.imports where id = $1 and last_day <= $2 and days = '{}'", [cut.id, cut.gone]); await db.query("update frondsight.imports set rows = (select count(*) from frondsight.imported where import_id = $1) where id = $1", [cut.id]); });
  forgetKept(siteId);
}

/** From which moment on a site would keep its visits, and how many it has from before. */
export async function wouldGo(site: Pick<Site, "id" | "timezone" | "gone_until">, months: number | null, now = new Date()): Promise<{ since: string; visits: number } | null> {
  const since = keptSince({ retention_months: months, timezone: site.timezone, gone_until: site.gone_until }, now);
  return since && { since: isoDate(since, site.timezone), visits: (await askOne<{ n: number }>(site.id, "select count(*)::int as n from frondsight.sessions where site_id = $1 and started_at < $2", [site.id, since]))!.n };
}
