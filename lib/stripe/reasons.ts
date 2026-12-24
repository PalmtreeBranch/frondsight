/**
 * Which payment of a subscription is which. Stripe says why it made an invoice, and that is no answer to whether the money is
 * new: after a trial or a free month the first payment is a renewal over there, because the subscription began with an invoice
 * over nothing. So the first invoice with money in it is `new`, whatever stands on it, and none after it is. What is paid for
 * an upgrade in between stays a `change`.
 *
 * Read with a key, everything from before is here, so the first one here is the first one. From messages alone nobody knows
 * what came before them. Then one counts as the first when something says so: Stripe, with an invoice for the beginning, or an
 * invoice over nothing that came before it.
 */
import type { Queryable } from "../core/db.ts";
import { dropEvents, insertEvent, tallyEvents, toCount } from "../ingest/event.ts";
import type { Props } from "../ingest/privacy.ts";
import { countSome } from "../money/counted.ts";
import { dayOf } from "../money/rates.ts";
import { round } from "../payments/common.ts";
import { listOf } from "./amounts.ts";
import { idOf } from "./owner.ts";

/** Why an invoice was made, in words that say whether the money is new. */
export const REASONS = new Map<unknown, string>([["subscription_create", "new"], ["subscription_cycle", "renewal"], ["subscription_update", "change"], ["subscription_threshold", "renewal"], ["subscription", "renewal"], ["manual", "manual"]]);

/** The subscription that an invoice is for, under the key it has here. Older versions of Stripe write it somewhere else. */
export function subscriptionOf(invoice: any): string | null {
  const line = listOf(invoice?.lines?.data)[0], id = idOf(invoice?.parent?.subscription_details?.subscription) ?? idOf(invoice?.subscription) ?? idOf((line?.parent?.subscription_item_details ?? line?.parent?.invoice_item_details)?.subscription) ?? idOf(line?.subscription);
  return id && `st:${id}`;
}

/** So many subscriptions of one customer that began for nothing are remembered until they are paid for. */
const FREE = 20;
/** A subscription began with an invoice over nothing. The customer has to be written down already. */
export const beganFree = (db: Queryable, siteId: string, customer: string, subscription: string) =>
  db.query(`update frondsight.stripe_customers set free = (free || $3::text)[greatest(1, coalesce(cardinality(free), 0) - ${FREE - 2}):] where site_id = $1 and customer_id = $2 and ($3 = any(free)) is not true`, [siteId, customer, subscription]);

/**
 * Says of everything that these customers paid for subscriptions what it was, now that all of it can be looked at together.
 * `whole` is when nothing from before can be missing. Gives back the payments of which something else was said before, for
 * `follow`.
 */
export async function judge(db: Queryable, siteId: string, customers: string[], whole: boolean): Promise<string[]> {
  // One look for each customer, which `offset 0` holds Postgres to. It does not know how little that is, and reads the whole table for a list.
  const { rows } = await db.query(`select e.* from unnest($2::text[]) c (id) cross join lateral (
      select p.id::text, p.ts, p.dedupe_key as key, split_part(p.dedupe_key, '/', 1) as bill, p.props ->> 'subscription' as subscription, p.props ->> 'reason' as reason, p.props ->> 'payment' as payment from frondsight.events p
      where p.site_id = $1 and p.source = 'stripe' and p.props ->> 'customer' = c.id and p.name = 'invoice_paid' and p.props ->> 'subscription' is not null and p.props ->> 'reason' is distinct from 'manual' offset 0) e order by e.ts, e.key`, [siteId, customers]);
  if (!rows.length) return [];
  const paid = Map.groupBy(rows as { id: string; bill: string; subscription: string; reason: string | null; payment: string | null }[], row => row.subscription), ids = [...paid.keys()];
  const moved = new Set((await db.query("select id from frondsight.subscriptions where site_id = $1 and id = any($2) and props ? 'moved'", [siteId, ids])).rows.map(row => row.id as string));
  const free = new Set((await db.query("select unnest(free) as id from frondsight.stripe_customers where site_id = $1 and customer_id = any($2) and free && $3", [siteId, customers, ids])).rows.map(row => row.id as string));
  const changed: { id: string; reason: string; payment: string | null }[] = [];
  for (const [subscription, list] of paid) {
    const first = list[0].bill, begins = whole || free.has(subscription) || list.some(({ reason }) => reason === "new");
    for (const { id, bill, reason: said, payment } of list) {
      const later = said === "new" || !said ? "renewal" : said, reason = bill !== first || moved.has(subscription) ? later : begins ? "new" : said;
      if (reason && reason !== said) changed.push({ id, reason, payment });
    }
  }
  if (changed.length) tallyEvents(db, (await db.query(`update frondsight.events e set props = e.props || jsonb_build_object('reason', t.reason) from unnest($2::bigint[], $3::text[]) as t (id, reason) where e.site_id = $1 and e.id = t.id ${toCount("e", true)}`, [siteId, changed.map(({ id }) => id), changed.map(({ reason }) => reason)])).rows);
  const done = ids.filter(id => free.has(id));
  if (done.length) await db.query("update frondsight.stripe_customers set free = nullif(array(select id from unnest(free) as f (id) where id <> all($3)), '{}') where site_id = $1 and customer_id = any($2) and free && $3", [siteId, customers, done]);
  return changed.flatMap(({ payment }) => payment ?? []);
}

