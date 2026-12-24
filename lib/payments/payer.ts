/**
 * One click to who it is. No names are stored here, so whoever wants to know who "cus_…" is asks whoever took their money. Out
 * of the numbers that stand with a payment comes the page of the customer over there or, where nobody can name one, the
 * number to look for.
 */
import type { Queryable } from "../core/db.ts";
import { ask } from "../query/ask.ts";
import { paddleAt, polarAt, whoIs } from "./marks.ts";
import { isProvider, PROVIDERS, type Provider } from "./names.ts";
import type { Link, Other } from "./types.ts";

export interface Payer { /** "Stripe" */ provider: string; /** A guest of a shop is known by the order alone, and some payments name nobody at all. */ what: "customer" | "order" | "payment"; /** The number, the way it is written over there. */ id: string; page: string | null }
export interface Payers {
  /** For the number of a customer the way it stands here, such as "cus_…" or "polar:…". Null for any other. */ who(customer: unknown): Payer | null;
  /** For an event, by who told of it and what came with it. Null when that was no payment provider. */ of(event: Told): Payer | null;
}
type Told = { source: string; props?: Record<string, unknown> | null };
const STRIPE = "https://dashboard.stripe.com/", ORDER = "order_", MOST = 20;
/** The page of a customer at the others. Null when there is none that can be named, or only the connection knew the address of the shop. */
const PAGES: Record<Other, (customer: string, link: Pick<Link, "settings" | "test">) => string | null> = {
  polar: (customer, { test }) => `${polarAt(test)}/to/dashboard/customers/${encodeURIComponent(customer)}`,
  paddle: (customer, { test }) => `${paddleAt(test)}/customers-v2/${encodeURIComponent(customer)}`,
  dodo: () => null, creem: () => null,
  woocommerce: (customer, { settings }) => (settings.shop && /^\d+$/.test(customer) ? `${settings.shop}/wp-admin/user-edit.php?user_id=${customer}` : null),
  shopify: (customer, { settings }) => (settings.shop && /^\d+$/.test(customer) ? `https://${settings.shop}/admin/customers/${customer}` : null),
};

/** `db` is for whoever is in the middle of a transaction. Everybody else waits in the line of the reports. */
export async function payersOf(siteId: string, db?: Queryable): Promise<Payers> {
  const text = "select provider, test, settings from frondsight.payment_connections where site_id = $1 union all select 'stripe', test, '{}' from frondsight.stripe_connections where site_id = $1";
  type Known = Pick<Link, "test" | "settings"> & { provider: Provider };
  const rows = db ? (await db.query(text, [siteId])).rows as unknown as Known[] : await ask<Known>(siteId, text, [siteId]), links = Object.fromEntries(rows.map(row => [row.provider, row])) as Partial<Record<Provider, Known>>;
  const atStripe = (what: Payer["what"], id: string): Payer => ({ provider: PROVIDERS.stripe, what, id, page: `${STRIPE}${links.stripe?.test ? "test/" : ""}${what}s/${id}` });
  const who = (customer: unknown): Payer | null => {
    if (typeof customer !== "string") return null;
    if (/^cus_\w+$/.test(customer)) return atStripe("customer", customer);
    // Payments of a sandbox leave with its connection, so what is left of one that is not connected any more is real.
    const known = whoIs(customer), guest = known?.provider === "woocommerce" && known.id.startsWith(ORDER);
    return known && { provider: PROVIDERS[known.provider], what: guest ? "order" : "customer", id: guest ? known.id.slice(ORDER.length) : known.id, page: PAGES[known.provider](known.id, links[known.provider] ?? { settings: {}, test: false }) };
  };
  return { who, of: ({ source, props }) => {
    if (!isProvider(source)) return null;
    const payment = props?.payment;
    return who(props?.customer) ?? (source === "stripe" && typeof payment === "string" && /^(pi|ch|py)_\w+$/.test(payment) ? atStripe("payment", payment) : null);
  } };
}
/** For a message, which can go where nothing is pressed: a link, or the number in words. */
export const payerLine = ({ provider, what, id, page }: Payer): { text: string; url?: string } => (page ? { text: `Open in ${provider}`, url: page } : { text: `${what[0].toUpperCase() + what.slice(1)} at ${provider}: ${id}` });
/** Beside each of these events who it was. Nothing is asked when no payment provider told of any. */
export async function withPayers<E extends Told>(siteId: string, events: E[]): Promise<(E & { payer?: Payer })[]> {
  if (!events.some(event => isProvider(event.source))) return events;
  const { of } = await payersOf(siteId);
  return events.map(event => { const payer = of(event); return payer ? { ...event, payer } : event; });
}
/** Who an account is wherever it paid. One that nobody knows more about goes by the number of a customer itself. Stripe makes no customer for somebody who buys once, so then it is their last payment. */
export async function payersFor(siteId: string, accountId: string): Promise<Payer[]> {
  const [{ who, of }, rows] = await Promise.all([payersOf(siteId), ask<{ customer_id: string }>(siteId, `select customer_id from frondsight.stripe_customers where site_id = $1 and account_id = $2 order by customer_id limit ${MOST}`, [siteId, accountId])]);
  const found = [...new Set([accountId, ...rows.map(row => row.customer_id)])].flatMap(id => who(id) ?? []);
  return found.length ? found : (await ask<Told>(siteId, "select source, props from frondsight.events where site_id = $1 and account_id = $2 and source = 'stripe' and revenue is not null and props ? 'payment' order by ts desc, id desc limit 1", [siteId, accountId])).flatMap(event => of(event) ?? []);
}
