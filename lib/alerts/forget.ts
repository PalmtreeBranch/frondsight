import type { Queryable } from "../core/db.ts";

/**
 * Takes along every message that says something about these accounts or users, whether it waits or went out, and whatever
 * still stands on the list of what just happened. Their events have to be gone already.
 */
export async function forgetMessages(db: Queryable, siteId: string, accounts: string[], users: string[]): Promise<void> {
  await db.query("delete from frondsight.sent where site_id = $1 and (account_id = any($2) or about -> 'accounts' ?| $2 or about -> 'ids' ->> 'user' = any($3))", [siteId, accounts, users]);
  await db.query("delete from frondsight.alert_queue q where q.site_id = $1 and not exists (select 1 from frondsight.events e where e.id = q.event_id)", [siteId]);
}

/** A site that is deleted is in nobody's message of the morning any more, and a message about no site ends. */
export async function dropMornings(db: Queryable, sites: string[]): Promise<void> {
  if (!sites.length) return;
  await db.query("delete from frondsight.mornings where sites <@ $1", [sites]);
  await db.query("update frondsight.mornings m set sites = array(select site from unnest(m.sites) site where site <> all($1)) where m.sites && $1", [sites]);
}
