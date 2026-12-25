import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { several } from "../format.ts";
import { isProvider } from "../payments/names.ts";
import { TRIAL } from "../payments/own.ts";
import { withPayers } from "../payments/payer.ts";
import { placeOf } from "../places/show.ts";
import type { Head, Step, Way } from "../way.ts";
import { ask, askOne } from "./ask.ts";
import { eventTitle, type Titles } from "./conditions.ts";
import { isActivity, meanwhile } from "./filters.ts";
import { aimEvent } from "../aim.ts";
import { called, HIDDEN } from "./live.ts";

export interface WayQuestion { /** Only what this person did. */ user?: string | null; /** Only this day, by the clock of the site. */ day?: string | null; oldest?: boolean; hidePages?: boolean; /** The step after which it goes on. */ after?: number; limit?: number }
/** Nobody stays longer, and without an end Postgres would look at every visit there ever was. */
const LONGEST = "1 day";

/**
 * The events of an account, as the inside of a `from (...) e`. Those of its visits from before somebody signed in belong to them.
 * They carry no account, because it was not known yet, but the visit does, and it counts them among its pages.
 *
 * With `most` only so many are needed from one end, `after` a moment. The last of so many of its own is as far as anybody has to
 * look for the others: visits lie over each other, so a long one can hold a later step than many that began after it.
 */
export function stepsOf(params: Params, site: Site, accountId: string, { user, day, hidePages, oldest = false, after }: WayQuestion, columns: string, most?: number): string {
  const own = params.add(site.id), who = params.add(accountId), person = user ? params.add(user) : null, tests: string[] = [], near: string[] = [], way = oldest ? "asc" : "desc";
  /** Visits that were still going on at this moment, or began after it. By their beginning alone the index finds them. */
  const from = (at: string) => near.push(`s.last_at >= ${at}`, `s.started_at >= ${at} - interval '${LONGEST}'`), to = (at: string, sign = "<=") => near.push(`s.started_at ${sign} ${at}`);
  if (hidePages) tests.push("e.name <> '$pageview'");
  if (day) {
    const zone = params.add(site.timezone), on = params.add(day), [begins, ends] = [`(${on}::date)::timestamp at time zone ${zone}`, `(${on}::date + 1)::timestamp at time zone ${zone}`];
    tests.push(`e.ts >= ${begins}`, `e.ts < ${ends}`); from(`(${begins})`); to(`(${ends})`, "<");
  }
  if (after) { const at = `from frondsight.events where id = ${params.add(after)} and site_id = ${own}`; tests.push(`(e.ts, e.id) ${oldest ? ">" : "<"} (select ts, id ${at})`); (oldest ? from : to)(`(select ts ${at})`); }
  const whose = (table: string) => `${table}.site_id = ${own} and ${table}.account_id = ${who}${person ? ` and ${table}.user_id = ${person}` : ""}`, rest = tests.map(test => ` and ${test}`).join(""), ordered = ` order by e.ts ${way}, e.id ${way}`, end = most ? `${ordered} limit ${most}` : "";
  const theirs = `from frondsight.events e where ${whose("e")}${rest}`;
  if (most) (oldest ? to : from)(`coalesce((select e.ts ${theirs}${ordered} offset ${most - 1} limit 1), '${oldest ? "" : "-"}infinity')`);
  // `offset 0` keeps Postgres from beginning with the events, of which the site can have millions, in place of the visits.
  return `(select ${columns} ${theirs}${end}) union all (select ${columns} from frondsight.sessions s cross join lateral (select * from frondsight.events e where e.session_id = s.id offset 0) e
    where ${[whose("s"), ...near].join(" and ")} and e.site_id = ${own} and e.account_id is null and e.user_id is null${rest}${end})`;
}
/** How many steps there are of it. */
export async function countSteps(site: Site, accountId: string, asked: WayQuestion): Promise<number> {
  const params = new Params(), steps = stepsOf(params, site, accountId, asked, "e.id");
  return (await askOne<{ n: number }>(site.id, `select count(*)::int as n from (${steps}) e`, params.values))!.n;
}

/**
 * What one account did, step by step, each with its visit. What a server, a database or a payment provider told of it stands in
 * the visit into which it fell, by the same rule as on the page of a visit. When two fit, the one that began last has it.
 * Beside a payment stands who paid, because whoever may see an account may see its money.
 */
