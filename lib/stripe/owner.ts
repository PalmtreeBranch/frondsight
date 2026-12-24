import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { goneAmong } from "../ingest/erase.ts";
import { inherit, sourceOf, touchAccount } from "../ingest/identity.ts";
import { forgetCheckout, freshCheckout } from "../payments/checkouts.ts";
import { visitFrom, whoseOf } from "../payments/common.ts";
import { claimPayments, DATABASE, HEARSAY, Owners, takeAlong } from "../payments/owner.ts";
import type { Whose } from "../payments/types.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";

export const idOf = (value: any): string | null => { const id = typeof value === "string" ? value : value?.id; return typeof id === "string" && /^[A-Za-z0-9_]{1,120}$/.test(id) ? id : null; };

/** All that a shop can have written on this, and on what it was made from. Checkout and links for paying keep one id for it, and that is the account as well, or the visit. */
const writtenOn = (object: any): unknown[] => [object?.metadata, object?.subscription_details?.metadata, object?.parent?.subscription_details?.metadata, object?.lines?.data?.[0]?.metadata, { account_id: object?.client_reference_id }];

/** How a purchase came about, as far as it says why nobody knows what led to it: through a payment link, or out of code that writes the mark of DataFast and not ours. Settings tell from it what is missing. */
export function viaOf(object: any): "link" | "datafast" | null {
  if (idOf(object?.payment_link)) return "link";
  const { visit, datafast } = visitFrom(...writtenOn(object));
  return datafast && !visit ? "datafast" : null;
}

/** Everything of one account goes to another, because they turned out to be the same customer. `user` is for one that is new here, as in `touchAccount`: without it nobody would know the user with number 12 again. */
export async function moveAccount(db: Queryable, siteId: string, from: string, to: string, user?: boolean) {
  if (from === to) return;
  // Whoever pays for it just now, or says something about it, is waited for, because what they store has to go along. Those who come after this find it gone.
  await db.query("select 1 from frondsight.stripe_customers where site_id = $1 and account_id = $2 order by customer_id for update", [siteId, from]);
  await db.query("select 1 from frondsight.accounts where site_id = $1 and id = $2 for update", [siteId, from]);
  const source = await sourceOf(db, siteId, from);
  // Nobody knows when a number began that only stood in for an account, but its first visit or payment is here. An account that is much older did not come from there.
  if (source && !source.began) source.began = (await db.query("select least((select min(started_at) from frondsight.sessions where site_id = $1 and account_id = $2), (select min(ts) from frondsight.events where site_id = $1 and account_id = $2)) as began", [siteId, from])).rows[0].began;
  await touchAccount(db, siteId, { id: to, trusted: true, user });
  for (const table of ["events", "sessions", "leads", "subscriptions"]) await db.query(`update frondsight.${table} set account_id = $3 where site_id = $1 and account_id = $2`, [siteId, from, to]);
  const { rows: people } = await db.query(`update frondsight.users u set account_id = $3 where u.site_id = $1 and u.account_id = $2 returning ${grown("users", "u", "before.id = u.id")}`, [siteId, from, to]);
  // It can stand for the same customer at another provider as well.
  const { rows: tied } = await db.query(`update frondsight.stripe_customers c set account_id = $3 where c.site_id = $1 and c.account_id = $2 returning ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`, [siteId, from, to]);
  // What was said about the account goes along, but not what was said about its user, who stays one. Whatever the other account says itself counts more.
  const mine = "(b.props - coalesce((select array_agg(k) from frondsight.users u, jsonb_object_keys(u.props) k where u.site_id = b.site_id and u.id = b.id), '{}'))";
  const { rows: kept } = await db.query(`update frondsight.accounts a set created_at = coalesce(a.created_at, b.created_at), first_seen_at = least(a.first_seen_at, b.first_seen_at), last_seen_at = greatest(a.last_seen_at, b.last_seen_at), made_by = null,
      props = frondsight.merge_props(${mine}, a.props, '{}'), trusted_keys = array(select distinct k from unnest(a.trusted_keys || b.trusted_keys) k where a.props ? k or ${mine} ? k limit 100)
    from frondsight.accounts b where a.site_id = $1 and a.id = $3 and b.site_id = $1 and b.id = $2 returning ${grown("accounts", "a", "before.id = a.id")}`, [siteId, from, to]);
  await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = $2", [siteId, from]);
  // What was said about it is about the other one now, so its link leads there, and erasing that one takes it along.
  await db.query("update frondsight.sent set account_id = $3 where site_id = $1 and account_id = $2", [siteId, from, to]);
  const { rows: gone } = await db.query(`delete from frondsight.accounts where site_id = $1 and id = $2 returning ${sizeOf("accounts")} as bytes`, [siteId, from]);
  tallyRoom(db, [...people, ...tied, ...kept].reduce((sum, row) => sum + row.grown, 0) - gone.reduce((sum, row) => sum + row.bytes, 0));
  await inherit(db, siteId, to, source);
}

