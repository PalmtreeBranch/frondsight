/**
 * What a subscription in Stripe is worth a month, counted the way Stripe counts it: without tax, trials and metered usage,
 * and after discounts that never end. A discount that does end leaves the amount as it is, or every customer with a
 * welcome offer would look like an upgrade three months later.
 */
import type { Status } from "../ingest/subscriptions.ts";

// The Ugandan shilling and the Icelandic krona have no decimals either, but Stripe writes 5 of them as 500.
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
const units = (currency: string) => (ZERO_DECIMAL.has(currency) ? 1 : THREE_DECIMAL.has(currency) ? 1000 : 100);
export const fromMinor = (amount: number, currency: string) => amount / units(currency);
export const toMinor = (amount: number, currency: string) => Math.round(amount * units(currency));

/** Stripe counts in seconds. */
export const timeOf = (seconds: unknown): Date | null => (typeof seconds === "number" && seconds > 946_684_800 && seconds < 1e11 ? new Date(seconds * 1000) : null);
/** A list as Stripe writes it, or an empty one where something else stands. */
export const listOf = (value: unknown): any[] => (Array.isArray(value) ? value.filter(Boolean) : []);

/** Days in an average month. */
const MONTH = 30.4375, DAY = 86_400;
const LENGTH = new Map<unknown, number>([["day", 1 / MONTH], ["week", 7 / MONTH], ["month", 1], ["year", 12]]);

/** How many months one period of a price lasts. */
export const monthsOf = (recurring: any): number => (LENGTH.get(recurring?.interval) ?? 1) * (recurring?.interval_count > 0 ? recurring.interval_count : 1);
/** The same in words, such as "month" or "3 months", and back. */
export const intervalOf = (recurring: any): string => { const name = recurring?.interval ?? "month"; return recurring?.interval_count > 1 ? `${recurring.interval_count} ${name}s` : name; };
export const monthsIn = (interval: unknown): number => { const [, count, name] = /^(?:(\d+) )?([a-z]+?)s?$/.exec(String(interval)) ?? []; return monthsOf({ interval: name, interval_count: Number(count ?? 1) }); };

/** How many months lie between two moments. February and a month of 31 days are both one, and `expected` settles a close call. */
export function monthsBetween(start: number, end: number, expected?: number): number {
  const days = (end - start) / DAY, near = (months: number) => Math.abs(days - months * MONTH) <= 3.5;
  if (expected && near(expected)) return expected;
  const whole = Math.round(days / MONTH);
  return whole >= 1 && near(whole) ? whole : days / MONTH;
}

const number = (value: unknown) => { const read = typeof value === "string" ? Number(value) : value; return typeof read === "number" && Number.isFinite(read) ? read : 0; };
const unit = (price: any) => number(price?.unit_amount_decimal ?? price?.unit_amount);
const flat = (tier: any) => number(tier?.flat_amount_decimal ?? tier?.flat_amount);
export const isMetered = (price: any): boolean => price?.recurring?.usage_type === "metered";

/** What so many of a price cost for one period, in the smallest unit of the currency. */
export function priced(price: any, quantity: number): number {
  if (price?.billing_scheme !== "tiered") {
    const { divide_by: size, round } = price?.transform_quantity ?? {};
    return unit(price) * (size > 0 ? (round === "down" ? Math.floor : Math.ceil)(quantity / size) : quantity);
  }
  const tiers = listOf(price.tiers);
  if (price.tiers_mode === "volume") {
    const tier = tiers.find(item => item.up_to === null || quantity <= item.up_to);
    return tier ? flat(tier) + unit(tier) * quantity : 0;
  }
  // Graduated: the first ten cost this each, the next ten cost that.
  let sum = 0, before = 0;
  for (const tier of tiers) {
    const end = tier.up_to ?? Infinity;
    sum += flat(tier) + unit(tier) * (Math.min(quantity, end) - before);
    if (quantity <= end) break;
    before = end;
  }
  return sum;
}

/** The coupon behind a discount that never ends, in the shape of today and in the one before September 2025. */
function lastingCoupon(discount: any): any {
  const coupon = discount?.source?.coupon ?? discount?.coupon;
  return coupon && typeof coupon === "object" && coupon.duration === "forever" && !discount.end ? coupon : null;
}
export const lastingDiscounts = (discounts: any): any[] => listOf(discounts).filter(lastingCoupon);

/** `months` is how long a period lasts, because a fixed sum is taken off once per period. */
function discounted(monthly: number, discounts: any, currency: string, months: number): number {
  let left = monthly;
  for (const discount of lastingDiscounts(discounts)) {
    const coupon = lastingCoupon(discount), code = currency.toLowerCase();
    const off = coupon.currency && coupon.currency !== code ? coupon.currency_options?.[code]?.amount_off : coupon.amount_off;
    left = coupon.percent_off ? left * (1 - number(coupon.percent_off) / 100) : left - number(off) / months;
  }
  return Math.max(0, left);
}

