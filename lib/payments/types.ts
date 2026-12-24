/**
 * What every company that takes payments tells us, in one form, and what each of them has to be able to do here. Stripe has
 * its own folder and its own tables. The others all end up in `keep.ts`, which writes them down the way payments of Stripe
 * are written down.
 *
 * Nothing in here has room for a name, an address, a card, a tax number or a text that a buyer typed. A provider sends all of
 * that along, and what is not in these forms is never looked at.
 */
import type { Status } from "../ingest/subscriptions.ts";
import type { Provider } from "./names.ts";

export type Other = Exclude<Provider, "stripe">;

/** Why money came in: the first of a customer or a subscription, the same again, a change of plan, or a bill written by hand. */
export type Reason = "new" | "renewal" | "change" | "manual";

/** Whose it is, as far as the provider can say. All of these are ids, and none of them is a mail address or a phone number. */
export interface Whose {
  /** The provider's own number of the customer. With `customerOf` it stands for them until an account is known. */
  customer: string | null;
  /** The account that the shop named at the checkout. `vague` when that is the reference of a checkout, which has no name: it can be the id of the user as well. */
  account: string | null; vague?: boolean;
  /** The signed in person that the shop named at the checkout. */
  user: string | null;
  /** The shop's own id of the customer, kept beside the customer over there. Nobody says whether it is an account or a user. */
  external: string | null;
  /** Other ids that the shop left there without saying of what. One counts when it is known here as an account or a user. */
  hints: string[];
  /** The visit that led to it, without "fs_visit_" before it. A renewal repeats the one of the first payment. */
  visit: string | null;
  /** The visitor of DataFast, where a site moves from there to here. An import compares it. It is never stored. */
  datafast: string | null;
}

/** What was sold, with the name that the shop gave it. Without an id where the provider names it by its name alone. */
export interface Product { id: string | null; name: string | null }
/** One to choose, of the things that an account holds. */
export interface Brand { id: string; name: string | null }

export interface Payment extends Whose {
  /** The provider's id of the payment, the order or the transaction: the same in a message and in a list. */
  id: string;
  at: Date;
  /** What the buyer paid, with tax, in whole units such as 29.9. Always above 0. */
  amount: number;
  /** In capitals. */
  currency: string;
  /** In the provider's own words. Null when something was bought once. `keep` decides which one of a subscription is the first. */
  reason: Reason | null;
  /** The subscription has brought money before that is not in this list: at another provider, or with the order it began with. */
  goesOn?: boolean;
  subscription: string | null;
  /** The other subscriptions that were paid with it, when a cart held several. */
  others?: string[];
  /** The period that was paid for, for a provider that never says whether a payment is a renewal. */
  period?: { from: Date; to: Date };
  /** The first is the one it is called by. */
  products: Product[];
  /** The id of the checkout, for a thank-you page that has it in its address. */
  checkout: string | null;
  /** All refunds of this payment that there are now, for a provider that tells them together with the payment. */
  back?: string[];
  /** The shop's own account at another company took the money, such as "stripe". Whoever is connected there as well has the same payment twice. */
  through?: string;
  /** The same for a shop, which knows more about an order than Stripe does. So the order counts, and what Stripe tells of it makes way. `ids` are its numbers over there, as far as the shop knows them, and `held` is when the card was checked, where the money was taken later. */
  stripe?: { ids: string[]; held?: Date };
  test: boolean;
}

export interface Refund {
  id: string;
  at: Date;
  /** The provider does not say when. `at` is near it, and makes way for a better one. */
  rough?: boolean;
  /** What went back to the buyer, with tax, in whole units. */
  amount: number;
  /** Null when it is the one of the payment. */
  currency: string | null;
  /** The id of the payment that it went back from. */
  payment: string;
  customer: string | null;
  /** `amount` is what all refunds of the payment come to by now, and not this one alone. */
  sum?: boolean;
  /** `open` is not decided yet and changes nothing. `off` was called back or failed, and goes when it is there. */
  state: "done" | "open" | "off";
  test: boolean;
}

/** A buyer who asked the bank for the money back. */
export interface Dispute {
  id: string;
  /** When it was opened. */
  at: Date;
  rough?: boolean;
  amount: number;
  currency: string | null;
  payment: string;
  customer: string | null;
  /** Only a lost one takes money away. A won one gives back what one of this payment took before, whichever id that had. */
  state: "open" | "lost" | "won";
  test: boolean;
}

