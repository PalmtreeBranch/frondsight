import type { Site } from "../core/sites.ts";
import { Params } from "../core/db.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { paidSql } from "../insights/score.ts";
import { likelyFor, ratingOf, type Likely } from "../insights/shown.ts";
import { listAccounts } from "./accounts.ts";
import { ask, askOne } from "./ask.ts";
import { UNKNOWN } from "./attribution-math.ts";
import { load, partOf, pathOf, type SourceBy, type SourceReport } from "./attribution.ts";
import { conditionLabel, type Condition } from "./conditions.ts";
import { accountSql, NONE, wantsVisit, type Filters } from "./filters.ts";
import { drivers } from "./funnel-insights.ts";
import { apart, median } from "./funnel-math.ts";
import { aboutCustomers } from "./meaning.ts";
import type { Range } from "./range.ts";

/**
 * What the people who pay have in common: where they came from, what they did before, when they pay and how long they take. A
 * customer here is whoever became one in the period, the same as "New paying" on Revenue, and the credit goes to the first
 * visit. All of it says what goes together with paying, and nothing says why.
 */

/** From so many visitors and payments on, the page is about more than chance. */
export const ENOUGH = { visitors: 200, payments: 5 };
/** The ways to split where buyers come from, in the order of the tabs. */
export const BUYERS_BY = ["channel", "service", "utm_campaign", "country", "device", "browser", "os", "entry"] as const satisfies readonly SourceBy[];
export type BuyersBy = (typeof BUYERS_BY)[number];
export const isBuyersBy = (value: unknown): value is BuyersBy => BUYERS_BY.includes(value as BuyersBy);

/** With fewer than this a share says nothing. The 30 are those by which Sources puts its rates in order. */
const FLOOR = { visitors: 30, customers: 3 };
export interface Origin { value: string; visitors: number; customers: number; revenue: number; /** The share of the visitors who paid. */ paid: number | null; /** The share of all revenue. */ share: number | null; perVisitor: number | null }
export interface Origins {
  /** Enough to tell, the best first. */ rows: Origin[]; /** Too few visitors or customers to put them in order. */ few: Origin[];
  /** The one with the most revenue, and the one of whose visitors the largest share paid when that is more than chance. */ most: Origin | null; best: Origin | null;
  /** The share of all visitors who paid. */ usual: number | null; /** What came from people of whom no visit is known, or whose visit says nothing here. */ untold: { customers: number; revenue: number };
}
/** The rows of Sources, with those first that do best. The numbers are the same as there. `customers` are those that a rate of all may count, see `ratedOf`. */
export function originsOf({ rows, totals }: Pick<SourceReport, "rows" | "totals">, order: "paid" | "revenue", customers = totals.customers): Origins {
  const told = rows.filter(({ value }) => value !== UNKNOWN && value !== NONE), rest = rows.filter(row => !told.includes(row)), all = rows.reduce((sum, row) => sum + Math.max(0, row.revenue), 0);
  const known = told.filter(row => row.visitors || row.customers || row.revenue).map(({ value, visitors, customers, revenue }): Origin => ({ value, visitors, customers, revenue, paid: visitors && customers <= visitors ? customers / visitors : null, share: all && revenue > 0 ? revenue / all : null, perVisitor: visitors ? revenue / visitors : null }));
  const enough = (row: Origin) => row.visitors >= FLOOR.visitors && row.customers >= FLOOR.customers && row.paid !== null, by = (key: "paid" | "revenue") => (a: Origin, b: Origin) => (b[key] ?? 0) - (a[key] ?? 0) || b.revenue - a.revenue || b.visitors - a.visitors || (a.value < b.value ? -1 : 1);
  const sure = known.filter(enough), clear = sure.filter(row => apart(row.customers, row.visitors, Math.max(row.customers, customers), Math.max(row.visitors, totals.visitors)) >= 3);
  return {
    rows: sure.sort(by(order)), few: known.filter(row => !enough(row)).sort((a, b) => b.revenue - a.revenue || b.visitors - a.visitors || (a.value < b.value ? -1 : 1)),
    most: [...sure].filter(row => row.revenue > 0).sort(by("revenue"))[0] ?? null, best: clear.sort(by("paid"))[0] ?? null, usual: totals.visitors ? customers / totals.visitors : null,
    untold: { customers: rest.reduce((sum, row) => sum + row.customers, 0), revenue: rest.reduce((sum, row) => sum + row.revenue, 0) },
  };
}

