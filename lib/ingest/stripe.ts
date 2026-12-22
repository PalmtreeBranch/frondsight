import { createHmac } from "node:crypto";
import { tx } from "../core/db.ts";
import { decrypt, safeEqual } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { goneAmong } from "./erase.ts";
import { touchAccount } from "./identity.ts";
import { cleanId, type Props } from "./privacy.ts";
import { insertEvent } from "./record.ts";
import { signal } from "./signals.ts";
import { linkVisit, visitKey, visitOf } from "./visit.ts";

const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
export const fromMinor = (amount: number, currency: string) => amount / (ZERO_DECIMAL.has(currency) ? 1 : THREE_DECIMAL.has(currency) ? 1000 : 100);

export function verifyStripe(body: string, header: string | null, secret: string, now = Date.now()): boolean {
  const parts = (header || "").slice(0, 2_000).split(",").map(part => part.trim().split("="));
  const time = parts.find(([key]) => key === "t")?.[1];
  if (!time || !/^\d{1,12}$/.test(time) || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
  return parts.some(([key, value]) => key === "v1" && !!value && safeEqual(value, expected));
}

/** Your account id, from wherever your checkout put it. */
function accountIn(object: any): unknown {
  const sources = [object?.metadata, object?.subscription_details?.metadata, object?.parent?.subscription_details?.metadata, object?.lines?.data?.[0]?.metadata];
  for (const data of sources) { const value = data?.account_id ?? data?.accountId ?? data?.org_id ?? data?.organization_id; if (value) return value; }
  return object?.client_reference_id;
}

const idOf = (value: any): string | null => { const id = typeof value === "string" ? value : value?.id; return typeof id === "string" && /^[A-Za-z0-9_]{1,120}$/.test(id) ? id : null; };
const cents = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) ? value : 0);
/** Why an invoice was made, in words that say whether the money is new. */
const REASONS: Record<string, string> = { subscription_create: "new", subscription_cycle: "renewal", subscription_update: "change", manual: "manual" };

/**
 * Paid invoices, one-time checkouts and refunds become revenue. Nothing else from the event is kept: no card, no customer
 * name, no email. A subscription's first payment arrives as an invoice, so its checkout is only used to learn who paid.
 */
export async function recordStripe(site: Site, event: any): Promise<"recorded" | "linked" | "ignored" | "test"> {
  const object = event?.data?.object, type = event?.type, eventId = idOf(event);
  if (!object || typeof object !== "object" || typeof type !== "string" || !eventId) return "ignored";
  // Payments made with Stripe's test cards are not revenue. Settings says that they arrived.
  if (event.livemode === false) { await signal(site.id, "stripe_test", type); return "test"; }
  void signal(site.id, "stripe_live", type);
  const customer = type.startsWith("customer.") && !type.startsWith("customer.subscription") ? idOf(object) : idOf(object.customer);
  const given = accountIn(object), visit = visitKey(given), named = visit ? null : cleanId(given, site.privacy_guard).id, objectId = idOf(object) ?? eventId, payment = idOf(object.payment_intent);
  const sent = typeof event.created === "number" && event.created > 946_684_800 && event.created < 1e11 ? event.created : Date.now() / 1000;
  const time = (seconds: unknown) => new Date((typeof seconds === "number" && seconds > 946_684_800 && seconds < 1e11 ? seconds : sent) * 1000);

  return tx(async db => {
    const gone = await goneAmong(db, site.id, { account: [named], customer: [customer] });
    if (gone("account", named) || gone("customer", customer)) return "ignored";
    let accountId = named ?? (customer ? (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2", [site.id, customer])).rows[0]?.account_id ?? null : null);
    // A refund of a one-time payment names neither a customer nor an account, only the payment.
    if (!accountId && payment) accountId = (await db.query("select account_id from frondsight.events where site_id = $1 and source = 'stripe' and props ->> 'payment' = $2 and account_id is not null limit 1", [site.id, payment])).rows[0]?.account_id ?? null;
    if (visit && !accountId) {
      // Someone who bought straight from a page, without an account in your product. The Stripe customer becomes the account.
      accountId = (await visitOf(db, site.id, visit))?.accountId ?? customer ?? `buyer_${visit.replace(/-/g, "").slice(0, 12)}`;
      await touchAccount(db, site.id, { id: accountId!, createdAt: time(null), first: time(null), trusted: true });
    }
    if (visit && accountId) await linkVisit(db, site.id, visit, accountId);
    const linked = Boolean((named || visit) && accountId && customer);
    if (linked) {
      await db.query("insert into frondsight.stripe_customers (site_id, customer_id, account_id) values ($1, $2, $3) on conflict (site_id, customer_id) do update set account_id = excluded.account_id", [site.id, customer, accountId]);
      // Payments can arrive before the event that says whose they are.
      await db.query("update frondsight.events set account_id = $3 where site_id = $1 and source = 'stripe' and account_id is null and props ->> 'customer' = $2", [site.id, customer, accountId]);
    }

    let name: string | null = null, minor = 0, ts = time(null), dedupe = "";
    const props: Props = customer ? { customer } : {};
    if (payment) props.payment = payment;
    if (type === "invoice.paid" && cents(object.amount_paid) > 0) {
      name = "invoice_paid"; minor = cents(object.amount_paid); ts = time(object.status_transitions?.paid_at); dedupe = `st:${objectId}`;
      if (REASONS[object.billing_reason]) props.reason = REASONS[object.billing_reason];
    } else if ((type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") && object.mode === "payment" && object.payment_status === "paid" && cents(object.amount_total) > 0 && !object.invoice) {
      name = "checkout_paid"; minor = cents(object.amount_total); dedupe = `st:${objectId}`;
    } else if (type === "charge.refunded") {
      // charge.refunded carries the running total. What changed is the difference to the total before this event.
      const refunded = cents(object.amount_refunded) - cents(event.data.previous_attributes?.amount_refunded);
      if (refunded > 0) { name = "refund"; minor = -refunded; dedupe = `st:${eventId}`; }
    }
    const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : "";
    if (!name || !/^[A-Z]{3}$/.test(currency)) return linked || (visit && accountId) ? "linked" : "ignored";

    const stored = await insertEvent(db, { siteId: site.id, ts, name, source: "stripe", accountId, revenue: fromMinor(minor, currency), currency, props, dedupe });
    if (stored && accountId) await touchAccount(db, site.id, { id: accountId, trusted: true });
    return "recorded";
  });
}

export const stripeSecret = (site: Site) => decrypt(site.stripe_secret_enc);
