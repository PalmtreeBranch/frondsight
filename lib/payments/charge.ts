/**
 * A shop that takes cards through a Stripe account of its own. Where both of them are connected here, every order is told twice:
 * by the shop, which knows what was sold and which visit led to it, and by Stripe, which knows only the money. The order counts,
 * and what Stripe tells of the same payment makes way, whichever of the two comes first.
 *
 * WooCommerce knows the number that its payment has at Stripe, and the two find each other by that. Shopify only knows that the
 * money went through Stripe. Then the same amount in the same currency at the same moment is taken for the same money (`guess`).
 * Where that was the money of another sale, the sum is right all the same, because each of the two still counts once. So nothing
 * is concluded from it about who paid. An order that went through another Stripe account finds no payment here, and both count.
 *
 * In the props of an order `charge` is the number over there, or "stripe" as long as nobody knows it.
 */
import type { Queryable } from "../core/db.ts";
import { tallyEvents, toCount } from "../ingest/event.ts";
import type { Props } from "../ingest/privacy.ts";
import type { Other } from "./types.ts";

/** Stands in place of the number as long as nobody knows it. */
export const THROUGH = "stripe";
/** Stripe and a shop say within seconds of each other that a payment worked. */
const SAME = "2 minutes";

const NUMBER = /^(?:pi|ch|py)_[A-Za-z0-9_]{1,100}$/, leads = (id: string) => id.startsWith("pi_");
/** The numbers of a payment at Stripe among all this, and the one that everything over there goes by is the first. A shop keeps anything in such a place, so what looks different is passed over. */
export const numbersIn = (...values: unknown[]): string[] => [...new Set(values.filter((value): value is string => typeof value === "string" && NUMBER.test(value)))].sort((a, b) => Number(leads(b)) - Number(leads(a)));

/**
 * Nobody else stores a payment of Stripe until this is through: neither a read with the key, which holds the row, nor a message,
 * which has the lock as well. Whoever stores an order that went through Stripe takes both before everything else.
 */