interface Line { id: string; key: string; name: string; at: Date; account: string | null; amount: number; currency: string; props: Props; payment: string }
const told = (props: Props) => JSON.stringify(Object.entries(props).sort(([a], [b]) => (a < b ? -1 : 1)));
/**
 * What went back takes over from its payment whose it is and what that was for, whichever of the two was here first. And a bank
 * takes no more than what is left of the payment. What came before its payment was counted by the rate of its own day, and now
 * gets that of the payment, or the two would not be nothing together.
 */
export async function follow(db: Queryable, siteId: string, payments: string[]): Promise<void> {
  if (!payments.length) return;
  // One look for each payment, as above.
  const { rows } = await db.query(`select e.*, p.payment from unnest($2::text[]) p (payment) cross join lateral (
      select l.id::text, l.dedupe_key as key, l.name, l.ts as at, l.account_id as account, coalesce(l.was, l.revenue)::float8 as amount, coalesce(l.was_currency, l.currency) as currency, l.props from frondsight.events l
      where l.site_id = $1 and l.source = 'stripe' and l.props ->> 'payment' = p.payment and l.revenue is not null offset 0) e order by e.at, e.key`, [siteId, [...new Set(payments)]]), others: string[] = [];
  for (const lines of Map.groupBy(rows as Line[], line => line.payment).values()) {
    const paid = lines.find(line => line.name !== "refund"), back = lines.filter(line => line.name === "refund"), { customer, reason, subscription } = paid?.props ?? {};
    if (!paid || !back.length) continue;
    // One payment can have been for two invoices, and then it stands here twice.
    let left = lines.reduce((sum, line) => sum + (line.props.dispute ? 0 : line.amount), 0);
    for (const line of back) {
      // Only its payment knows what it was for. And that can turn out to be something else than what was said first.
      const { reason: _reason, subscription: _subscription, ...own } = line.props, props: Props = { ...own, ...(customer ? { customer } : {}), ...(reason ? { reason } : {}), ...(subscription ? { subscription } : {}) }, taken = line.props.dispute && line.currency === paid.currency, amount = taken ? -round(Math.max(0, Math.min(-line.amount, left))) : line.amount, account = paid.account ?? line.account;
      if (taken) left += amount;
      if (!amount) await dropEvents(db, "site_id = $1 and dedupe_key = $2", [siteId, line.key]);
      else if (amount !== line.amount || account !== line.account || told(props) !== told(line.props)) await insertEvent(db, { siteId, ts: line.at, name: line.name, source: "stripe", accountId: account, revenue: amount, currency: line.currency, props, dedupe: line.key }, true);
      else if (dayOf(line.at) !== dayOf(paid.at)) others.push(line.id);
    }
  }
  await countSome(db, siteId, others);
}
