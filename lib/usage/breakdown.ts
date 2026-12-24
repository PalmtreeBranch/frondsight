import { sql } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "../query/ask.ts";
import { monthOfDay } from "../workspace/standing.ts";
import { MADE, usageOf } from "./meter.ts";

/**
 * What filled a month of the plan: which site, what kind of events, and which of them came most. A day is counted from the
 * events themselves once it is over, by the small work `usage`, and today when somebody looks. The table `usage` only knows
 * the sum of everything, because it is written with every event and has to stay small.
 */

/** What an event was. Each belongs to the first of these that fits, so the parts never add up one of them twice. */
export const KINDS = { money: "Payments and subscriptions", leads: "Leads", views: "Page views", browser: "Events from the website", server: "From your server", sync: "From your database" } as const;
export type Kind = keyof typeof KINDS;
const KIND = `case when e.source not in ('browser', 'server', 'sync') or e.revenue is not null then 'money' when starts_with(e.dedupe_key, 'l:') then 'leads'
  when e.name = '$pageview' then 'views' else e.source end`;

/** So many names of a site are kept for each day. What comes less often fills no month. */
const NAMES = 20;
/** What was sent today is counted anew after so many seconds at the earliest, however often somebody opens the page. */
const FRESH = 600;

export const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const start = (day: string) => new Date(`${day}T00:00:00Z`);
export const daysLater = (day: string, days: number) => dayOf(new Date(start(day).getTime() + days * 86_400_000));
/** The month before this one, such as "2026-11". */
export const monthBefore = (month: string) => monthOfDay(new Date(start(`${month}-01`).getTime() - 1));

/** What one site took in on one day. */
interface Sums { kinds: Partial<Record<Kind, number>>; names: Record<string, number> }
const SUMS = `with came as materialized (select e.name, ${KIND} as kind, count(*) as n from frondsight.events e where e.site_id = $1 and e.ts >= $2 and e.ts < $3 group by 1, 2),
    sums as (select (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, sum(n) as n from came group by 1) k) as kinds,
      (select coalesce(jsonb_object_agg(name, n), '{}') from (select name, sum(n) as n from came where name <> '$pageview' group by 1 order by 2 desc, 1 limit ${NAMES}) most) as names)`;
const during = (siteId: string, day: string) => [siteId, start(day), start(daysLater(day, 1))];

/** Counts a day that is over, and puts it in the place of what was counted before. A day without anything leaves no row. */
const countDay = (siteId: string, day: string) => ask(siteId, `${SUMS}, gone as (delete from frondsight.usage_sites where site_id = $1 and day = $4::date and not exists (select 1 from came))
  insert into frondsight.usage_sites as u (site_id, day, kinds, names) select s.id, $4::date, sums.kinds, sums.names from frondsight.sites s, sums where s.id = $1 and exists (select 1 from came)
  on conflict (site_id, day) do update set kinds = excluded.kinds, names = excluded.names`, [...during(siteId, day), day]);

/** What the workspace had taken in on each day when it was counted for this site. */
export interface Counted { days?: Record<string, number> }

/**
 * Counts every day of this and the last month that is over, and whose sum is another one than when it was counted last. So
 * what arrives late shows up, and so does the history of a database that somebody has just connected. After `forMs` it stops,
 * and says that there is more to do.
 */
export async function countSite(site: Pick<Site, "id" | "workspace_id">, { days: before = {} }: Counted, { now, signal, forMs }: { now: Date; signal?: AbortSignal; forMs: number }): Promise<{ days: Record<string, number>; more: boolean }> {
  const today = dayOf(now), days: Record<string, number> = {}, until = performance.now() + forMs;
  let more = false;
  // The newest first, because that is what somebody looks at.
  for (const { day, events } of (await daysOf(site.workspace_id, now)).reverse()) {
    if (day === today) continue;
    const known = before[day] ?? 0;
    // Asked before it is counted: what arrives in between changes the sum, and the day has its turn once more.
    if (known === events) days[day] = events;
    else if (signal?.aborted || performance.now() >= until) { days[day] = known; more = true; }
    else { await countDay(site.id, day); days[day] = events; }
  }
  return { days, more };
}

/** A day in UTC, and how many events the plan counts on it. */
export interface Day { day: string; events: number }
/** Every day of the last month and of this one until today, the newest last. None from before the workspace was made, because that uses up no month. */
export const daysOf = (workspaceId: string, now: Date): Promise<Day[]> => sql(`select to_char(d, 'YYYY-MM-DD') as day, greatest(0, coalesce(u.events, 0)) as events
  from frondsight.workspaces w cross join generate_series(greatest(${MADE}, $2::date), $3::date, interval '1 day') d left join frondsight.usage u on u.workspace_id = w.id and u.day = d::date
  where w.id = $1 order by d`, [workspaceId, `${monthBefore(monthOfDay(now))}-01`, dayOf(now)]);

interface Row extends Sums { site_id: string; day: string }
/** What stands in no row yet: today, and yesterday as long as the small work has not come round to it. */
const uncounted = (workspaceId: string, sites: { id: string }[], today: string): Promise<Row[]> => kept(workspaceId, `fills ${today} ${sites.map(({ id }) => id).join(" ")}`, FRESH, async () => {
  const yesterday = daysLater(today, -1), done = new Set((await sql<{ site_id: string }>("select site_id from frondsight.usage_sites where site_id = any($1) and day = $2", [sites.map(({ id }) => id), yesterday])).map(({ site_id }) => site_id));
  const count = async (id: string, day: string): Promise<Row> => ({ site_id: id, day, ...(await ask<Sums>(id, `${SUMS} select kinds, names from sums`, during(id, day)))[0] });
  return Promise.all(sites.flatMap(({ id }) => [count(id, today), ...(done.has(id) ? [] : [count(id, yesterday)])]));
});

