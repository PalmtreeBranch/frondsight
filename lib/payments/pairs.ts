/**
 * Which payments that a shop tells of itself, from its own server or database, are payments that a provider tells of as well. Two
 * are the same by the first of these that fits:
 *
 *   1. the number that it has at the provider stands in the id or in a property of what the shop sent
 *   2. the same amount and currency for the same account, within a day
 *   3. the same amount and currency within two minutes, unless both sides name an account and mean different ones, when that
 *      happens far more often than it would by chance. Many shops never tell their provider who is paying, so there is
 *      nothing else to go by
 *
 * Each payment is one half of one pair at most. Only a number leaves no doubt what it is about, so what the shop tells under
 * the same one again is that payment too. Nothing here asks the database.
 */
import { PROVIDERS, type Provider } from "./names.ts";

export const MINUTE = 60_000, DAY = 86_400_000;
/** What both halves of a pair have. An amount is what it was before anything was converted, and below zero for a refund. */
export interface Half { id: string; at: number; amount: number; currency: string; /** Whose it is, as far as that is known: the account, and nothing that only stands in for one. */ account: string | null; /** The account or else the user, which is an account where nobody tells of companies. */ who: string | null; words: string[] }
export interface Pair<A extends Half = Half, B extends Half = Half> { own: A; theirs: B; /** Nothing else fits as well, so whoever the one belongs to is who paid the other. */ sure: boolean }

/** How the numbers of payments look at each provider. */
export const LOOKS: Record<Provider, RegExp> = {
  stripe: /^(in|pi|py|ch|cs|re|pyr)_[A-Za-z0-9_]{8,}$/, polar: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, paddle: /^(txn|adj)_[a-z0-9]{10,}$/, dodo: /^(pay|ref|dp)_[A-Za-z0-9]{6,}$/,
  creem: /^(tran|ord)_[A-Za-z0-9]{6,}$/, woocommerce: /^\d{2,12}$/, shopify: /^\d{8,20}$/,
};
/** What stands before them where they are stored, as `keyOf` in common.ts and lib/stripe/record.ts write it. */
export const MARKS: Record<Provider, string> = { stripe: "st:", polar: "po:", paddle: "pa:", dodo: "dodo:", creem: "creem:", woocommerce: "s:wc:", shopify: "sh:" };
export const LOOKING = Object.keys(PROVIDERS) as Provider[];
const looks = Object.values(LOOKS);

/** The numbers of payments that stand in what the shop sent: in the id that it gave the event, and in its properties. `key` is that id as it is stored. */
export function wordsOf(key: string | null, props: Record<string, unknown>): string[] {
  const id = key?.startsWith("s:") ? key.slice(2) : key?.split(":").slice(2).join(":") ?? "", texts = [id, ...Object.values(props).map(value => (typeof value === "string" || typeof value === "number" ? String(value) : ""))];
  const parts = texts.filter(text => text && text.length <= 300).flatMap(text => [text, ...text.split(/[^A-Za-z0-9_-]+/)]);
  return [...new Set(parts.filter(part => looks.some(look => look.test(part))))].slice(0, 20);
}
/** The number that stands in a key of theirs. A part of an invoice and a refund of an order come after it. */
export function numberIn(source: string, key: string | null): string | null {
  const mark = MARKS[source as Provider];
  return key && mark && key.startsWith(mark) ? key.slice(mark.length).split(/[/:]/)[0] || null : null;
}

type Couple<A, B> = [own: A, theirs: B, word?: string];
const same = (a: Half, b: Half) => a.amount === b.amount && a.currency === b.currency;
/** Where the first one stands that is not before this moment, in a list that is sorted by time. */
function placeOf(list: readonly Half[], at: number): number {
  let low = 0, high = list.length;
  while (low < high) { const middle = (low + high) >> 1; if (list[middle].at < at) low = middle + 1; else high = middle; }
  return low;
}
/** The ones within so long of a moment, on both sides of it. */
const around = <T extends Half>(list: readonly T[] = [], at: number, within: number): T[] => list.slice(placeOf(list, at - within), placeOf(list, at + within + 1));
/** Each of them once, and the closest first. Without `once` one of theirs can be the other half of several. */
function closest<A extends Half, B extends Half>(couples: Couple<A, B>[], once = true): Couple<A, B>[] {
  const own = new Set<A>(), theirs = new Set<B>(), gap = ([a, b]: Couple<A, B>) => Math.abs(a.at - b.at);
  return couples.toSorted((x, y) => gap(x) - gap(y)).filter(([a, b]) => !own.has(a) && !(once && theirs.has(b)) && own.add(a) && theirs.add(b));
}
const timesOf = <T>(list: T[]) => { const times = new Map<T, number>(); for (const item of list) times.set(item, (times.get(item) ?? 0) + 1); return times; };
const mean = (list: number[]) => list.reduce((sum, value) => sum + value, 0) / list.length;

