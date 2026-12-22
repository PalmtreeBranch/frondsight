import { sql } from "../core/db.ts";
import { eventNames } from "../ingest/record.ts";

export interface Known { events: string[]; pages: string[]; /** How often each of them was seen. */ counts: Record<string, number> }

/** Names to choose from in editors: every event, and the most viewed pages. */
export async function known(siteId: string): Promise<Known> {
  const [names, pages] = await Promise.all([eventNames(siteId), sql<{ path: string; count: number }>("select path, count(*) as count from frondsight.events where site_id = $1 and name = '$pageview' and path is not null and ts > now() - interval '90 days' group by 1 order by 2 desc limit 200", [siteId])]);
  const events = names.filter(row => !row.name.startsWith("$"));
  return { events: events.map(row => row.name), pages: pages.map(row => row.path), counts: Object.fromEntries([...events.map(row => [row.name, row.count]), ...pages.map(row => [row.path, row.count])]) };
}

export interface KnownProp { key: string; values: { value: string; count: number }[] }

/** The properties an event has been sent with, and their most common values. Read from its latest five thousand. */
export async function knownProps(siteId: string, event: string): Promise<KnownProp[]> {
  const rows = await sql<{ key: string; value: string; count: number }>(`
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
