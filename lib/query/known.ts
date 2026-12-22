import { sql } from "../core/db.ts";
import { eventNames } from "../ingest/record.ts";
/** Names to choose from in editors: every event, and the most viewed pages. */
export async function known(siteId: string): Promise<{ events: string[]; pages: string[] }> {
  const [events, pages] = await Promise.all([eventNames(siteId), sql<{ path: string }>("select path from frondsight.events where site_id = $1 and name = '$pageview' and path is not null and ts > now() - interval '90 days' group by 1 order by count(*) desc limit 200", [siteId])]);
  return { events: events.map(row => row.name).filter(name => !name.startsWith("$")), pages: pages.map(row => row.path) };
}