interface Buyer { who: string; at: number; /** From the first visit to the first payment. Null when no visit is known. */ days: number | null; /** All visits up to then, also those of somebody who uses the product already. */ visits: number | null; /** In the period. */ revenue: number }
/** Payments by weekday from Monday on, and by blocks of four hours, on the clocks of the site. */
export interface Cell { payments: number; revenue: number }
export interface Bought { buyers: Buyer[]; /** The first payments of customers, and all of them. */ first: Cell[][]; all: Cell[][]; truncated: boolean }
export const BLOCKS = 6;
const DAY = 86_400_000, week = (): Cell[][] => Array.from({ length: 7 }, () => Array.from({ length: BLOCKS }, () => ({ payments: 0, revenue: 0 })));

/** Who became a customer in the period, by which way, and when the money came. The same people with the same credit as on Sources. */
export async function boughtIn(site: Site, range: Range, filters: Filters = {}): Promise<Bought> {
  const { people, customers, payments, truncated } = await load(site, range, { by: "channel", filters, week: true }), narrowed = wantsVisit(filters);
  const way = (who: string | null, at: number | null) => { const person = who ? people.get(who) : undefined; return person && at !== null ? pathOf(person, at) : []; };
  const first = week(), all = week(), revenue = new Map<string, number>();
  for (const { who, won, slot, count, gross, fresh, revenue: amount } of payments) {
    const part = partOf(way(who, won), "first", narrowed);
    if (!part) continue;
    if (who) revenue.set(who, (revenue.get(who) ?? 0) + amount);
    if (!count) continue;
    const add = (cells: Cell[][], many: number, sum: number) => { const cell = cells[Math.floor(slot / BLOCKS)][slot % BLOCKS]; cell.payments += many; cell.revenue += sum; };
    add(all, count, gross);
    if (fresh > 0) add(first, 1, fresh);
  }
  const theirs = customers.filter(({ who, at }) => partOf(way(who, at), "first", narrowed)), seen = await visitsUntil(site.id, theirs);
  const buyers = theirs.map(({ who, at }): Buyer => { const own = seen.get(who); return { who, at, days: own ? Math.max(0, (at - own.first) / DAY) : null, visits: own?.visits ?? null, revenue: revenue.get(who) ?? 0 }; });
  return { buyers, first, all, truncated };
}
/** How often each of them had come up to a moment. The way that has the credit leaves out who comes back directly, so it cannot say that. Whoever pays by a link in a mail comes to the site a moment later. That visit has the credit, so they paid in it. */
async function visitsUntil(siteId: string, people: { who: string; at: number }[]) {
  const ids = (kind: string) => people.map(({ who }) => (who.startsWith(kind) ? who.slice(2) : null)), read = (column: string) => `select s.started_at from frondsight.sessions s where s.site_id = $1 and s.${column} and s.started_at <= t.at`;
  const rows = people.length ? await ask<{ n: number; visits: number; first: number }>(siteId, `select t.n::int as n, count(*)::int as visits, (extract(epoch from min(d.started_at)) * 1000)::float8 as first
    from unnest($2::text[], $3::text[], $4::timestamptz[]) with ordinality as t(a, u, at, n) cross join lateral (${read("account_id = t.a")} union all ${read("user_id = t.u and s.account_id is null")}
      union all select t.at from frondsight.accounts a where a.site_id = $1 and a.id = t.a and a.attributed_by = 'visit' and (select min(s.started_at) - t.at from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id) between interval '1 microsecond' and interval '1 day') d group by 1`, [siteId, ids("a:"), ids("u:"), people.map(({ at }) => new Date(Math.ceil(at)))]) : [];
  return new Map(rows.map(({ n, ...row }) => [people[n - 1].who, row]));
}

/** Whether more than half of the payments came at midnight to the second. Those are dates and no times, from a table or a list that knows only the day. */
export async function onlyDates(site: Site, range: Range): Promise<boolean> {
  const midnight = (zone: string) => `(ts at time zone ${zone})::time = '00:00'`;
  return (await askOne<{ dates: boolean | null }>(site.id, `select count(*) filter (where ${midnight("$4")} or ${midnight("'UTC'")}) * 2 > count(*) as dates from frondsight.events where site_id = $1 and revenue > 0 and ts >= $2 and ts < $3`, [site.id, range.from, range.to, site.timezone]))?.dates ?? false;
}
export const PEAK_FROM = 20;
/** The cell with the most payments, once there are enough and no other has as many. */
export function peakOf(cells: Cell[][]): { day: number; block: number } | null {
  const each = cells.flatMap((row, day) => row.map(({ payments }, block) => ({ day, block, payments }))).sort((a, b) => b.payments - a.payments);
  return each.reduce((sum, { payments }) => sum + payments, 0) >= PEAK_FROM && each[0].payments > each[1].payments ? { day: each[0].day, block: each[0].block } : null;
}

