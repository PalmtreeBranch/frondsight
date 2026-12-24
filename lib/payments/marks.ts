/** How the ids of a provider are written here, and where a shop looks after its sales over there. The files that need this lead to each other, so this one asks for nothing. */
import type { Other } from "./types.ts";

/** What stands before the ids of a provider, so that two of them never mean the same thing by accident. */
const MARKS = {
  polar: { customer: "polar:", payment: "po:" }, paddle: { customer: "paddle:", payment: "pa:" }, dodo: { customer: "dodo:", payment: "dodo:" }, creem: { customer: "creem:", payment: "creem:" },
  // The plugin for WordPress sends the same orders over the usual address, where every id gets "s:". So both write one line.
  woocommerce: { customer: "wc_", payment: "s:wc:" }, shopify: { customer: "shopify_", payment: "sh:" },
} as const satisfies Record<Other, { customer: string; payment: string }>;
/** Who a customer is here, as long as nobody knows their account: in the props of a payment, in `stripe_customers` and as an account of their own. */
export const customerOf = (provider: Other, id: string) => `${MARKS[provider].customer}${id}`;
/** And back: which provider knows this customer, and by what id. */
export function whoIs(customer: string): { provider: Other; id: string } | null {
  for (const [provider, { customer: mark }] of Object.entries(MARKS)) if (customer.startsWith(mark) && customer.length > mark.length) return { provider: provider as Other, id: customer.slice(mark.length) };
  return null;
}
/** The key of a payment, a refund or a subscription, under which it is stored once. */
export const keyOf = (provider: Other, id: string) => `${MARKS[provider].payment}${id}`;
/** And back: the number that a payment has over there. */
export const numberOf = (provider: Other, key: string) => key.slice(MARKS[provider].payment.length);

/** The two whose sandbox is a place of its own. */
export const polarAt = (test: boolean) => (test ? "https://sandbox.polar.sh" : "https://polar.sh");
export const paddleAt = (test: boolean) => `https://${test ? "sandbox-" : ""}vendors.paddle.com`;