export async function accountWay(site: Site, accountId: string, { user, day, oldest = false, hidePages, after, limit = 100 }: WayQuestion = {}): Promise<Way> {
  const params = new Params(), way = oldest ? "asc" : "desc", steps = stepsOf(params, site, accountId, { user, day, hidePages, oldest, after }, `e.id, e.ts, e.site_id, e.account_id, e.session_id, e.name, e.source, e.path, e.props, e.user_id, e.revenue, e.currency, ${TRIAL} as trial`, limit + 1);
  const rows = await ask<Record<string, any> & { source: string }>(site.id, `select e.*, coalesce(e.session_id, (select s.id from frondsight.sessions s where ${meanwhile("e", "s")} and s.started_at > e.ts - interval '${LONGEST}' order by s.started_at desc limit 1)) as visit
    from (select * from (${steps}) e order by e.ts ${way}, e.id ${way} limit ${limit + 1}) e order by e.ts ${way}, e.id ${way}`, params.values);
  const named = await titles(site.id), shown = rows.slice(0, limit), more = rows.length > limit;
  // Without its pages a visit may have nothing to show. It still says that somebody was there.
  const quiet = hidePages && (!after || shown.length > 0), edge = quiet && after ? await askOne<{ at: string }>(site.id, "select ts::text as at from frondsight.events where id = $1 and site_id = $2", [after, site.id]) : undefined, end = more ? shown[shown.length - 1].ts : null;
  return { steps: (await withPayers(site.id, shown)).map(row => toStep(row, named)), visits: await headsOf(site, accountId, [...new Set(shown.flatMap(row => row.visit ?? []))], quiet ? { user, day, from: (oldest ? edge?.at : end) ?? null, to: (oldest ? end : edge?.at) ?? null } : null), more };
}

const word = (value: unknown) => (typeof value === "object" && value !== null ? JSON.stringify(value) : String(value));
export const toStep = (row: Record<string, any>, named: Titles): Step => ({
  id: row.id, at: new Date(row.ts).toISOString(), name: row.name, title: row.name === "$pageview" ? row.path ?? "/" : eventTitle(row.name, named), path: row.path, source: row.source, user: row.user_id ?? null, visit: row.visit ?? null,
  props: Object.fromEntries(Object.entries((row.props ?? {}) as Record<string, unknown>).filter(([key]) => !isProvider(row.source) || !HIDDEN.has(key)).map(([key, value]) => [key, key === "payment" && row.source === "server" ? word(value).replace(/^s:/, "") : word(value)])), amount: row.revenue === null ? null : Number(row.revenue), currency: row.currency, ...(row.payer ? { payer: row.payer } : {}), ...(row.trial ? { trial: true } : {}),
});

type Between = { user?: string | null; day?: string | null; from: Date | string | null; to: Date | string | null };
async function headsOf(site: Site, accountId: string, ids: string[], between: Between | null): Promise<Head[]> {
  if (!ids.length && !between) return [];
  const params = new Params(), own = params.add(site.id), who = params.add(accountId), which = [`s.id = any(${params.add(ids)}::uuid[])`];
  if (between) {
    const { user, day, from, to } = between, tests = ["true"];
    if (user) tests.push(`s.user_id = ${params.add(user)}`);
    if (from) tests.push(`s.started_at >= ${params.add(from)}::timestamptz`);
    if (to) tests.push(`s.started_at < ${params.add(to)}::timestamptz`);
    if (day) { const zone = params.add(site.timezone), on = params.add(day); tests.push(`s.started_at >= (${on}::date)::timestamp at time zone ${zone}`, `s.started_at < (${on}::date + 1)::timestamp at time zone ${zone}`); }
    which.push(`(${tests.join(" and ")})`);
  }
  const rows = await ask<Record<string, any>>(site.id, `select s.id, s.started_at, s.last_at, s.channel, coalesce(s.utm_source, s.referrer_host) as source, s.utm_campaign as campaign, s.country, s.region, s.city, s.device, s.browser, s.os, s.user_id, s.pageviews
    from frondsight.sessions s where s.site_id = ${own} and s.account_id = ${who} and (${which.join(" or ")}) order by s.started_at desc limit ${1000 + ids.length}`, params.values);
  return rows.map(row => ({ id: row.id, since: new Date(row.started_at).toISOString(), last: new Date(row.last_at).toISOString(), channel: row.channel, source: row.source, campaign: row.campaign, country: row.country, place: called(placeOf(row as any)), device: row.device, browser: row.browser, os: row.os, user: row.user_id, pages: row.pageviews }));
}

