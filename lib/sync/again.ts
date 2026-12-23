import type { Queryable } from "../core/db.ts";

/**
 * Has every line read from its start that can say what a payment provider calls a subscription or a customer, in all
 * databases of a site. Who tells of those is another one now: what a table says of them counts again, or does not any more.
 */
export async function readPayersAgain(db: Queryable, siteId: string) {
  // A read that is running would write its place over what is reset here. So it ends, and the next one begins anew.
  await db.query("update frondsight.sources set version = version + 1 where site_id = $1 and (mapping ? 'subscriptions' or jsonb_path_exists(mapping, '$.accounts[*].stripe_customer'))", [siteId]);
  await db.query(`update frondsight.source_cursors c set cursor_ts = null, cursor_id = '' from frondsight.sources s where s.id = c.source_id and s.site_id = $1
    and c.stream in (select name #>> '{}' from jsonb_path_query(s.mapping, '$.subscriptions[*].name') name union all select name #>> '{}' from jsonb_path_query(s.mapping, '$.accounts[*] ? (exists (@.stripe_customer)).name') name)`, [siteId]);
}