export interface Band { label: string; customers: number }
export interface Taken { /** Of how many customers the first visit is known, and of how many there are. */ known: number; customers: number; days: number | null; visits: number | null; /** How many paid on their first visit: they had come once, and paid within a day. Whoever came once and was charged at the end of a trial did not. */ atOnce: number; byDays: Band[]; byVisits: Band[] }
const DAYS: [label: string, most: number][] = [["The same day", 0], ...Array.from({ length: 10 }, (_, i): [string, number] => [i ? `${i + 1} days` : "1 day", i + 1]), ["11 to 15 days", 15], ["16 to 20 days", 20], ["21 to 30 days", 30], ["Over 30 days", Infinity]];
const VISITS: [label: string, most: number][] = [...Array.from({ length: 9 }, (_, i): [string, number] => [i ? `${i + 1} visits` : "1 visit", i + 1]), ["10 or more", Infinity]];
const spread = (bands: [string, number][], values: number[]): Band[] => bands.map(([label, most], i) => ({ label, customers: values.filter(value => value <= most && (!i || value > bands[i - 1][1])).length }));
export function takenOf(buyers: Pick<Buyer, "days" | "visits">[]): Taken {
  const days = buyers.flatMap(buyer => buyer.days ?? []), visits = buyers.flatMap(buyer => buyer.visits ?? []);
  return { known: visits.length, customers: buyers.length, days: median(days), visits: median(visits), atOnce: buyers.filter(({ days, visits }) => visits === 1 && days! < 1).length, byDays: spread(DAYS, days.map(Math.floor)), byVisits: spread(VISITS, visits) };
}

/** The latest so many customers are looked at, each for so many days before the first payment. */
const LATEST = 2_000, LOOK_BACK = 90, LISTED = 7, COMPARED = 4_000;
export interface Before {
  step: Condition; label: string; /** Which share of the customers did it, and how often each of them. */ share: number; customers: number; times: number; /** What these customers paid in the period. */ revenue: number;
  /** Beside accounts that did not pay, over the same first hours of both. Null where there is nothing to compare. `says` is 1 for more often, -1 for less often and 0 for what can be chance. */ beside: { paid: number; others: number; says: 1 | 0 | -1 } | null;
}
export interface Befores { rows: Before[]; /** How many customers were looked at. */ customers: number; /** Accounts that began in the period, how many paid and how many did not, and for how long both were watched. Null when the filters ask what no account knows. */ compared: { paid: number; others: number; hours: number; /** Too few on one side. */ thin: boolean } | null }
/** What customers did before their first payment, the most common first, and whether others did it as well. `own` are the filters as accounts can follow them, or null when they cannot, see `alsoFor`. */
export async function doneBefore(site: Site, range: Range, buyers: Buyer[], own: Filters | null = {}): Promise<Befores> {
  const latest = [...buyers].sort((a, b) => b.at - a.at).slice(0, LATEST), id = (kind: string) => latest.map(({ who }) => (who.startsWith(kind) ? who.slice(2) : null));
  const read = (column: string) => `select e.name, case when e.name = '$pageview' then e.path end as path from frondsight.events e where e.site_id = $1 and e.${column} and e.ts >= t.at - interval '${LOOK_BACK} days' and e.ts < t.at and e.revenue is null and (e.name = '$pageview' or not starts_with(e.name, '$'))`;
  const [called, hidden, rows, beside] = await Promise.all([titles(site.id), hiddenEvents(site.id),
    latest.length ? ask<{ name: string; path: string | null; customers: number; times: number; revenue: number }>(site.id, `
      select name, path, count(*) as customers, sum(times)::float8 as times, sum(revenue)::float8 as revenue from (
        select d.name, d.path, t.n, t.revenue, count(*) as times from unnest($2::text[], $3::text[], $4::timestamptz[], $5::float8[]) with ordinality as t(a, u, at, revenue, n)
          cross join lateral (${read("account_id = t.a")} union all ${read("user_id = t.u and e.account_id is null")}) d group by 1, 2, 3, 4) x
      group by 1, 2 order by 3 desc, 4 desc, 1, 2 limit 100`, [site.id, id("a:"), id("u:"), latest.map(({ at }) => new Date(at)), latest.map(({ revenue }) => revenue)]) : [],
    own && compare(site, range, own),
  ]);
  const same = (a: Condition, b: Condition) => a.page === b.page && a.event === b.event;
  return {
    customers: latest.length, compared: beside?.compared ?? null,
    // What says that somebody is a customer or has an account is no news about them.
    rows: rows.filter(({ name, path }) => (name === "$pageview" ? path !== null : !aboutCustomers(name) && name !== site.signup_event && !hidden.has(name))).slice(0, LISTED).map(({ name, path, customers, times, revenue }) => {
      const step: Condition = path !== null ? { page: path } : { event: name }, found = beside?.each.find(one => same(one.step, step)), { paid, others } = beside?.compared ?? { paid: 0, others: 0 };
      return { step, label: conditionLabel(step, called), customers, share: customers / latest.length, times: times / customers, revenue, beside: found && paid && others ? { paid: found.finished / paid, others: (found.people - found.finished) / others, says: found.score >= 3 ? 1 : found.score <= -3 ? -1 : 0 } : null };
    }),
  };
}

