import { one } from "../core/db.ts";

/**
 * Somebody paid first and signed up later, or a person turned out to belong to a team. Until then an account of its own stood in
 * for the real one, and a message of that time links to it. This says where it went, or null when there is nothing to lead to.
 */
export const joinedTo = async (siteId: string, id: string): Promise<string | null> => (await one<{ id: string }>(
  `select a.id from (select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2 union all select account_id from frondsight.sent where site_id = $1 and about ->> 'path' = $3) x
   join frondsight.accounts a on a.site_id = $1 and a.id = x.account_id where a.id <> $2 limit 1`, [siteId, id, `/${encodeURIComponent(siteId)}/accounts/${encodeURIComponent(id)}`]))?.id ?? null;