/** The part of a bill that is left when the tax inside its prices is taken out. 1 when tax comes on top, or there is none. */
export function withoutTax(invoice: any): number {
  let sum = 0, tax = 0;
  for (const line of listOf(invoice?.lines?.data)) {
    if (number(line.amount) <= 0) continue;
    sum += number(line.amount);
    // Before March 2025 the same numbers stood in "tax_amounts".
    for (const item of listOf(line.taxes ?? line.tax_amounts)) if (item.tax_behavior === "inclusive" || item.inclusive === true) tax += number(item.amount);
  }
  return sum > 0 && tax > 0 && tax < sum ? 1 - tax / sum : 1;
}

export interface Worth { monthly: number; /** The product that costs most. */ product: string | null; interval: string | null; quantity: number | null }

/** Discounts of its own go before the one its customer has. An older subscription has one in "discount". */
export const discountsOf = (subscription: any): any[] => [subscription.discounts, [subscription.discount], [subscription.customer?.discount]].map(listOf).find(list => list.length) ?? [];

/** Each item holds its price in the currency of the subscription, with its tiers when it has any. */
export function worthOf(subscription: any, now = Date.now()): Worth {
  const currency = String(subscription.currency ?? "").toUpperCase();
  let sum = 0, shortest = Infinity, best = -1;
  const worth: Worth = { monthly: 0, product: null, interval: null, quantity: null };
  for (const item of listOf(subscription.items?.data)) {
    const price = item.price;
    if (!price?.recurring) continue;
    const months = monthsOf(price.recurring), quantity = typeof item.quantity === "number" ? item.quantity : 1, onTrial = number(item.current_trial?.end_date) * 1000 > now;
    const monthly = isMetered(price) || onTrial ? 0 : discounted(priced(price, quantity) / months, item.discounts, currency, months);
    sum += monthly;
    if (monthly > 0) shortest = Math.min(shortest, months);
    if (monthly > best) {
      best = monthly;
      Object.assign(worth, { product: typeof price.product === "string" ? price.product : price.product?.id ?? null, quantity: isMetered(price) ? null : quantity, interval: intervalOf(price.recurring) });
    }
  }
  const left = discounted(sum, discountsOf(subscription), currency, shortest === Infinity ? 1 : shortest) * withoutTax(subscription.latest_invoice);
  worth.monthly = fromMinor(left, currency);
  return worth;
}

/** Stripe calls a subscription incomplete until its first payment works, and forgets it after a day. Nobody was a customer then. */
export const STATUS = new Map<unknown, Status>([["trialing", "trial"], ["active", "active"], ["past_due", "late"], ["unpaid", "paused"], ["paused", "paused"], ["canceled", "ended"]]);

/** What is being sold, to tell a new plan or another number of seats from a plain renewal. */
export const soldIn = (subscription: any): string => JSON.stringify(listOf(subscription?.items?.data).map((item: any) => [item.price?.id ?? item.plan?.id ?? "", item.quantity ?? 1]).sort());

export interface Billed { subscription: string; at: Date; /** Empty when the bill only says that something changed that day. */ monthly: number | null; product: string | null }

/**
 * What an old bill tells about its subscriptions. A line for a whole period says how much, and a line for the rest of a
 * period says when it changed. Lines for usage, for one-time fees and for money given back say neither.
 */
export function billedBy(invoice: any, lines: any[], priceOf: (id: string) => any, lasting: (subscription: string) => string[]): Billed[] {
  const currency = String(invoice.currency ?? "").toUpperCase(), found = new Map<string, Billed & { best: number }>();
  for (const line of listOf(lines)) {
    const details = line.parent?.subscription_item_details ?? line.parent?.invoice_item_details, subscription = details?.subscription, at = timeOf(line.period?.start);
    if (typeof subscription !== "string" || !at || number(line.amount) < 0) continue;
    if (!details.proration && !line.parent.subscription_item_details) continue;
    const id = line.pricing?.price_details?.price, price = typeof id === "object" ? id : priceOf(id), product = line.pricing?.price_details?.product ?? null;
    if (isMetered(price)) continue;
    const key = `${subscription} ${line.period.start}`, known = found.get(key);
    if (details.proration) { if (!known) found.set(key, { subscription, at, monthly: null, product, best: -1 }); continue; }
    // For no time at all, no amount is one for a month.
    if (!(line.period.end > line.period.start)) continue;
    const keep = lasting(subscription), cuts = listOf(line.discount_amounts), idOf = (cut: any) => (typeof cut.discount === "string" ? cut.discount : cut.discount?.id);
    // Stripe may give the discount on a bill an id of its own. A subscription with a lasting discount then lost all of it here.
    const matching = cuts.filter(cut => keep.includes(idOf(cut))), off = keep.length ? (matching.length ? matching : cuts) : [];
    const inside = listOf(line.taxes ?? line.tax_amounts).filter((tax: any) => tax.tax_behavior === "inclusive" || tax.inclusive === true);
    const total = (list: any[]) => list.reduce((sum, item) => sum + number(item.amount), 0);
    const monthly = fromMinor(Math.max(0, number(line.amount) - total(off) - total(inside)), currency) / monthsBetween(line.period.start, line.period.end, price?.recurring ? monthsOf(price.recurring) : undefined);
    if (!known) found.set(key, { subscription, at, monthly, product, best: monthly });
    else { if (monthly > known.best) { known.best = monthly; known.product = product; } known.monthly = (known.monthly ?? 0) + monthly; }
  }
  return [...found.values()].map(({ best, ...bill }) => bill);
}
