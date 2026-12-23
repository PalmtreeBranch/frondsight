import { Section } from "@/components/app/ui";
import { isPublic } from "@/lib/checks.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, count } from "@/lib/format.ts";
import { PAYMENT_PROVIDERS, providerBy } from "@/lib/payments/all.ts";
import { hookAddress, providerStates, type ProviderState } from "@/lib/payments/connect.ts";
import { SELDOM } from "@/lib/payments/names.ts";
import type { Other, PaymentProvider } from "@/lib/payments/types.ts";
import { chargedWords, endWords, oftenWords } from "@/lib/payments/words.ts";
import { stripeMinutes } from "@/lib/stripe/run.ts";
import { standing } from "@/lib/workspace/standing.ts";
import { AddProvider, ProviderCard, type Guide, type ProviderRow } from "./payment-card";

const guideOf = (provider: PaymentProvider): Guide => ({ id: provider.id, name: provider.name, fields: [...provider.fields], steps: provider.steps(), page: provider.keyPage() });

const own = (where: string) => `Write your own id of the customer into ${where} as account_id, or the visit as frondsight_visit.`;
const PLACE: Record<Other, string> = {
  polar: own("the metadata of the checkout"), paddle: own("customData of the checkout"), dodo: own("the metadata of the payment"), creem: own("the metadata of the checkout"),
  woocommerce: "Write the visit into a field of the order called _frondsight_visit.", shopify: "Write the visit into an attribute of the cart called frondsight_visit.",
};

/** Everybody who takes payments beside Stripe. Several can be connected at the same time. */
export async function OtherPayments({ site, origin }: { site: Site; origin: string }) {
  const [states, place] = await Promise.all([providerStates(site), standing(site.workspace_id)]), locked = !place.reports, now = Date.now(), minutes = stripeMinutes(), free = PAYMENT_PROVIDERS.filter(({ id }) => !states.some(state => state.provider === id));
  if (locked && !states.length) return null;
  const said = (state: ProviderState) => {
    const had = `${count(state.payments)} ${state.payments === 1 ? "payment" : "payments"}`;
    if (state.stopped) return "Waits until this workspace has room again";
    if (state.reading) return `Reading everything since your first day. ${had} so far`;
    return `${had}${state.subscriptions || state.ended ? `, ${count(state.subscriptions)} running and ${count(state.ended)} ended subscriptions` : ""}. ${state.again ? "Everything is being read once more" : state.waiting ? "Asked in a moment" : `Asked ${ago(state.asked, now).toLowerCase()}`}, with the key that ends in ${state.key}`;
  };
  const row = (state: ProviderState): ProviderRow => {
    const provider = providerBy(state.provider)!, { hook } = provider, heard = state.messages ? `It works. The last message came ${ago(state.heard, now).toLowerCase()}.` : "Nothing has come yet. It speaks up with the next payment.";
    return {
      ...guideOf(provider), steps: provider.steps(state.test), page: provider.keyPage(state.test), test: state.test, shop: state.name, said: said(state), reading: state.reading || state.again || state.waiting, stopped: state.stopped, error: state.error, without: state.without,
      until: state.until && state.until.getTime() - now < 14 * 86_400_000 ? endWords(state.until, site.timezone, new Date(now)) : null,
      alone: state.payments > 0 && !state.reading && state.alone > 0 ? (state.alone === state.payments ? "No payment has a known visit yet" : `${count(state.alone)} of ${count(state.payments)} payments have no known visit`) : null, place: PLACE[provider.id], once: state.charged ? chargedWords(state.charged, state.payments) : null,
      slow: hosted() && SELDOM.includes(state.provider) && ["none", "broken"].includes(state.hook) ? `${provider.name} counts the questions of all our customers together, so it is asked every ${minutes} minutes only. With its webhook a payment is here at once.` : null,
      hook: { state: state.hook, said: heard, steps: hook.words(hookAddress(origin, site.id, provider.id), state.test), events: [...hook.events], secret: state.secret, ours: !!hook.ours, reachable: isPublic(origin) },
    };
  };
  return <Section id="providers" title="Other payment providers" hint={`Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify. Everything since your first day. ${oftenWords(minutes)} Names, emails and cards are never stored.`}>
    {states.map(state => <ProviderCard key={state.provider} siteId={site.id} row={row(state)} locked={locked} />)}
    {!locked && free.length > 0 && <AddProvider key={free.length} siteId={site.id} guides={free.map(guideOf)} />}
  </Section>;
}
