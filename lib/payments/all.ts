/** The providers that somebody can connect beside Stripe, in the order in which they stand on the page. */
import { creem } from "./creem.ts";
import { dodo } from "./dodo.ts";
import { paddle } from "./paddle.ts";
import { polar } from "./polar.ts";
import { shopify } from "./shopify.ts";
import type { PaymentProvider } from "./types.ts";
import { woocommerce } from "./woocommerce.ts";

export const PAYMENT_PROVIDERS: readonly PaymentProvider[] = [polar, paddle, dodo, creem, woocommerce, shopify];
/** The one with this name, or null for a name that somebody made up. Stripe has files of its own. */
export const providerBy = (name: unknown): PaymentProvider | null => PAYMENT_PROVIDERS.find(provider => provider.id === name) ?? null;