/**
 * From here on, everything this customer pays belongs to that account, and so does what came before it was known. That is one
 * of Stripe, or one of any provider that a connected database names.
 * `corrected` is for when the customer itself names the account: then what went to the old one goes along. `database` is the
 * connected one that says so, when Stripe does not. `user` is for `moveAccount`. True when they were known by a number until now, and all of that is the account's.
 */
export async function linkCustomer(db: Queryable, siteId: string, customer: string, accountId: string, { corrected = false, database = null, user }: { corrected?: boolean; database?: string | null; user?: boolean } = {}): Promise<boolean> {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], before = link?.account_id;
  if (before !== accountId || (link.made_by && !database)) {
    const { rows } = await db.query(link
      ? `update frondsight.stripe_customers c set account_id = $3, made_by = $4 where c.site_id = $1 and c.customer_id = $2 returning ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`
      : `insert into frondsight.stripe_customers as c (site_id, customer_id, account_id, made_by) values ($1, $2, $3, $4) on conflict (site_id, customer_id) do nothing returning ${sizeOf("stripe_customers", "c")} as grown`, [siteId, customer, accountId, database]);
    // Somebody else has just written the same customer down. Its room counts once, so it is looked at again.
    if (!rows.length) return linkCustomer(db, siteId, customer, accountId, { corrected, database, user });
    tallyRoom(db, rows[0].grown);
  }
  // Payments can arrive before the event that says whose they are.
  const old = (corrected || link?.made_by === HEARSAY) && before && before !== accountId ? before : null;
  await claimPayments(db, siteId, [[customer, accountId]], old);
  // Somebody bought straight from a page, and got an account under the customer's own id, or under the number that they have in a shop. Now the real one is known.
  return !!before && takeAlong(db, siteId, customer, before, accountId, link.made_by === HEARSAY, user);
}

/**
 * Who pays for whom, as your database tells it: pairs of a customer at a payment provider and an account. What the provider said itself stays, and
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

export interface Owner { accountId: string | null; userId: string | null; /** The object itself says whose it is. */ named: boolean; /** Whether the account is one user, for `touchAccount`. */ user?: boolean }
export interface About {
  /** The number of the customer in Stripe, and since when this is so. */
  customer: string | null; at: Date;
  /** Somebody has paid, or has a subscription. Whoever only stands in the list of customers gets no account from that alone. */
  pays: boolean;
  /** The keys under which it is stored here, and the payment that it is or that it went back to. A refund of a single payment names nobody. */
  keys?: string[]; payment?: string | null;
  /** The key of the subscription that is paid for. A table of the shop's own can know whose that is. */
  bill?: string | null;
  /** The past is being read, from the newest to the oldest. */
  past?: boolean;
}

/** Whose it is, as far as the shop has written it on this. */
function whoseIs(object: any, customer: string | null, guard: boolean): Whose {
  const written = writtenOn(object), who = whoseOf(customer, written, undefined, guard);
  return { ...who, vague: !!who.account && !whoseOf(customer, written.slice(0, -1), undefined, guard).account };
}

/** Whose this is, in the order that goes for every provider, see ../payments/owner.ts. Nothing when it belongs to somebody who was erased, or was ignored for good. */
export async function ownerOf(db: Queryable, site: Site, object: any, { customer, at, pays, keys = [], payment = null, bill = null, past = false }: About): Promise<Owner | null> {
  const paid = { who: whoseIs(object, customer, site.privacy_guard), customer, checkout: freshCheckout(idOf(object), at), at }, owners = await Owners.of(db, site, [paid], keys);
  if (keys.some(key => owners.gone("payment", key))) { if (paid.checkout) await forgetCheckout(db, site.id, paid.checkout); return null; }
  await owners.seat([paid.who]);
  const here: { account: string; database: string | null }[] = keys.length ? (await db.query(`select account_id as account, null as database from frondsight.events where site_id = $1 and dedupe_key = any($2) and account_id is not null
    union all select account_id, case when source = 'sync' then ${DATABASE} end from frondsight.subscriptions where site_id = $1 and (id = any($2) or (id = $3 and source = 'sync')) and account_id is not null`, [site.id, keys, bill])).rows : [], stored = here.find(({ database }) => !database)?.account, told = here.flatMap(({ account, database }) => (database ? [{ customer, account, database }] : []));
  await owners.hear(told);
  const beside = !stored && payment ? (await db.query("select account_id from frondsight.events where site_id = $1 and source = 'stripe' and props ->> 'payment' = $2 and account_id is not null limit 1", [site.id, payment])).rows[0]?.account_id : undefined;
  const owner = await owners.find(paid, stored ?? beside ?? told[0]?.account ?? null, { only: !pays, past, corrected: object?.object === "customer" });
  if (!owner) return null;
  await owners.save();
  return { accountId: owner.account, userId: owner.user, named: owner.said && !!owner.account, user: owner.account ? owners.isUser(owner.account) : undefined };
}
