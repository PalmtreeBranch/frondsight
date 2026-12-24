import type { Site } from "../core/sites.ts";
import { hiddenEvents, titles } from "../event-names.ts";
import { ask } from "./ask.ts";
import { among, bare, conditionLabel, type Condition, type Step } from "./conditions.ts";
import { apart, type FunnelProgress } from "./funnel-math.ts";
import { isWaiting, lastDone, type Entity, type FunnelShape } from "./funnels.ts";
import { aboutMoney } from "./meaning.ts";

/** Enough people to see a pattern, few enough that the answer comes while somebody is still editing. */
const SAMPLE = 2_000;
/** With fewer than this on either side, a difference cannot be told from chance. */
const LEAST = 10;

/** Whether a step is this event or this page already. On which host a page was seen is not asked. */
function covers({ page, event, match = "is" }: Condition, name: string, path: string | null): boolean {
  if (page === undefined) { const one = among(event ?? ""); return event === name || (one === null ? aboutMoney(name) : one === name); }
  if (path === null) return false;
  if (match === "has") return path.toLowerCase().includes(page.toLowerCase());
  if (match === "ends") return path.toLowerCase().endsWith(bare(page).toLowerCase());
  return (page.endsWith("*") ? path.startsWith(page.slice(0, -1)) || path === page.slice(0, -1).replace(/\/$/, "") : path === bare(page)) !== (match === "not");
}

/**
 * The events of a list of people, joined to a table `t` with the columns a (account or user), v (visitor) and the limits
 * `start` and `stop`. Each kind of id is looked up on its own, so its index is used.
 */
const eventsOf = (entity: Entity) => {
  const read = (test: string) => `select e.name, case when e.name = '$pageview' then e.path end as path from frondsight.events e where e.site_id = $1 and ${test} and e.ts > t.start and e.ts <= t.stop`;
  return `cross join lateral (${[...(entity === "visitor" ? [] : [read(entity === "user" ? "e.user_id = t.a" : "e.account_id = t.a")]), ...(entity === "visitor" || entity === "mixed" ? [read(`e.visitor_id = t.v${entity === "mixed" ? " and e.account_id is null" : ""}`)] : [])].join(" union all ")}) d`;
};
const ids = (entity: Entity, entities: string[]) => [
  entities.map(id => (entity === "visitor" ? null : entity === "mixed" ? (id.startsWith("a:") ? id.slice(2) : null) : id)),
  entities.map(id => (entity === "visitor" ? id : entity === "mixed" && id.startsWith("v:") ? id.slice(2) : null)),
];

export interface Followed { step: Condition; label: string; count: number; share: number }

/** What people did after a moment of their own, the most common first. Steps the funnel has already are left out, and what somebody hid. */
export async function doneAfter(site: Site, funnel: Pick<FunnelShape, "entity" | "window_hours" | "steps">, starts: { entity: string; at: number }[], limit = 6): Promise<Followed[]> {
  const sample = [...starts].sort((a, b) => b.at - a.at).slice(0, SAMPLE);
  if (!sample.length) return [];
  const [accounts, visitors] = ids(funnel.entity, sample.map(item => item.entity));
  const [called, hidden] = await Promise.all([titles(site.id), hiddenEvents(site.id)]), rows = await ask<{ name: string; path: string | null; count: number }>(site.id, `
    select d.name, d.path, count(distinct t.n) as count
    from (select a, v, start, start + $5::int * interval '1 hour' as stop, n from unnest($2::text[], $3::text[], $4::timestamptz[]) with ordinality as x(a, v, start, n)) t ${eventsOf(funnel.entity)}
    where d.name <> all($6::text[]) group by 1, 2 order by 3 desc, 1, 2 limit 60`, [site.id, accounts, visitors, sample.map(item => new Date(item.at)), funnel.window_hours, [...hidden]]);
  return rows.filter(row => (row.name === "$pageview" ? row.path !== null : !row.name.startsWith("$")) && !funnel.steps.some(step => covers(step, row.name, row.path))).slice(0, limit)
    .map(row => { const step: Condition = row.path !== null ? { page: row.path } : { event: row.name }; return { step, label: conditionLabel(step, called), count: row.count, share: row.count / sample.length }; });
}

export interface Driver { kind: "event" | "channel" | "prop"; name: string; value?: string; people: number; finished: number; others: number; othersFinished: number }
export interface Drivers { /** Too few finished or stopped to compare. */ thin: boolean; up: Driver[]; down: Driver[]; /** How long everybody was watched. */ hours: number; /** Every page and event that enough people did and enough did not, also those that make no difference. `score` is how far apart they are, see `apart`. */ each: (Driver & { step: Condition; score: number })[] }

