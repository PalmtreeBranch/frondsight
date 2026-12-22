import { sha256 } from "../core/secret.ts";
import { tx, type Queryable } from "../core/db.ts";

type Kind = "account" | "user" | "customer";
/** What is left of an erased id: enough to recognise it when it is sent again, and nothing that says whose it was. */
const mark = (siteId: string, kind: Kind, id: string) => sha256(`${siteId}:${kind}:${id}`);

export type Gone = (kind: Kind, id: string | null | undefined) => boolean;

/** Your database keeps sending rows, and an open tab keeps sending events. What was erased must not come back that way. */
export async function goneAmong(db: Queryable, siteId: string, ids: Partial<Record<Kind, Iterable<string | null | undefined>>>): Promise<Gone> {
  const marks = new Set<string>();
  for (const [kind, list] of Object.entries(ids) as [Kind, Iterable<string | null | undefined>][]) for (const id of list) if (id) marks.add(mark(siteId, kind, id));
  if (!marks.size) return () => false;
  const found = new Set((await db.query("select hash from frondsight.erased where site_id = $1 and hash = any($2)", [siteId, [...marks]])).rows.map(row => row.hash as string));
  return found.size ? (kind, id) => !!id && found.has(mark(siteId, kind, id)) : () => false;
}

async function forget(db: Queryable, siteId: string, kind: Kind, ids: string[]) {
  if (ids.length) await db.query("insert into frondsight.erased (site_id, kind, hash) select $1, $2, unnest($3::text[]) on conflict do nothing", [siteId, kind, ids.map(id => mark(siteId, kind, id))]);
}

/** Everything known about one account and the people in it, removed for good. */
export async function eraseAccount(siteId: string, accountId: string): Promise<number> {
  return tx(async db => {
    const people = (await db.query("select id from frondsight.users where site_id = $1 and account_id = $2", [siteId, accountId])).rows.map(row => row.id as string);
    const customers = (await db.query("select customer_id from frondsight.stripe_customers where site_id = $1 and account_id = $2", [siteId, accountId])).rows.map(row => row.customer_id as string);
    // The marks go in first, so an event that arrives while the rest is being removed is already refused.
    await forget(db, siteId, "account", [accountId]);
    await forget(db, siteId, "user", people);
    await forget(db, siteId, "customer", customers);
    const events = await db.query("delete from frondsight.events where site_id = $1 and (account_id = $2 or (account_id is null and user_id = any($3)))", [siteId, accountId, people]);
    await db.query("delete from frondsight.sessions where site_id = $1 and (account_id = $2 or (account_id is null and user_id = any($3)))", [siteId, accountId, people]);
    for (const table of ["users", "alert_firings", "stripe_customers"]) await db.query(`delete from frondsight.${table} where site_id = $1 and account_id = $2`, [siteId, accountId]);
    await db.query("delete from frondsight.accounts where site_id = $1 and id = $2", [siteId, accountId]);
    return events.rowCount ?? 0;
  }, { slow: true });
}

export async function eraseUser(siteId: string, userId: string): Promise<number> {
  return tx(async db => {
    await forget(db, siteId, "user", [userId]);
    const events = await db.query("delete from frondsight.events where site_id = $1 and user_id = $2", [siteId, userId]);
    await db.query("delete from frondsight.sessions where site_id = $1 and user_id = $2", [siteId, userId]);
    await db.query("delete from frondsight.users where site_id = $1 and id = $2", [siteId, userId]);
    return events.rowCount ?? 0;
  }, { slow: true });
}
