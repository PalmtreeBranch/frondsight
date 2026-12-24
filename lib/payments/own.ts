/**
 * Payments that one's own server sends or that stand in one's own database, on a site where a provider such as Stripe tells of
 * the same ones. Somebody can say that only the provider's count (`sites.own_payments`). From then on what comes in of one's own
 * keeps everything but its amount. That stands beside it in `was`, so it can be brought back to the cent.
 */
import type { Queryable } from "../core/db.ts";

/** Who tells of a payment on behalf of the shop itself. Everybody else who brings money is a provider. */
export const OWN = "('server', 'sync')";
export const isOwn = (source: string): boolean => source === "server" || source === "sync";
/** An amount that was left out. It is never one that somebody forgot to send: that has nothing beside it either. */
export const leftOut = (row: string) => `(${row}.revenue is null and ${row}.was is not null)`;
/** Whether a provider tells of the payments of the site `s`, with a key or with messages. */
const TOLD = `(s.stripe_secret_enc is not null or exists (select 1 from frondsight.stripe_connections c where c.site_id = s.id) or exists (select 1 from frondsight.payment_connections c where c.site_id = s.id))`;

export interface OwnPayments {
  /** Somebody said that only the provider's count. */ once: boolean;
  /** And a provider is connected, so an amount that is new is left out. Without one, nobody else would tell of it. */ leaves: boolean;
}
/** Asked in every transaction that stores such amounts, because the site that somebody holds can be some seconds old. */
export async function ownPayments(db: Queryable, siteId: string): Promise<OwnPayments> {
  const row = (await db.query(`select s.own_payments = 'leave' as once, s.own_payments = 'leave' and ${TOLD} as leaves from frondsight.sites s where s.id = $1`, [siteId])).rows[0];
  return { once: row?.once ?? false, leaves: row?.leaves ?? false };
}
/** A trial that your server told of as if it were a payment. What a subscription tells has "@" in its key. An id of yours can hold one too, and then the end of the key says it. */
export const TRIAL = "e.source = 'server' and e.name = 'trial_started' and starts_with(e.dedupe_key, 's:') and (position('@' in e.dedupe_key) = 0 or e.dedupe_key like '%:trial')";