/**
 * What those who finished have in common. What people did is compared over the same time for everybody: from the first step
 * until a quarter of the finishers were done, among those who had not finished by then. Without that, somebody who stayed
 * for longer would seem to finish because of everything they had time for. It shows what goes together, never why.
 */
export async function drivers(site: Site, funnel: FunnelShape, progress: FunnelProgress[], now = new Date()): Promise<Drivers> {
  const total = funnel.steps.length, windowMs = funnel.window_hours * 3_600_000, finished = (entry: FunnelProgress) => entry.reached === total;
  const decided = progress.filter(entry => finished(entry) || !isWaiting(entry, windowMs, now)).sort((a, b) => b.entered - a.entered).slice(0, SAMPLE * 2);
  const took = decided.filter(finished).map(entry => entry.times[total - 1] - entry.entered).sort((a, b) => a - b), watched = Math.max(60_000, took[took.length >> 2] ?? 0), hours = watched / 3_600_000;
  if (took.length < LEAST || decided.length - took.length < LEAST) return { thin: true, up: [], down: [], hours, each: [] };
  const still = decided.filter(entry => !finished(entry) || entry.times[total - 1] - entry.entered > watched), won = still.filter(finished).length, [accounts, visitors] = ids(funnel.entity, still.map(entry => entry.entity));
  const found: { driver: Driver; score: number }[] = [], each: Drivers["each"] = [];
  const add = (driver: Pick<Driver, "kind" | "name" | "value">, people: number, done: number, all: number, allDone: number, step?: Condition) => {
    const enough = people >= LEAST && all - people >= LEAST, score = enough ? apart(done, people, allDone, all) : 0, whole = { ...driver, people, finished: done, others: all - people, othersFinished: allDone - done };
    if (enough && step) each.push({ ...whole, step, score });
    if (Math.abs(score) >= 3) found.push({ driver: whole, score });
  };
  const [events, facts] = await Promise.all([
    ask<{ name: string; path: string | null; people: number; done: number }>(site.id, `
      select d.name, d.path, count(distinct t.n) as people, count(distinct t.n) filter (where t.won) as done
      from unnest($2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::boolean[]) with ordinality as t(a, v, start, stop, won, n) ${eventsOf(funnel.entity)} group by 1, 2 having count(distinct t.n) >= $7::int`,
      [site.id, accounts, visitors, still.map(entry => new Date(entry.entered)), still.map(entry => new Date(entry.entered + watched)), still.map(finished), LEAST]),
    funnel.entity === "visitor" || funnel.entity === "user" ? [] : ask<{ key: string | null; value: string; people: number; done: number; all: number; won: number }>(site.id, `
      with t as (select a.props, a.channel, x.won from unnest($2::text[], $3::boolean[]) as x(id, won) join frondsight.accounts a on a.site_id = $1 and a.id = x.id), whole as (select count(*) as "all", count(*) filter (where won) as won from t)
      select f.*, whole.* from whole, (
        select null as key, channel as value, count(*) as people, count(*) filter (where won) as done from t where channel is not null group by 2
        union all select p.key, p.value, count(*), count(*) filter (where won) from t, jsonb_each_text(t.props) p where p.value is not null group by 1, 2) f where f.people >= $4::int`, [site.id, ids(funnel.entity, decided.map(entry => entry.entity))[0], decided.map(finished), LEAST]),
  ]);
  const [called, hidden] = await Promise.all([titles(site.id), hiddenEvents(site.id)]);
  for (const row of events) if (!hidden.has(row.name) && (row.path !== null || !row.name.startsWith("$")) && !funnel.steps.some(step => covers(step, row.name, row.path))) { const step: Condition = row.path !== null ? { page: row.path } : { event: row.name }; add({ kind: "event", name: conditionLabel(step, called) }, row.people, row.done, still.length, won, step); }
  for (const row of facts) add({ kind: row.key === null ? "channel" : "prop", name: row.key ?? "Channel", value: row.value }, row.people, row.done, row.all, row.won);
  found.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  return { thin: false, hours, each, up: found.filter(({ score }) => score > 0).slice(0, 5).map(({ driver }) => driver), down: found.filter(({ score }) => score < 0).slice(0, 5).map(({ driver }) => driver) };
}

/** Where a step's people are looked for next: the moment each of them reached it. For one that must not happen it is that of the last thing they did. */
export const reachedStep = (progress: FunnelProgress[], step: number, only = false, steps: Step[] = []) => progress.filter(entry => (only ? entry.reached === step + 1 : entry.reached > step)).map(entry => ({ entity: entry.entity, at: entry.times[lastDone(steps, step)] }));
