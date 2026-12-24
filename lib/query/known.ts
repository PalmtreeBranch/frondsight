import { hiddenEvents } from "../event-names.ts";
import { ask } from "./ask.ts";

/**
 * Every event name with how often it came in the last 90 days, the most common first. It jumps through the index from one
 * name to the next instead of reading every event, because editors ask for this each time they open.
 */
export const eventNames = (siteId: string) => ask<{ name: string; count: number; last: Date }>(siteId, `
  with recursive names as (
    (select name, 1 as n from frondsight.events where site_id = $1 order by name limit 1)
    union all select (select e.name from frondsight.events e where e.site_id = $1 and e.name > names.name order by e.name limit 1), n + 1 from names where names.name is not null and n < 2000
  ), hidden as (
    select e.name, count(*) as count from frondsight.accounts x join frondsight.events e on e.site_id = x.site_id and e.account_id = x.id where x.site_id = $1 and x.excluded and e.ts > now() - interval '90 days' group by 1
  )
  select names.name, greatest(0, (select count(*) from frondsight.events e where e.site_id = $1 and e.name = names.name and e.ts > now() - interval '90 days') - coalesce(hidden.count, 0)) as count,
    (select max(ts) from frondsight.events e where e.site_id = $1 and e.name = names.name) as last
  from names left join hidden using (name) where names.name <> '$pageview' order by 2 desc, 3 desc, 1 limit 300`, [siteId]);

/** Names that a website, a server or Stripe already sends. Read from a database as well, each would count twice. */
export const sentNames = async (siteId: string): Promise<string[]> => (await ask<{ name: string }>(siteId, `
  with recursive names as (
    (select name, 1 as n from frondsight.events where site_id = $1 order by name limit 1)
    union all select (select e.name from frondsight.events e where e.site_id = $1 and e.name > names.name order by e.name limit 1), n + 1 from names where names.name is not null and n < 2000
  )
  select name from names where name !~ '^\\$' and exists (select 1 from (select source from frondsight.events e where e.site_id = $1 and e.name = names.name order by ts desc limit 300) s where source <> 'sync')`, [siteId])).map(row => row.name);

export interface Known { events: string[]; pages: string[]; /** How often each of them was seen lately. */ counts: Record<string, number>; /** The names that the website answers to, the most common first. */ hosts?: string[] }

/** Names to choose from in editors: every event that nobody hid, and the pages viewed most among the latest fifty thousand views. */
export async function known(siteId: string): Promise<Known> {
  const [names, hidden, pages, hosts] = await Promise.all([eventNames(siteId), hiddenEvents(siteId), ask<{ path: string; count: number }>(siteId, "select path, count(*) as count from (select path from frondsight.events where site_id = $1 and name = '$pageview' order by ts desc limit 50000) e where path is not null group by 1 order by 2 desc, 1 limit 200", [siteId]),
    ask<{ hostname: string }>(siteId, "select hostname from (select hostname from frondsight.events where site_id = $1 and name = '$pageview' order by ts desc limit 50000) e where hostname is not null group by 1 order by count(*) desc, 1 limit 20", [siteId])]);
  const events = names.filter(row => !row.name.startsWith("$"));
  return { events: events.filter(row => !hidden.has(row.name)).map(row => row.name), pages: pages.map(row => row.path), hosts: hosts.map(row => row.hostname), counts: Object.fromEntries([...events.map(row => [row.name, row.count]), ...pages.map(row => [row.path, row.count])]) };
}

export interface KnownProp { key: string; values: { value: string; count: number }[] }

/** The properties an event has been sent with, and their most common values. Read from its latest five thousand. */
export async function knownProps(siteId: string, event: string): Promise<KnownProp[]> {
  const rows = await ask<{ key: string; value: string; count: number }>(siteId, `
    select key, value, count(*) as count from (select props from frondsight.events where site_id = $1 and name = $2 order by ts desc limit 5000) e, jsonb_each_text(e.props)
    group by 1, 2 order by 3 desc, 1, 2 limit 3000`, [siteId, event]);
  const found = new Map<string, KnownProp & { total: number }>();
  for (const { key, value, count } of rows) {
    const prop = found.get(key) ?? { key, values: [], total: 0 };
    prop.total += count;
    if (prop.values.length < 40 && value !== null) prop.values.push({ value, count });
    found.set(key, prop);
  }
  return [...found.values()].sort((a, b) => b.total - a.total || (a.key < b.key ? -1 : 1)).slice(0, 60).map(({ key, values }) => ({ key, values }));
}