export async function holdStripe(db: Queryable, siteId: string) {
  await db.query("select 1 from frondsight.stripe_connections where site_id = $1 for no key update", [siteId]);
  await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${siteId} told`]);
}

/** Has everything at Stripe read once more, because some of it is missing here: what made way for an order that is gone, or that turned out to be another one. Without a key nobody can read it. */
export const askAgain = (db: Queryable, siteId: string) => db.query("update frondsight.stripe_connections set again_at = now(), asked_at = null, counts = counts - 'next' where site_id = $1 and stage is null", [siteId]);

/** Something that Stripe told and that is here: a payment, or what went back of it. */
export interface Row { id: string; key: string; name: string; at: Date; account: string | null; user: string | null; amount: number; currency: string; props: Props; received: Date }
const ROW = "e.id::text, e.dedupe_key as key, e.name, e.ts as at, e.account_id as account, e.user_id as \"user\", coalesce(e.was, e.revenue)::float8 as amount, coalesce(e.was_currency, e.currency) as currency, e.props, e.received_at as received";
/** All that Stripe told of these payments. One look for each: Postgres knows nothing about how rare a number is, and for a list it reads the whole table. */
export async function rowsOf(db: Queryable, siteId: string, numbers: string[]): Promise<(Row & { payment: string })[]> {
  return numbers.length ? (await db.query(`select n.payment, ${ROW} from unnest($2::text[]) as n (payment) cross join lateral (select * from frondsight.events p where p.site_id = $1 and p.source = 'stripe' and p.props ->> 'payment' = n.payment and p.revenue is not null) e`, [siteId, numbers])).rows : [];
}

/** An order as its shop tells it. `ids` are its numbers at Stripe, and `at` the moments at which Stripe can have taken the money. */
export interface Order { key: string; ids: string[]; at: Date[]; amount: number; currency: string }
export interface Charged { /** What stands in `charge`. */ id: string; /** It only looks like the same money. */ guess: boolean; rows: Row[] }
/** What Stripe has told of these orders so far. */
export async function chargedFor(db: Queryable, siteId: string, orders: Order[]): Promise<Map<string, Charged>> {
  const found = new Map(orders.map(({ key, ids }): [string, Charged] => [key, { id: ids[0] ?? THROUGH, guess: false, rows: [] }])), by = Map.groupBy(await rowsOf(db, siteId, [...new Set(orders.flatMap(({ ids }) => ids))]), row => row.payment);
  for (const { key, ids } of orders) found.get(key)!.rows.push(...ids.flatMap(id => by.get(id) ?? []));
  // Everything that Stripe tells goes by the first number. Whoever knows that one and finds nothing is the first to tell.
  const open = orders.filter(({ key, ids }) => !found.get(key)!.rows.length && !ids.some(leads)).flatMap(({ key, at, amount, currency }) => at.map(moment => ({ key, moment, amount, currency })));
  if (!open.length) return found;
  const { rows: alike } = await db.query(`select n.key as order, e.payment from unnest($2::text[], $3::timestamptz[], $4::numeric[], $5::text[]) as n (key, at, amount, currency) cross join lateral (
      select p.id, p.props ->> 'payment' as payment, abs(extract(epoch from p.ts - n.at)) as gap from frondsight.events p where p.site_id = $1 and p.source = 'stripe' and p.name = 'payment_received' and p.revenue is not null and p.props ->> 'invoice' is null
        and p.ts between n.at - interval '${SAME}' and n.at + interval '${SAME}' and coalesce(p.was, p.revenue) = n.amount and coalesce(p.was_currency, p.currency) = n.currency order by gap, p.id limit 20) e
    where e.payment is not null order by e.gap, e.id, n.key`, [siteId, open.map(({ key }) => key), open.map(({ moment }) => moment), open.map(({ amount }) => amount), open.map(({ currency }) => currency)]);
  // The closest ones first, and each of them is the money of one order.
  const taken = new Map<string, string>();
  for (const { order, payment } of alike) if (!found.get(order)!.guess && !taken.has(payment)) { taken.set(payment, order); Object.assign(found.get(order)!, { id: payment, guess: true }); }
  for (const { payment, ...row } of await rowsOf(db, siteId, [...taken.keys()])) found.get(taken.get(payment)!)!.rows.push(row);
  return found;
}
/** Which of these numbers belong to an order that is here, and to which one. Some shops copy all that stood on a first order to the ones that follow. */
export async function claimed(db: Queryable, siteId: string, numbers: string[]): Promise<Map<string, string>> {
  return new Map(numbers.length ? (await db.query(`select e.props ->> 'charge' as id, e.dedupe_key as key from frondsight.events e where ${ORDERS} and e.props ->> 'charge' = any($2) and not e.props ? 'guess' order by e.ts desc, e.id desc`, [siteId, numbers])).rows.map(row => [row.id as string, row.key as string]) : []);
}

/** An order that went through Stripe. */
export interface Through { id: string; key: string; provider: Other; account: string | null; props: Props }
/** What Dodo took through Stripe counts at Stripe where all of it is read there with a key, see `choose` in keep.ts. Where only messages come in, it is as with a shop. */
const ORDERS = "e.site_id = $1 and e.props ->> 'charge' is not null and e.revenue is not null and e.name <> 'refund' and (e.source in ('woocommerce', 'shopify') or (e.source = 'dodo' and not exists (select 1 from frondsight.stripe_connections c where c.site_id = $1)))";
const THROUGH_IT = "select e.id::text, e.dedupe_key as key, e.source as provider, e.account_id as account, e.props from frondsight.events e where";

/** The order that a payment at Stripe is the money of, when it names one of these numbers. */
export const orderOf = async (db: Queryable, siteId: string, numbers: string[]): Promise<Through | undefined> =>
  (await db.query(`${THROUGH_IT} ${ORDERS} and e.props ->> 'charge' = any($2) order by e.props ? 'guess', e.ts, e.id limit 1`, [siteId, numbers])).rows[0];
/** The one that nobody knows a number of, and that is over the same amount at the same moment. */
export const orderLike = async (db: Queryable, siteId: string, { amount, currency, at }: { amount: number; currency: string; at: Date }): Promise<Through | undefined> =>
  (await db.query(`${THROUGH_IT} ${ORDERS} and e.props ->> 'charge' = '${THROUGH}' and e.ts between $2::timestamptz - interval '${SAME}' and $2::timestamptz + interval '${SAME}' and coalesce(e.was, e.revenue) = $3 and coalesce(e.was_currency, e.currency) = $4
    order by abs(extract(epoch from e.ts - $2::timestamptz)), e.id limit 1`, [siteId, at, amount, currency])).rows[0];
/** Writes on an order which payment at Stripe it was. */
export async function nameCharge(db: Queryable, siteId: string, order: Through, id: string, guess: boolean) {
  const { guess: _, ...props } = order.props;
  order.props = { ...props, charge: id, ...(guess ? { guess } : {}) };
  tallyEvents(db, (await db.query(`update frondsight.events e set props = $3 where e.site_id = $1 and e.id = $2 ${toCount("e", true)}`, [siteId, order.id, order.props])).rows);
}
