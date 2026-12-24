/** What is said about payments in more than one place: in the settings, on the page about revenue, and to an assistant. */
import { count, date, money } from "../format.ts";
import type { Others } from "./held.ts";
import { PROVIDERS, type Provider } from "./names.ts";
import type { Found, Sums } from "./twice.ts";

const and = new Intl.ListFormat("en");
/** "Stripe and Polar" */
export const named = (providers: readonly string[]): string => and.format(providers.map(name => PROVIDERS[name as Provider] ?? name));
/** "Stripe's", and "Dodo Payments'" */
export const whose = (provider: Provider): string => { const name = PROVIDERS[provider]; return `${name}${name.endsWith("s") ? "'" : "'s"}`; };
/** "EUR 686 and USD 40". What comes to nothing, or to less, is left out. */
export const sums = (amounts: Sums): string => and.format(Object.entries(amounts).filter(([, amount]) => amount >= .005).map(([currency, amount]) => money(amount, currency)));
/** Where the shop tells of its own payments. With `or` for payments that each came from one of the two. */
export const ownPlaces = (own: readonly string[], or = false): string => (own.length === 1 ? (own[0] === "sync" ? "your database" : "your server") : `your server ${or ? "or" : "and"} your database`);

/** On top of the settings for payments: what comes, how often, and what stays over there. */
export const tabWords = (minutes: number): string => `Payments, refunds and subscriptions since your first day, and every ${minutes === 1 ? "minute" : `${minutes} minutes`} what is new.${minutes === 1 ? "" : " While somebody looks at Live, every minute."} Names, addresses and cards are not stored.`;
/** Beside every provider whose totals nobody has compared with a real account yet. */
export const TEST_VERSION = "Test version. We have not tried this with a real account yet. Compare the totals, and write to us if they differ.";

/** A key is for another account than the payments that are here. In the end stands what becomes of the subscriptions, whatever somebody answers. */
export function otherWords(name: string, { others, mixes, keeps }: Others): { title: string; text: string } {
  const one = others === 1, many = one ? "One payment" : `${count(others)} payments`, it = one ? "it" : "them", admin = `Only an admin can take ${it} out.`;
  if (mixes) return { title: "This key belongs to another shop", text: `${many} came from the former shop. Every shop counts its orders from one, so the payments of two shops cannot stand side by side here. ${keeps ? `Add another site for this shop, or ask an admin to connect it here. ${admin}` : `Take the old ${one ? "one" : "ones"} out, or add another site for this shop.`}` };
  return { title: "This key belongs to another account", text: `${many} came from the former ${name} account. Keep ${it} if you have moved, so that revenue goes back to before the move. ${keeps ? `If ${one ? "it does" : "they do"} not belong here, ask an admin to connect this account. ${admin}` : `Take ${one ? "it out if it does" : "them out if they do"} not belong here.`} Subscriptions of the former account leave either way, because nobody would say any more when one ends.` };
}
/** When a key that works for a while only stops doing so. */
export const endWords = (until: Date, timezone: string, now: Date): string => `The key ${until < now ? "ended" : "ends"} on ${date(until, timezone)}`;

/** On the card of a shop that takes cards through a Stripe account of its own: so many of its payments are told by Stripe as well. */
export function chargedWords(charged: number, payments: number): string {
  const one = charged === 1;
  return `${charged === payments ? (one ? "The payment" : "All payments") : `${one ? "One" : count(charged)} of these payments`} went through Stripe. ${one ? "It counts" : "They count"} here, and not a second time there.`;
}
/** The same on the card of Stripe, whose own sum over there is higher than what stands here. It says what the shop says, because the shop may use another account of Stripe than this one. */
export function ordersWords(orders: Partial<Record<Provider, number>>): string | null {
  const all = Object.entries(orders).filter(([, orders]) => orders).sort(([, a], [, b]) => b - a), total = all.reduce((sum, [, orders]) => sum + orders, 0);
  return total ? `${total === 1 ? "One order" : `${count(total)} orders`} of ${named(all.map(([provider]) => provider))} went through Stripe and ${total === 1 ? "counts" : "count"} there.` : null;
}

/** Payments that count twice, in two sentences. */
export function twiceWords({ payments, own, providers, amounts }: Pick<Found, "payments" | "own" | "providers" | "amounts">): { title: string; text: string } {
  const sum = sums(amounts);
  return { title: `${payments === 1 ? "One payment" : `${count(payments)} payments`} came from ${ownPlaces(own, true)} and from ${named(providers)}`, text: sum ? `Both are counted, so revenue is ${sum} too high.` : "Both are counted." };
}