/** Accounts that began in the period, those that paid beside those that did not, as `drivers` compares them in a funnel. */
async function compare(site: Site, range: Range, filters: Filters) {
  const params = new Params(), began = "coalesce(a.created_at, a.first_seen_at)", id = params.add(site.id), from = params.add(range.from), to = params.add(range.to), passes = accountSql(params, site.id, filters).map(test => ` and ${test}`).join("");
  // What was read in the hours before the signup belongs to it. Of whoever agreed, visits long before are known as well, and those would make the first hours of the two sides something else.
  const rows = await ask<{ id: string; began: Date; won: Date | null }>(site.id, `select a.id, least(a.began, (select min(s.started_at) from frondsight.sessions s where s.site_id = ${id} and s.account_id = a.id and s.started_at > a.began - interval '1 day')) - interval '1 millisecond' as began, ${paidSql(site, id, "a.id")} as won
    from (select a.id, ${began} as began from frondsight.accounts a where a.site_id = ${id} and not a.excluded and ${began} >= ${from} and ${began} < ${to}${passes} order by 2 desc limit ${COMPARED}) a`, params.values);
  const took = rows.flatMap(({ began, won }) => (won ? Math.max(0, won.getTime() - began.getTime()) : [])).sort((a, b) => a - b), now = new Date();
  // Everybody is watched until a quarter of the customers had paid, and whoever is younger than that has not had the time.
  const funnel = { entity: "account" as const, ordering: "sequential" as const, window_hours: Math.max(60_000, took[took.length >> 2] ?? 0) / 3_600_000, steps: [{ event: "signed_up" }, { event: "paid" }] };
  const found = await drivers(site, funnel, rows.map(({ id, began, won }) => ({ entity: id, entered: began.getTime(), reached: won ? 2 : 1, times: won ? [began.getTime(), Math.max(began.getTime(), won.getTime())] : [began.getTime()] })), now), one = found.each[0];
  const old = rows.filter(({ began, won }) => won || began.getTime() + funnel.window_hours * 3_600_000 <= now.getTime()), paid = one ? one.finished + one.othersFinished : old.filter(({ won }) => won).length;
  return { each: found.each, compared: { paid, others: one ? one.people + one.others - paid : old.length - paid, hours: found.hours, thin: found.thin } };
}

export interface LikelyAccount extends Likely { id: string; props: Record<string, unknown>; last: Date | null }
/** The accounts that are most likely to pay next, or why nobody can say. Null where that is switched off. */
export async function likelyNext(site: Site, filters: Filters = {}, most = 10): Promise<{ rows: LikelyAccount[]; text: string; known: boolean } | null> {
  const rating = await ratingOf(site);
  if (!rating?.known) return rating && { rows: [], text: rating.text, known: false };
  const { rows } = await listAccounts(site, { sort: "likely", perPage: most, filters }), rated = await likelyFor(site, rating, rows.map(({ id }) => id));
  return { known: true, text: rating.text, rows: rows.flatMap(({ id, props, last_seen_at }) => { const likely = rated.get(id); return likely ? [{ id, props, last: last_seen_at, ...likely }] : []; }) };
}
