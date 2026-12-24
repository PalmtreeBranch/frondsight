import { billingSettings } from "../operator.ts";
import { planById, type Interval, type Plan, type PlanId } from "./plans.ts";

/**
 * How what is sold here stands at Stripe. A price over there is never changed: a new amount is a new price that takes the
 * lookup key, and whoever bought the old one keeps it. What somebody gets for a price stands in the price itself.
 */
export const lookupKey = (plan: Plan, interval: Interval) => `frondsight_${plan.id}_${interval}`;
/** Each plan is a product, because Checkout and invoices show the name of the product, and the one of a price to nobody. */
export const productId = (plan: Plan) => `frondsight_${plan.id}`;
export const cents = (plan: Plan, interval: Interval) => Math.round(plan[interval] * 100);
/** "€12 a month, without VAT", for a mail, where nothing beside it says what comes on top. */
export const costs = (plan: Plan) => `€${plan.month} a month${billingSettings().tax === "off" ? "" : ", without VAT"}`;

/** What somebody gets for this price. Undefined when it does not say so, or says something that nobody here knows. */
export function soldFor(price: any): { plan: PlanId; events: number } | undefined {
  const plan = planById(price?.metadata?.plan), events = /^[1-9]\d{0,11}$/.test(price?.metadata?.events ?? "") ? Number(price.metadata.events) : 0;
  return plan && events ? { plan: plan.id, events } : undefined;
}

/** Where a price at Stripe is not what is sold here, such as "the amount is 1500 and not 1200". Empty when it is right. */
export function differences(price: any, plan: Plan, interval: Interval): string[] {
  const compared: [what: string, is: unknown, should: unknown][] = [
    ["the amount", price.unit_amount, cents(plan, interval)], ["the currency", price.currency, "eur"], ["the tax behavior", price.tax_behavior, "exclusive"],
    ["the interval", price.recurring?.interval_count === 1 ? price.recurring.interval : "another one", interval],
    ["plan in the metadata", price.metadata?.plan, plan.id], ["interval in the metadata", price.metadata?.interval, interval], ["events in the metadata", price.metadata?.events, String(plan.events)],
  ];
  return compared.filter(([, is, should]) => is !== should).map(([what, is, should]) => `${what} is ${is ?? "missing"} and not ${should}`);
}
