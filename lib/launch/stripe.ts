import { checkKey } from "../billing/setup.ts";
import { stripe, StripeError } from "../billing/stripe.ts";
import { billingSettings } from "../operator.ts";
import { quoted, without, type Found } from "./found.ts";

export interface Charged extends Found { /** Nobody pays real money with this key. */ test?: boolean }

/** Whose key it is, whether real money moves with it, and whether it may do all that `billing setup` and the plans need. */
export async function tryStripe(): Promise<Charged> {
  const { key } = billingSettings(), no = (...text: string[]): Charged => ({ fine: false, text: text.map(line => without([key], line)) });
  if (!key) return { fine: true, text: ["There is no key for Stripe. So the service has no plans, and nobody has a limit."] };
  if (/^pk_/.test(key)) return no("This is the key that starts with pk_, which web pages show to everybody. The service needs a restricted one, which starts with rk_, or the secret one, which starts with sk_.");
  if (/^whsec_/.test(key)) return no("This is the signing secret of an endpoint. The key starts with rk_ or sk_.");
  const kind = /^[sr]k_(test|live)_\w+$/.exec(key)?.[1];
  if (!kind) return no("A key of Stripe starts with rk_live_, sk_live_, rk_test_ or sk_test_, and has only letters and digits after that. Was it copied whole?");
  const test = kind === "test", text: string[] = [];
  try {
    await checkKey(true);
    // A restricted key often may not ask this. Then nobody knows it here, and that is said.
    const account = await stripe.get("/v1/account").catch(error => { if (error instanceof StripeError && [403, 404].includes(error.status)) return undefined; throw error; });
    const name = account?.settings?.dashboard?.display_name || account?.business_profile?.name || account?.id;
    text.push(name ? `The key belongs to the account "${quoted(name, 80)}" and may do everything it has to.` : "The key may do everything it has to. Whose account it is, Stripe does not tell this key.");
    if (!test && account?.charges_enabled === false) return no(...text, "But Stripe takes no payments for this account yet. Its Dashboard says what is still missing.");
  } catch (error) {
    if (error instanceof StripeError && !error.status) return no(`Stripe does not answer. Does this server reach the internet? (${quoted(error.message)})`);
    return no(quoted(error instanceof Error ? error.message : String(error), 600));
  }
  text.push(test ? "It is a key for tests, so nobody pays with real money." : "It is a live key, so people pay with real money.");
  return { fine: true, text, test };
}