/** Why somebody left, for the providers that ask. Only words from a list, never the comment that stands beside it. */
export type Why = "customer_service" | "low_quality" | "missing_features" | "switched_service" | "too_complex" | "too_expensive" | "unused" | "other" | "dispute" | "payment_failed";

/** A subscription as it was at the moment `at`. */
export interface Subscribed extends Whose {
  id: string;
  /** When it became like this, as far as the provider says. Older news never replaces newer. */
  at: Date;
  status: Status;
  products: Product[];
  currency: string;
  /** What it brings a month while it runs: without tax, and without discounts that end. */
  monthly: number;
  /** `monthly` was worked out from the price alone. What is stored stays, unless the product or the currency is another one. */
  rough?: boolean;
  /** Such as "month" or "3 months". */
  interval: string | null;
  quantity: number | null;
  startedAt: Date;
  trialEndsAt: Date | null;
  /** When the customer said no. */
  canceledAt: Date | null;
  /** Until when it runs after that. */
  endsAt: Date | null;
  endedAt: Date | null;
  pausedAt: Date | null;
  why: Why | null;
  /** The ids of the discounts that never end. A bill tells what it was worth only with these taken off. */
  lasting: string[];
  /** It moved here from another provider: its id over there, when that is known, and the day on which it came. What it brought before that stands at the other one. */
  before: { id: string | null; at: Date } | null;
  /** The payment that it began with, for a provider that does not write the subscription on that one. */
  began?: string | null;
  /** The number of the checkout that it began with, as `Payment` has it. */
  checkout?: string | null;
  /** Nobody will say that the trial is over, so its end has to be believed. */
  byDates?: boolean;
  test: boolean;
}

/** What a bill tells about the past: from `at` on a subscription was worth this much a month. Without an amount, it changed then. */
export interface Bill {
  subscription: string; at: Date; monthly: number | null; plan: string | null; currency: string;
  /** What a discount took off that month. It counts only when it is one of the `lasting` ones of the subscription, and the bill cannot tell. */
  cut?: { discount: string; monthly: number };
  /** The payment and how many months it was for, where the provider does not say whether that was a whole period. `monthly` is believed when it was. */
  of?: { payment: string; months: number };
}

/** Somebody who bought something for nothing, such as a trial. It is no payment, but it says which visit won this customer. */
export interface Person extends Whose { at: Date; /** As `Payment` has it. */ checkout?: string | null }

/** What was sent and could not be understood. `why` is always one of our own sentences. */
export interface Unread { what: "payment" | "refund" | "dispute" | "subscription" | "message"; id: string | null; why: string }

export interface Told { payments: Payment[]; refunds: Refund[]; disputes: Dispute[]; subscriptions: Subscribed[]; bills: Bill[]; people: Person[]; unread: Unread[] }

/** A connection as it is needed for asking. The keys are open in here, so it stays in memory. */
export interface Link {
  key: string;
  /** What the messages are signed with, once there are some. */
  secret: string | null;
  /** What else the provider needs, such as the address of the shop. No secret stands in here. */
  settings: Readonly<Record<string, string>>;
  test: boolean;
}

/** What a key turned out to be. */
export interface Checked {
  link: Link;
  /** The shop it belongs to, in the provider's words, so that a person can see that it is the right one. */
  name: string | null;
  /** The id of the shop at the provider. The same one at another site means that both read the same payments. */
  shop: string | null;
  /** When the key stops working. Null when it never does, or when nobody says. */
  until: Date | null;
  /** Whether it can do more than read. Null when the provider does not say. */
  writes: boolean | null;
  /** What it may not read and what is missing here because of that, in whole sentences. It works without. */
  without: string[];
  /** The shops, brands or products inside of this account to choose from, where one account serves several sites. */
  brands: Brand[];
}

/** What came in at our address. `body` is what arrived, before anybody read it: a signature is over the bytes. */
export interface Message { headers: Headers; body: string }

/** One page of what there is to read. */
export interface Page {
  told: Told;
  /** Where the next question goes on. Store it together with `told`: then a reading that breaks off loses and repeats nothing. */
  place: string;
  /** There is nothing more for now. Asked again later with the same place, it looks for what is new. */
  done: boolean;
  /** It belongs to the first round, which goes through everything there is. */
  past: boolean;
  /** The time that it has come to, for a page that says how far it is. */
  at: Date | null;
  /** What did not work any more this time while the rest went on, in whole sentences for the page of the connection. */
  without?: string[];
  /** To be called once `told` is stored. The provider can forget it then. */
  stored?(): Promise<void>;
}

