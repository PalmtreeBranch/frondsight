/** The providers that somebody can connect beside Stripe, in the order in which they stand on the page. */
import { whoIs } from "./common.ts";
import { creem } from "./creem.ts";
import { dodo } from "./dodo.ts";
import { paddle } from "./paddle.ts";
import { polar } from "./polar.ts";
import { shopify } from "./shopify.ts";
import type { Link, Other, PaymentProvider } from "./types.ts";
import { woocommerce } from "./woocommerce.ts";

export const PAYMENT_PROVIDERS: readonly PaymentProvider[] = [polar, paddle, dodo, creem, woocommerce, shopify];
/** The one with this name, or null for a name that somebody made up. Stripe has files of its own. */
export const providerBy = (name: unknown): PaymentProvider | null => PAYMENT_PROVIDERS.find(provider => provider.id === name) ?? null;
/**
 * The page of a customer at their provider, out of the id that they have here, such as "paddle:ctm_…". `links` holds the
 * connections of the site by the name of the provider. Null when there is no such page, or the provider is not connected any more.
 */
export function pageOf(customer: string, links: Partial<Record<Other, Pick<Link, "settings" | "test">>>): string | null {
  const who = whoIs(customer), link = who && links[who.provider];
  return link ? providerBy(who.provider)?.linkTo(who.id, link) ?? null : null;
}
