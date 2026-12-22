import { createHmac } from "node:crypto";
import { tx } from "../core/db.ts";
import { decrypt, safeEqual } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { touchAccount } from "./identity.ts";
import { cleanId } from "./privacy.ts";
import { insertEvent } from "./record.ts";

const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
export const fromMinor = (amount: number, currency: string) => amount / (ZERO_DECIMAL.has(currency) ? 1 : THREE_DECIMAL.has(currency) ? 1000 : 100);

export function verifyStripe(body: string, header: string | null, secret: string, now = Date.now()): boolean {
  const parts = (header || "").split(",").map(part => part.split("="));
  const time = parts.find(([key]) => key === "t")?.[1];
  if (!time || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
  return parts.some(([key, value]) => key === "v1" && !!value && safeEqual(value, expected));
}

/** Your account id, from wherever your checkout put it. */
function accountIn(object: any): unknown {
  const sources = [object?.metadata, object?.subscription_details?.metadata, object?.parent?.subscription_details?.metadata, object?.lines?.data?.[0]?.metadata];
  for (const data of sources) { const value = data?.account_id ?? data?.accountId ?? data?.org_id ?? data?.organization_id; if (value) return value; }
  return object?.client_reference_id;
}

const idOf = (value: any): string | null => (typeof value === "string" ? value : value?.id ?? null);

/**
 * Paid invoices, one-time checkouts and refunds become revenue. Nothing else from the event is kept: no card, no customer
 * name, no email. A subscription's first payment arrives as an invoice, so its checkout is only used to learn who paid.
 */
export async function recordStripe(site: Site, event: any): Promise<"recorded" | "linked" | "ignored"> {
  const object = event?.data?.object;
  if (!object || typeof event.id !== "string") return "ignored";
  const customer = event.type.startsWith("customer.") && !event.type.startsWith("customer.subscription") ? idOf(object) : idOf(object.customer);
  const named = cleanId(accountIn(object), site.privacy_guard).id;
  const time = (seconds: unknown) => new Date((typeof seconds === "number" ? seconds : event.created) * 1000);

  return tx(async db => {
    if (named && customer) {
      await db.query("insert into frondsight.stripe_customers (site_id, customer_id, account_id) values ($1, $2, $3) on conflict (site_id, customer_id) do update set account_id = excluded.account_id", [site.id, customer, named]);
      // Payments can arrive before the event that says whose they are.
      await db.query("update frondsight.events set account_id = $3 where site_id = $1 and source = 'stripe' and account_id is null and props ->> 'customer' = $2", [site.id, customer, named]);
    }
    const accountId = named ?? (customer ? (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2", [site.id, customer])).rows[0]?.account_id ?? null : null);

    let name: string | null = null, minor = 0, ts = time(null), dedupe = "";
    if (event.type === "invoice.paid" && object.amount_paid > 0) { name = "invoice_paid"; minor = object.amount_paid; ts = time(object.status_transitions?.paid_at); dedupe = `st:${object.id}`; }
    else if ((event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") && object.mode === "payment" && object.payment_status === "paid" && object.amount_total > 0 && !object.invoice) { name = "checkout_paid"; minor = object.amount_total; dedupe = `st:${object.id}`; }
    // charge.refunded carries the running total. What changed is the difference to the total before this event.
    else if (event.type === "charge.refunded") {
      const refunded = Number(object.amount_refunded) - Number(event.data.previous_attributes?.amount_refunded ?? 0);
      if (refunded > 0) { name = "refund"; minor = -refunded; dedupe = `st:${event.id}`; }
    }
    if (!name) return named && customer ? "linked" : "ignored";

    const currency = String(object.currency).toUpperCase();
    const stored = await insertEvent(db, { siteId: site.id, ts, name, source: "stripe", accountId, revenue: fromMinor(minor, currency), currency, props: customer ? { customer } : {}, dedupe });
    if (stored && accountId) await touchAccount(db, site.id, { id: accountId, ts, seen: false });
    return "recorded";
  });
}

export const stripeSecret = (site: Site) => decrypt(site.stripe_secret_enc);
