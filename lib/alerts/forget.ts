import { randomUUID } from "node:crypto";
import type { Queryable } from "../core/db.ts";
import { asStored } from "./words.ts";

/** Out of a text of its own a zero byte is taken by itself, see core/db.ts, and out of a list it is not. */
const plain = (ids: string[]) => ids.map(id => id.replaceAll("\0", ""));
/**
 * Takes along every message that says something about these accounts, users or visitors, whether it waits or went out, and
 * whatever still stands on the list of what just happened. Their events have to be gone already.
 */
export async function forgetMessages(db: Queryable, siteId: string, accounts: string[], users: string[], visitors: string[] = []): Promise<void> {
  await db.query("delete from frondsight.sent where site_id = $1 and (account_id = any($2) or about -> 'accounts' ?| $2 or about -> 'ids' ->> 'user' = any($3) or about -> 'ids' ->> 'visitor' = any($4))", [siteId, ...[accounts, users, visitors].map(plain)]);
  await db.query("delete from frondsight.alert_queue q where q.site_id = $1 and not exists (select 1 from frondsight.events e where e.id = q.event_id)", [siteId]);
}

/** The kind of message whose words go as soon as nobody tries any more. */
export const ERASED = "erased";
/**
 * The programs that want to do the same hear which account was erased. The id waits here until it has arrived, a day at most,
 * and stands neither in the key nor in the column for accounts.
 */
export async function tellErased(db: Queryable, siteId: string, accountId: string): Promise<void> {
  await db.query("insert into frondsight.sent (site_id, kind, key, place, about) select $1, $2, $3, 'hook:' || id, $4::jsonb from frondsight.hooks where site_id = $1 and erased and enabled and last_at is not null",
    [siteId, ERASED, `${ERASED}:${randomUUID()}`, asStored({ type: "account.erased", path: `/${encodeURIComponent(siteId)}/accounts`, message: { subject: "An account was erased", intro: "", lines: [] }, facts: { account: accountId } })]);
}

/** A site that is deleted is in nobody's message of the morning any more, and a message about no site ends. */
export async function dropMornings(db: Queryable, sites: string[]): Promise<void> {
  if (!sites.length) return;
  await db.query("delete from frondsight.mornings where sites <@ $1", [sites]);
  await db.query("update frondsight.mornings m set sites = array(select site from unnest(m.sites) site where site <> all($1)) where m.sites && $1", [sites]);
}
