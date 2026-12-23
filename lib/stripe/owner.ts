import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { goneAmong } from "../ingest/erase.ts";
import { attributeAccounts, touchAccount } from "../ingest/identity.ts";
import { cleanId } from "../ingest/privacy.ts";
import { linkVisit, visitKey, visitOf } from "../ingest/visit.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";

export const idOf = (value: any): string | null => { const id = typeof value === "string" ? value : value?.id; return typeof id === "string" && /^[A-Za-z0-9_]{1,120}$/.test(id) ? id : null; };

const detailsOf = (object: any): any[] => [object?.metadata, object?.subscription_details?.metadata, object?.parent?.subscription_details?.metadata, object?.lines?.data?.[0]?.metadata].filter(data => data && typeof data === "object");
/** Your account id, from wherever your checkout put it. */
function accountIn(object: any): unknown {
  for (const data of detailsOf(object)) { const value = data.account_id ?? data.accountId ?? data.org_id ?? data.orgId ?? data.organization_id ?? data.organizationId; if (value) return value; }
  return object?.client_reference_id;
}

/**
 * Many shops write their own id under a name of their own, such as "workspace" or "supabaseUUID". When it is one that is
 * known here, that says enough. A short one is left alone, because the user with number 12 is not the account with number 12.
 */
async function knownIn(db: Queryable, siteId: string, object: any): Promise<string | null> {
  const values = [...new Set(detailsOf(object).flatMap(data => Object.values(data)).filter((value): value is string => typeof value === "string" && value.length >= 8 && value.length <= 128 && !value.includes("\0")))].slice(0, 50);
  if (!values.length) return null;
  const { rows } = await db.query("select id from frondsight.accounts where site_id = $1 and id = any($2) union select account_id from frondsight.users where site_id = $1 and id = any($2) and account_id is not null limit 2", [siteId, values]);
  return rows.length === 1 ? rows[0].id : null;
}

/** Everything of one account goes to another, because they turned out to be the same customer. */
export async function moveAccount(db: Queryable, siteId: string, from: string, to: string) {
  if (from === to) return;
  await touchAccount(db, siteId, { id: to, trusted: true });
  for (const table of ["events", "sessions", "leads", "subscriptions"]) await db.query(`update frondsight.${table} set account_id = $3 where site_id = $1 and account_id = $2`, [siteId, from, to]);
  const { rows: people } = await db.query(`update frondsight.users u set account_id = $3 where u.site_id = $1 and u.account_id = $2 returning ${grown("users", "u", "before.id = u.id")}`, [siteId, from, to]);
  await db.query(`update frondsight.accounts a set created_at = coalesce(a.created_at, b.created_at), first_seen_at = least(a.first_seen_at, b.first_seen_at), last_seen_at = greatest(a.last_seen_at, b.last_seen_at), made_by = null
    from frondsight.accounts b where a.site_id = $1 and a.id = $3 and b.site_id = $1 and b.id = $2`, [siteId, from, to]);
  await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = $2", [siteId, from]);
  // What was said about it is about the other one now, so its link leads there, and erasing that one takes it along.
  await db.query("update frondsight.sent set account_id = $3 where site_id = $1 and account_id = $2", [siteId, from, to]);
  const { rows: gone } = await db.query(`delete from frondsight.accounts where site_id = $1 and id = $2 returning ${sizeOf("accounts")} as bytes`, [siteId, from]);
  tallyRoom(db, people.reduce((sum, row) => sum + row.grown, 0) - gone.reduce((sum, row) => sum + row.bytes, 0));
  await attributeAccounts(db, siteId, to);
}

/**
 * From here on, everything this customer of Stripe pays belongs to that account, and so does what came before it was known.
 * `corrected` is for when the customer itself names the account: then what went to the old one goes along. `database` is the
 * connected one that says so, when Stripe does not.
 */