export interface Asking {
  /** The first moment that counts. Null for all there is. */
  since?: Date | null;
  now?: Date;
  /** Ends the asking. What it was ended with comes out. */
  signal?: AbortSignal;
}

/** A line of the form where the key is pasted. */
export interface Field { name: string; label: string; example: string; /** It is stored encrypted and never shown again. */ secret: boolean }

/** A web address of ours over there. `id` is what the provider calls it, and `secret` what its messages are signed with. */
export interface Made { id: string; secret: string; /** To be kept with the settings of the connection. */ settings?: Record<string, string>; /** The id of the shop, for a provider that names it nowhere else. */ shop?: string }

export interface PaymentProvider {
  id: Other;
  name: string;
  /** What a person fills in. */
  fields: readonly Field[];
  /** Where the key is made, step by step, in the words of the pages over there. */
  steps(test?: boolean): string[];
  /** The fewer steps that are left when `keyPage` opens with everything filled in. */
  quick?: readonly string[];
  /** Somebody has read a real account with it, and the totals were right. Until then the settings call it a test version. */
  tried?: true;
  /** The page over there on which the key is made. Null when it depends on the shop. */
  keyPage(test?: boolean): string | null;
  /** What the key has to be allowed, in the provider's words. */
  rights: readonly string[];
  /** Whether this can be a key at all, before anybody is asked. What is wrong with it, or null. */
  wrong(given: Readonly<Record<string, string>>): string | null;
  /** Asks the provider about a key. Throws a `PaymentProblem` when it cannot be used, with what to do about it. */
  check(given: Readonly<Record<string, string>>, options?: { signal?: AbortSignal }): Promise<Checked>;
  /** Whether a message is theirs and fresh. Null when it is not. `id` tells the same one apart when it comes again. */
  verify(message: Message, link: Link, now?: number): Verified | null;
  /** What a message says, after `verify`. Never throws: what makes no sense is in `unread`. */
  read(message: Message, link: Link): Told;
  /** Everything since a moment, page by page. `place` is what the last page gave, or null at the beginning. */
  list(link: Link, place: string | null, options?: Asking): Promise<Page>;
  /** The newest payments, with one question, for somebody who is looking right now. The next round reads them once more with all that belongs to them, so this moves no place. Where it is missing, a whole round takes no more than that. */
  newest?(link: Link, place: string | null, options: { since: Date; signal?: AbortSignal }): Promise<Pick<Page, "told" | "stored">>;
  /** False where nobody tells of subscriptions, so that no zero is said about them. */
  subscriptions?: false;
  /** Every payment and every subscription says which product it was for, in lists and in messages alike. So a person can choose which of them count at a site. */
  names?: true;
  /** Whether this account has a payment that is here already, by its number over there and the time at which it was paid. For a new key, because no provider says whose it is in the same words every time. */
  knows(link: Link, payment: { id: string; at: Date }, options?: { signal?: AbortSignal }): Promise<boolean>;
  /** Every shop counts its orders from one, so the payments of two shops cannot stand side by side in one site. */
  mixes?: boolean;
  hook: {
    /** What has to be ticked over there. */
    events: readonly string[];
    /** How a person makes the web address over there. */
    words(address: string, test?: boolean): string[];
    /** Whether the secret is made here and typed in over there, and not the other way round. */
    ours?: boolean;
    /** Whether this is only how the other side tries out a new address, without a signature: answer 200 and do nothing. */
    greets?(message: Message): boolean;
    /** Whether a message only says that something happened, and not what: read the list at once then. */
    wakes?(message: Message): boolean;
    /** Where the key may do it, we do. Without an address, because this install cannot be reached from outside: `queue` says that messages wait over there then, until `list` fetches them. */
    make?(link: Link, address: string | null): Promise<Made>;
    queue?: boolean;
    drop?(link: Link, id: string): Promise<void>;
  };
  /** Our key of the visit, and the visitor of DataFast, out of what a checkout, an order or a message holds. */
  visitIn(object: unknown): { visit: string | null; datafast: string | null };
}

/** `timed` says that the signature holds the time. Where it does not, an old message can be sent again, so its id counts once. */
export interface Verified { id: string | null; timed: boolean }

export const nothing = (): Told => ({ payments: [], refunds: [], disputes: [], subscriptions: [], bills: [], people: [], unread: [] });
