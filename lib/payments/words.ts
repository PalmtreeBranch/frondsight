/** What is said about payments in more than one place: in the settings, on the page about revenue, and to an assistant. */
import { clock, count, date, money, several } from "../format.ts";
import type { Others } from "./held.ts";
import { PROVIDERS, type Provider } from "./names.ts";
import type { Choice } from "./sold.ts";
import type { Found, Sums } from "./twice.ts";
import type { Part, Without } from "./without.ts";

const and = new Intl.ListFormat("en-GB");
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
  return total ? `${total === 1 ? "One order" : `${count(total)} orders`} of ${named(all.map(([provider]) => provider))} went through Stripe. ${total === 1 ? "It counts" : "They count"} at the shop, and not a second time here.` : null;
}

/** Which part of an account counts here. Nothing where all of it does. */
export function choiceWords({ products, nameless, all, crowded }: Choice): string | null {
  const counted = products.filter(({ counts }) => counts).length, one = products.length === 1;
  if (all) return null;
  if (!counted) return "Counts only payments that name no product.";
  if (counted === products.length) return `Counts ${one ? "its one product" : `all ${count(products.length)} products`}, and no payment that names none.`;
  return `Counts ${crowded ? several(counted, "product") : `${count(counted)} of ${several(products.length, "product")}`}${nameless ? ", and payments that name none" : ""}.`;
}
/** Somebody has chosen anew, and what is here from before still goes by the choice before. */
export const dueWords = (due: Date, timezone: string, now: number): string => `The new choice counts from now on. What was here before is put right ${due.getTime() > now ? `after ${clock(due, timezone)}, because everything is read again once an hour at most` : "in a moment"}.`;
const short = (name: string) => ([...name].length > 60 ? `${[...name].slice(0, 59).join("").trimEnd()}…` : name);
/** What came to an account since somebody chose. Three are named, and the list has their whole names. */
export const freshWords = (name: string, fresh: readonly string[]): { title: string; text: string } => ({
  title: `New at ${name}: ${and.format((fresh.length > 4 ? [...fresh.slice(0, 3), `${count(fresh.length - 3)} more`] : fresh).map(short))}`,
  text: fresh.length === 1 ? "It does not count here yet. Tick it, or save the list without it." : "They do not count here yet. Tick them, or save the list without them.",
});
/** What stands for payments that name no product, for whoever has to decide about them. */
export const NAMELESS: Partial<Record<Provider, string>> = { stripe: "Taken by a form of your own, without an invoice and without the checkout page of Stripe, or made up for a single sale." };