export async function linkCustomer(db: Queryable, siteId: string, customer: string, accountId: string, { corrected = false, database = null }: { corrected?: boolean; database?: string | null } = {}) {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], before = link?.account_id;
  if (before !== accountId || (link.made_by && !database)) {
    const { rows } = await db.query(link
      ? `update frondsight.stripe_customers c set account_id = $3, made_by = $4 where c.site_id = $1 and c.customer_id = $2 returning ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`
      : `insert into frondsight.stripe_customers as c (site_id, customer_id, account_id, made_by) values ($1, $2, $3, $4) on conflict (site_id, customer_id) do nothing returning ${sizeOf("stripe_customers", "c")} as grown`, [siteId, customer, accountId, database]);
    // Somebody else has just written the same customer down. Its room counts once, so it is looked at again.
    if (!rows.length) return linkCustomer(db, siteId, customer, accountId, { corrected, database });
    tallyRoom(db, rows[0].grown);
  }
  // Payments can arrive before the event that says whose they are.
  const old = corrected && before && before !== accountId ? before : null;
  await db.query("update frondsight.events set account_id = $3 where site_id = $1 and source = 'stripe' and (account_id is null or account_id = $4) and props ->> 'customer' = $2", [siteId, customer, accountId, old]);
  await db.query("update frondsight.subscriptions set account_id = $3 where site_id = $1 and customer_id = $2 and (account_id is null or account_id = $4)", [siteId, customer, accountId, old]);
  // Somebody bought straight from a page, and got an account under the customer's own id. Now the real one is known.
  if (before === customer) await moveAccount(db, siteId, customer, accountId);
}

/**
 * Who pays for whom, as your database tells it: pairs of a customer in Stripe and an account. What Stripe said itself stays, and
 * so does an account that your database still names for the same customer. Returns how many belong to somebody else.
 */
export async function linkCustomers(db: Queryable, siteId: string, pairs: [customer: string, account: string][], database: string, claims: (customers: string[]) => Promise<[customer: string, account: string][]>): Promise<number> {
  if (!pairs.length) return 0;
  const customers = [...new Set(pairs.map(([customer]) => customer))], gone = await goneAmong(db, siteId, { customer: customers }), key = (customer: string, account: string) => `${customer} ${account}`;
  // What a database said that is no longer connected is nobody's word any more.
  const links = new Map((await db.query("select customer_id, account_id, case when made_by is not null and not exists (select 1 from frondsight.sources s where s.id = made_by) then $3 else made_by end as made_by from frondsight.stripe_customers where site_id = $1 and customer_id = any($2)", [siteId, customers, database])).rows.map(row => [row.customer_id as string, { account: row.account_id as string, database: row.made_by as string | null }]));
  const contested = [...new Set(pairs.flatMap(([customer, account]) => { const link = links.get(customer); return link?.database === database && link.account !== account ? [customer] : []; }))];
  const named = new Set([...pairs, ...(contested.length ? await claims(contested) : [])].map(([customer, account]) => key(customer, account)));
  let others = 0;
  for (const [customer, account] of pairs) {
    const link = links.get(customer);
    if (gone("customer", customer) || link?.account === account) continue;
    // The customer's own id stands in for an account until somebody knows the real one.
    if (link && link.account !== customer && (link.database !== database || named.has(key(customer, link.account)))) { others++; continue; }
    await linkCustomer(db, siteId, customer, account, { corrected: true, database });
    links.set(customer, { account, database });
  }
  return others;
}

export interface Owner { accountId: string | null; /** The object itself says whose it is. */ named: boolean }

/** Whose this is. Nothing when it belongs to somebody who was erased. `at` is when an account begins that has to be made for it. */
export async function ownerOf(db: Queryable, site: Site, object: any, customer: string | null, at: Date, payment: string | null = null): Promise<Owner | null> {
  const given = accountIn(object), visit = visitKey(given), sent = visit ? null : cleanId(given, site.privacy_guard).id ?? (await knownIn(db, site.id, object));
  const gone = await goneAmong(db, site.id, { account: [sent], customer: [customer] });
  if (gone("account", sent) || gone("customer", customer)) return null;
  let accountId: string | null = sent ?? (customer ? (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2", [site.id, customer])).rows[0]?.account_id ?? null : null);
  // A refund of a one-time payment names neither a customer nor an account, only the payment.
  if (!accountId && payment) accountId = (await db.query("select account_id from frondsight.events where site_id = $1 and source = 'stripe' and props ->> 'payment' = $2 and account_id is not null limit 1", [site.id, payment])).rows[0]?.account_id ?? null;
  if (visit && !accountId) {
    // Someone who bought straight from a page, without an account in your product. The Stripe customer becomes the account.
    accountId = (await visitOf(db, site.id, visit))?.accountId ?? customer ?? `buyer_${visit.replace(/-/g, "").slice(0, 12)}`;
    await touchAccount(db, site.id, { id: accountId!, createdAt: at, first: at, trusted: true });
  }
  if (visit && accountId) await linkVisit(db, site.id, visit, accountId);
  if ((sent || visit) && accountId && customer) await linkCustomer(db, site.id, customer, accountId, { corrected: object?.object === "customer" });
  return { accountId, named: Boolean((sent || visit) && accountId) };
}
