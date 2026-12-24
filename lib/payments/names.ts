/** Who can tell us about payments, by the word that is stored as the source of an event or a subscription. */
export const PROVIDERS = { stripe: "Stripe", polar: "Polar", paddle: "Paddle", dodo: "Dodo Payments", creem: "Creem", woocommerce: "WooCommerce", shopify: "Shopify" } as const;
export type Provider = keyof typeof PROVIDERS;
/** All but these are test versions, because nobody has read a real account with them yet and found the totals right. The front page and the settings say so. */
export const TRIED: readonly Provider[] = ["stripe"];
export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(PROVIDERS, value);
/** Written out, so that Postgres can see that an index for payments fits. With a value in its place it cannot. */
export const fromProvider = (alias: string) => `${alias}.source in (${Object.keys(PROVIDERS).map(name => `'${name}'`).join(", ")})`;
/** Who counts our questions by our address, and not for each customer. A service asks them no more often than it has to, so there only a webhook brings a payment at once. */
export const SELDOM: Provider[] = ["paddle"];
/** The chore that reads all of them but Stripe. It stands here, because the files that need it lead to each other. */
export const PAYMENTS = "payments";
/** The chore that looks once a day whether one payment is told twice. */
export const TWICE = "twice";