/** Where the visit has to stand, so that a purchase finds it. */
const PLACE: Record<Provider, (noun: string) => string> = {
  stripe: noun => `Write the visit into the metadata of the checkout as \`frondsight_visit\`, or your own ${noun} id as \`account_id\`.`,
  polar: () => "Add `data-payments` to the tag for links and buttons. A checkout that your server makes takes the visit in its metadata, as `frondsight_visit`.",
  paddle: () => "Add `data-payments` to the tag for buttons. A checkout that you open by code takes the visit in `customData`, as `frondsight_visit`.",
  dodo: noun => `Write the visit into the metadata of the payment as \`frondsight_visit\`, or your own ${noun} id as \`account_id\`.`,
  creem: noun => `Write the visit into the metadata of the checkout as \`frondsight_visit\`, or your own ${noun} id as \`account_id\`.`,
  woocommerce: () => "Write the visit into a field of the order called `_frondsight_visit`.",
  shopify: () => "Write the visit into an attribute of the cart called `frondsight_visit`.",
};
/** The end of the address of a page after paying, where the provider writes the number of the checkout into it. */
const BACK: Partial<Record<Provider, string>> = { stripe: "`?session_id={CHECKOUT_SESSION_ID}`", polar: "`?checkout_id={CHECKOUT_ID}`" };
/** Why nobody knows what led to some purchases, and what to do about it. One entry for each reason, and `line` is there to be copied. Code stands between backticks. What cannot be known is not said as if it were. */
export function withoutWords(provider: Provider, { purchases, links, marks, rest, lost, since }: Without, noun: string, timezone: string): { text: string; line?: string }[] {
  const when = since ? `since the first visit on ${date(since, timezone)}` : "of the last 30 days", all: { text: string; line?: string }[] = [];
  // Of how many, and since when, is only said once.
  const some = (n: number) => (all.length ? `${count(n)} of the ${count(purchases)}` : `${n < purchases ? `${count(n)} of ${count(purchases)} purchases` : n === 1 ? "The one purchase" : `All ${count(n)} purchases`} ${when}`);
  // Somebody has put it right since then, and only what came later still asks for something.
  const old = [links, marks, rest].reduce((sum, part) => sum + (part.before ?? 0), 0), late = (part: Part) => part.count - (part.before ?? 0), [linked, marked, others] = [late(links), late(marks), late(rest)];
  if (linked) all.push({ text: `${some(linked)} came through ${linked === 1 ? "a payment link and carries" : "payment links and carry"} no visit. ${links.before === null ? "Add `data-payments` to the tag, so that clicks on your site carry it."
    : `Clicks on your site do carry it, so ${linked === 1 ? "this one was" : "these were"} opened somewhere else, such as in a mail, or in a browser that blocks the script. Let every payment link send buyers back to your site after paying, with ${BACK.stripe} at the end of the address.`}` });
  if (marked) all.push({ text: `${some(marked)} ${marked === 1 ? "carries" : "carry"} DataFast's mark and not ours. Add this line beside it. The visit is what \`frondsight.visit\` says on your page.`, line: provider === "woocommerce" ? "_frondsight_visit: visit," : "frondsight_visit: visit," });
  if (others) all.push({ text: rest.before !== null ? `${some(others)} ${others === 1 ? "carries" : "carry"} no visit, and others do. ${others === 1 ? "It" : "They"} can come from another checkout of yours, ${provider === "polar" ? "from a link in a mail, " : ""}or from a browser that blocks the script.${provider === "polar" ? ` Let Polar send buyers back to your site after paying, with ${BACK.polar} at the end of the address.` : ""}`
    : `${others === purchases && others > 1 ? `None of the ${count(others)} purchases ${when} carries a visit.` : `${some(others)} ${others === 1 ? "carries" : "carry"} no visit${linked ? " either" : ""}.`} ${PLACE[provider](noun)}` });
  if (lost) all.push({ text: `${some(lost)} ${lost === 1 ? "names a visit that is not here. It belongs to another site, is left out on this one, or was" : "name visits that are not here. They belong to another site, are left out on this one, or were"} stopped by a blocker.` });
  if (old) all.push({ text: all.length ? `Another ${old === 1 ? "one" : count(old)} came before the first purchases that carry a visit.` : `${some(old)} ${old === 1 ? "carries no visit. It" : "carry no visit. They"} came before the first purchases that do.` });
  return all;
}

/** Payments that count twice, in two sentences. */
export function twiceWords({ payments, own, providers, amounts }: Pick<Found, "payments" | "own" | "providers" | "amounts">): { title: string; text: string } {
  const sum = sums(amounts);
  return { title: `${payments === 1 ? "One payment" : `${count(payments)} payments`} came from ${ownPlaces(own, true)} and from ${named(providers)}`, text: sum ? `Both are counted, so revenue is ${sum} too high.` : "Both are counted." };
}
/** Payments that only the shop itself tells of, and what becomes of them: before somebody says that only the provider's count, and once somebody has. */
export function aloneWords({ alone, aloneAmounts, own, days }: Pick<Found, "alone" | "aloneAmounts" | "own" | "days">, providers: readonly string[], once: boolean): { title: string; text: string } {
  const one = alone === 1, [they, them] = one ? ["It", "it"] : ["They", "them"], sum = sums(aloneAmounts), title = `${one ? "One payment" : `${count(alone)} payments`} came only from ${ownPlaces(own.length ? own : ["server", "sync"], true)}`;
  if (once) return { title: `${title}, so nobody counts ${them}`, text: `${sum ? `${they} came to ${sum} in the last ${days} days. ` : ""}To have such payments counted, count both again, and leave the amount out on your side for what is paid through ${named(providers)}.` };
  return { title, text: `${sum ? `${they} came to ${sum}, and ` : ""}${named(providers)} ${providers.length > 1 ? "do" : "does"} not know ${them}. ${one ? "It stays as it is" : "Those that are here stay as they are"}. Later ones like ${them}, such as bank transfers, would not be counted any more.` };
}
