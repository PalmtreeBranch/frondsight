/** Who can tell us about payments, by the word that is stored as the source of an event or a subscription. */
export const PROVIDERS = { stripe: "Stripe", polar: "Polar", paddle: "Paddle", dodo: "Dodo Payments", creem: "Creem", woocommerce: "WooCommerce", shopify: "Shopify" } as const;
export type Provider = keyof typeof PROVIDERS;
/** All but these are test versions, because nobody has tried them with a real account yet. The front page says so. */
export const TRIED: readonly Provider[] = ["stripe"];
export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(PROVIDERS, value);
/** Written out, so that Postgres can see that an index for payments fits. With a value in its place it cannot. */
export const fromProvider = (alias: string) => `${alias}.source in (${Object.keys(PROVIDERS).map(name => `'${name}'`).join(", ")})`;
/** The chore that reads all of them but Stripe. It stands here, because the files that need it lead to each other. */
export const PAYMENTS = "payments";