const CLOSE = 2 * MINUTE;
/** What is close by accident is just as close when all of it is moved by whole days. So `theirs` has to reach that far on both sides. */
const MOVED = [DAY, -DAY, 2 * DAY, -2 * DAY];
export const REACH = 2 * DAY + CLOSE;

/** `used` are the ids of those of theirs that have found their other half on an earlier page. */
export function pairsOf<A extends Half, B extends Half>(own: readonly A[], theirs: readonly B[], used: ReadonlySet<string> = new Set()): Pair<A, B>[] {
  const left = new Set(own.filter(item => item.amount)), free = new Set(theirs.filter(item => item.amount && !used.has(item.id))), pairs: Pair<A, B>[] = [];
  const keep = (couples: Couple<A, B>[], sure: (a: A, b: B) => boolean) => { for (const [a, b] of couples) { left.delete(a); free.delete(b); pairs.push({ own: a, theirs: b, sure: sure(a, b) }); } };
  const groups = (name: (item: Half) => string, which: (item: B) => boolean = () => true) => { const all = Map.groupBy([...free].filter(which), name); for (const list of all.values()) list.sort((a, b) => a.at - b.at); return all; };

  const words = new Map<string, B[]>();
  for (const item of theirs) if (item.amount) for (const word of item.words) { const list = words.get(word); if (list) list.push(item); else words.set(word, [item]); }
  // Nothing but digits can be the number of anything, so then the amount has to be the same too.
  const fits = (a: A, b: B, word: string) => Math.sign(a.amount) === Math.sign(b.amount) && (/\D/.test(word) || same(a, b));
  const named = [...left].flatMap(a => a.words.flatMap(word => (words.get(word) ?? []).filter(b => fits(a, b, word)).map((b): Couple<A, B> => [a, b, word])));
  keep(closest(named.filter(([, b]) => free.has(b))), () => true);
  keep(closest(named.filter(([a, b, word]) => left.has(a) && /\D/.test(word!) && (a.amount > 0 || same(a, b))), false), () => true);

  const whose = groups(item => `${item.amount} ${item.currency} ${item.who ?? ""}`);
  keep(closest([...left].flatMap(a => (a.who === null ? [] : around(whose.get(`${a.amount} ${a.currency} ${a.who}`), a.at, DAY).map((b): Couple<A, B> => [a, b])))), () => true);

  // Where both sides know the account it was the same one, or it is another payment.
  const worth = (item: Half) => `${item.amount} ${item.currency}`, all = groups(worth), nobodys = groups(worth, item => item.account === null), rest = [...left], alike = (a: A) => (a.account === null ? all : nobodys).get(worth(a));
  const close = (moved = 0) => rest.flatMap(a => around(alike(a), a.at + moved, CLOSE).map((b): Couple<A, B> => [a, b])), couples = close(), found = closest(couples);
  if (!found.length) return pairs;
  // How likely one of them is close by accident: by how many there are in these days, and by how it is at the same hour of other days.
  const often = mean(rest.map(a => { const list = alike(a) ?? []; return Math.min(1, ((placeOf(list, a.at + REACH) - placeOf(list, a.at - REACH)) * CLOSE) / REACH); })), chance = Math.max(often, mean(MOVED.map(moved => new Set(close(moved).map(([a]) => a)).size / rest.length)));
  // At least nine of ten that were found are no accident, and all of them together are none either.
  const share = found.length / rest.length, real = (share - chance) / (1 - chance);
  if (chance < 1 && real >= .9 * share && chance ** found.length < .01) { const mine = timesOf(couples.map(([a]) => a)), others = timesOf(couples.map(([, b]) => b)); keep(found, (a, b) => mine.get(a) === 1 && others.get(b) === 1); }
  return pairs;
}