export interface SiteFill { id: string; name: string; events: number; /** The largest first, as in the others. */ kinds: [Kind, number][]; names: [string, number][] }
export interface Fills {
  /** Such as "2026-12". */ month: string; /** As the plan counts them. */ events: number; bytes: number;
  sites: SiteFill[]; kinds: [Kind, number][]; names: { site: SiteFill; name: string; events: number }[];
  /** What the parts do not add up to: what was deleted since, and what arrived in the last minutes. */ rest: number;
  /** The sites for which a day of this month still has to be counted. Then `rest` holds that as well. */ waiting: string[];
}

const sum = (values: Iterable<number>) => { let all = 0; for (const value of values) all += value; return all; };
/** In a map and never in an object, because an event can be called "__proto__". */
function add<Key>(into: Map<Key, number>, amounts: Iterable<[Key, number]>) { for (const [key, amount] of amounts) into.set(key, (into.get(key) ?? 0) + amount); return into; }
const largest = <Key>(parts: Map<Key, number>) => [...parts].sort(([a, m], [b, n]) => n - m || (String(a) < String(b) ? -1 : 1));

/** Where the small work has not caught up with a day that is over: nothing was counted yet, or something came late. */
const waitingOf = async (workspaceId: string, sites: { id: string }[], first: string, today: string) => (await sql<{ id: string }>(`select s.id from unnest($2::text[]) s (id) left join frondsight.chores c on c.id = 'usage' and c.site_id = s.id
  where exists (select 1 from frondsight.usage u join frondsight.workspaces w on w.id = u.workspace_id where u.workspace_id = $1 and u.day >= greatest(${MADE}, $3::date) and u.day < least($3::date + interval '1 month', $4::date)
    and greatest(0, u.events) <> coalesce((c.state -> 'days' ->> to_char(u.day, 'YYYY-MM-DD'))::bigint, 0))`, [workspaceId, sites.map(({ id }) => id), first, today])).map(({ id }) => id);

/** One month of a workspace in its parts. Sites that were deleted are no part any more, also while they could still be brought back. */
export async function fillsOf(workspaceId: string, month: string, now = new Date()): Promise<Fills> {
  const today = dayOf(now), first = `${month}-01`, [{ events, bytes }, sites] = await Promise.all([
    usageOf(workspaceId, start(first)), sql<{ id: string; name: string }>("select id, name from frondsight.sites where workspace_id = $1 and closed_at is null order by name, id", [workspaceId]),
  ]);
  const waiting = await waitingOf(workspaceId, sites, first, today), running = daysLater(today, -1).slice(0, 7) === month || today.slice(0, 7) === month, late = running ? (await uncounted(workspaceId, sites, today)).filter(({ day }) => day.startsWith(month)) : [];
  // What was counted a moment ago for whoever looked takes the place of an older row, and never stands beside it.
  const here = new Set(late.map(({ site_id, day }) => `${day} ${site_id}`)), rows = await sql<Row>(`select u.site_id, to_char(u.day, 'YYYY-MM-DD') as day, u.kinds, u.names from frondsight.usage_sites u join frondsight.workspaces w on w.id = $1
    where u.site_id = any($2) and u.day >= greatest(${MADE}, $3::date) and u.day < $3::date + interval '1 month'`, [workspaceId, sites.map(({ id }) => id), first]);
  const all = [...late, ...rows.filter(({ site_id, day }) => !here.has(`${day} ${site_id}`))];

  const filled = sites.map(({ id, name }): SiteFill => {
    const kinds = new Map<Kind, number>(), names = new Map<string, number>();
    for (const row of all) if (row.site_id === id) { add(kinds, Object.entries(row.kinds) as [Kind, number][]); add(names, Object.entries(row.names)); }
    return { id, name, events: sum(kinds.values()), kinds: largest(kinds), names: largest(names) };
  }).filter(site => site.events > 0).sort((a, b) => b.events - a.events);
  return {
    month, events, bytes, waiting, sites: filled, kinds: largest(filled.reduce((all, { kinds }) => add(all, kinds), new Map<Kind, number>())), rest: Math.max(0, events - sum(filled.map(site => site.events))),
    names: filled.flatMap(site => site.names.map(([name, events]) => ({ site, name, events }))).sort((a, b) => b.events - a.events),
  };
}

/** The parts are shares of this. For a moment they can be more than the plan has counted, because that is written down every two seconds. */
export const whole = ({ events, sites }: Fills) => Math.max(events, sum(sites.map(site => site.events)), 1);

/** How often an event was sent on a day, and in how many visits. Both are remembered for an hour. */
export const sentIn = (siteId: string, name: string, day: string): Promise<{ sent: number; visits: number }> => kept(siteId, `sent ${day} ${name}`, 3_600, async () =>
  (await ask<{ sent: number; visits: number }>(siteId, "select count(*) as sent, count(distinct e.session_id) as visits from frondsight.events e where e.site_id = $1 and e.ts >= $2 and e.ts < $3 and e.name = $4 and e.session_id is not null", [...during(siteId, day), name]))[0]);