export interface ActiveDay { date: string; events: number; pages: number; /** What was paid less what was paid back, in the currency of the site. Null on a day without a payment. */ paid: number | null; /** They signed up, or did what the site is about. */ goal: boolean }
export const WEEKS = 26;
/** The last half year day by day, in whole weeks from a Monday on. A day of reading is a day of use too, so pages stand beside the events. */
export const accountDays = (site: Site, accountId: string, user?: string | null) => {
  const params = new Params(), own = params.add(site.id), who = params.add(accountId), zone = params.add(site.timezone), today = `(now() at time zone ${zone})::date`, from = `(date_trunc('week', ${today}::timestamp)::date - ${(WEEKS - 1) * 7})`;
  return ask<ActiveDay>(site.id, `select to_char(d, 'YYYY-MM-DD') as date, coalesce(x.events, 0) as events, coalesce(x.pages, 0) as pages, x.paid, coalesce(x.goal, false) or d::date = (select (a.created_at at time zone ${zone})::date from frondsight.accounts a where a.site_id = ${own} and a.id = ${who}) is true as goal
    from generate_series(${from}, ${today}, interval '1 day') d left join (
      select (e.ts at time zone ${zone})::date as day, count(*) filter (where e.name <> '$pageview' and ${isActivity("e")}) as events, count(*) filter (where e.name = '$pageview') as pages, sum(e.revenue) filter (where e.currency = ${params.add(site.currency)} and e.revenue <> 0)::float8 as paid, bool_or(e.name = any(${params.add([site.signup_event, aimEvent(site.aim)].filter(Boolean))}::text[])) as goal
      from (${stepsOf(params, site, accountId, { user }, "e.ts, e.name, e.source, e.revenue, e.currency")}) e where e.ts >= ${from}::timestamp at time zone ${zone} group by 1) x on x.day = d::date order by d`, params.values);
};

export interface Until { days: number; visits: number }
export interface AccountVisits { visits: number; pageviews: number; first: Date | null; /** From the first visit to the signup, and to the first payment. Null while nobody knows, or when it did not happen. */ toSignup: Until | null; toPayment: Until | null }
/** How much there was, and how long it took. `path` is what `accountPath` says. Whoever pays by a link in a mail comes to the site a moment later. That visit has the credit, so they paid in it. */
export async function accountVisits(site: Site, accountId: string, { born, firstPaid }: { born: Date | null; firstPaid: Date | null }): Promise<AccountVisits> {
  const row = (await askOne<{ visits: number; pageviews: number; first: Date | null; born: number; paid: number; brought: boolean | null }>(site.id, `select count(*)::int as visits, coalesce(sum(pageviews), 0)::int as pageviews, min(started_at) as first, count(*) filter (where started_at <= $3::timestamptz)::int as born, count(*) filter (where started_at <= $4::timestamptz)::int as paid,
    (select attributed_by = 'visit' from frondsight.accounts where site_id = $1 and id = $2) as brought from frondsight.sessions where site_id = $1 and account_id = $2`, [site.id, accountId, born, firstPaid]))!;
  const days = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 86_400_000, inIt = firstPaid && row.first && row.brought && !row.paid && days(firstPaid, row.first) < 1;
  const until = (at: Date | null, visits: number): Until | null => (at && row.first && visits ? { days: Math.floor(days(row.first, at)), visits } : null);
  return { visits: row.visits, pageviews: row.pageviews, first: row.first, toSignup: until(born, row.born), toPayment: inIt ? { days: 0, visits: 1 } : until(firstPaid, row.paid) };
}
/** "From the first visit to the signup: 3 days, 2 visits." */
export const untilWords = (until: Until | null, what: string): string | null => until && `From the first visit to ${what}: ${until.days ? several(until.days, "day") : "the same day"}, ${several(until.visits, "visit")}.`;
