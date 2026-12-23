/**
 * Whose a payment is. It belongs to the first of these that is known:
 *
 *   1. the account that the shop named at the checkout, or one that an id of the shop is known here to stand for
 *   2. the account that this customer of the provider was tied to before
 *   3. the account of the visit that led to the checkout
 *   4. the shop's own id of the customer, kept beside the customer over there
 *   5. the number that the customer has at the provider: "cus_…" at Stripe, "polar:…", "paddle:ctm_…", "dodo:cus_…",
 *      "creem:cust_…", "wc_26", "shopify_7001", and "wc_order_727" for a guest of a shop, who is one order and not a person
 *   6. "buyer_" and the beginning of the visit, when there is nothing but a visit
 *
 * So whoever pays is a customer from the first read on. An account under 5 or 6 only stands in for the real one: it has no
 * date on which it was created, so nobody counts it as a signup, and everything goes over once somebody names the real one,
 * or once the buyer signs in, see `comeForward`. Which customer is which account stands in `stripe_customers`, for all
 * providers.
 */
import { sql, type Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { forget, goneAmong, type Gone } from "../ingest/erase.ts";
import { attributeAccounts, touchAccount } from "../ingest/identity.ts";
import { ORIGIN } from "../ingest/origin.ts";
import { claimVisits, type Visit } from "../ingest/visit.ts";
import { linkCustomer, moveAccount } from "../stripe/owner.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";
import { visitsWith } from "./checkouts.ts";
import { whoIs } from "./common.ts";
import type { Whose } from "./types.ts";

/** Somebody who paid, or whose something is. */
export interface Paid {
  who: Whose;
  /** Their number at the provider, in the form of `customerOf`. */
  customer: string | null;
  /** The number of the checkout, as `freshCheckout` gives it, for a visit that is only known by the page after paying. */
  checkout?: string | null;
  at: Date;
}
export interface Owner { account: string | null; user: string | null; visit: Visit | null; /** It says itself whose it is, by an id of the shop's own or by its visit. */ said: boolean }

/** The account of a guest, of whom nothing is known but the visit. Our script writes a visit in hexadecimal digits, and one that somebody else named gets the same form, because that is how such an account is recognised. */
const buyerOf = (visit: string) => { const start = visit.replace(/-/g, "").slice(0, 12); return `buyer_${/^[0-9a-f]{12}$/.test(start) ? start : sha256(visit).slice(0, 12)}`; };
/** An account that only stands in for the real one, as long as nobody knows that: the number of the customer at the provider, or the beginning of a visit. */
export const standsIn = (account: string | null, customer: string | null): boolean => account === null || account === customer || /^buyer_[0-9a-f]{12}$/.test(account);

/** SQL, for payments as `e` with their accounts as `a`: nobody knows what led to it. There is no account, or one that only stands in, and no visit is known of it. */
export const LONE = `(a.channel is null and (e.account_id is null or e.account_id = e.props ->> 'customer' or e.account_id ~ '^buyer_[0-9a-f]{12}$'))`;

/** Payments that never come back, under every key by which somebody can tell of them. Only a hash of each is kept. */
export const leaveOut = (db: Queryable, siteId: string, keys: string[]) => forget(db, siteId, "payment", keys);

/** The visits with these keys, as far as they are here. Somebody can be signing in in one of them just now, and either sees what the other has done. */
export async function visitsBy(db: Queryable, siteId: string, keys: string[]): Promise<Map<string, Visit>> {
  if (!keys.length) return new Map();
  const { rows } = await db.query(`select e.dedupe_key as key, s.id as "sessionId", s.visitor_id as "visitorId", s.account_id as "accountId", s.user_id as "userId", e.path
    from frondsight.events e join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id where e.site_id = $1 and e.dedupe_key = any($2) order by s.id for update of s`, [siteId, keys.map(key => `b:${key}`)]);
  return new Map(rows.map(({ key, ...visit }) => [key.slice(2), visit]));
}
/** Which of these visits are here at all. */
const visitsAmong = async (db: Queryable, siteId: string, keys: string[]) => new Set(keys.length ? (await db.query("select dedupe_key as key from frondsight.events where site_id = $1 and dedupe_key = any($2)", [siteId, keys.map(key => `b:${key}`)])).rows.map(row => row.key.slice(2) as string) : []);

/**
 * From here on, everything that this customer pays belongs to the account, and so does what came before anybody knew that.
 * `corrected` is for when the customer itself names another account than before: then what went to the former one goes along.
 */
export async function tieCustomer(db: Queryable, siteId: string, customer: string, account: string, corrected = false) {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], before = link?.account_id as string | undefined;
  corrected ||= link?.made_by === HEARSAY;
  if (before === account && !link.made_by) return;
  if (link) tallyRoom(db, (await db.query(`update frondsight.stripe_customers c set account_id = $3, made_by = null where c.site_id = $1 and c.customer_id = $2 returning ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`, [siteId, customer, account])).rows[0].grown);
  // Somebody else can have written the same customer down since then. Its room counts once, so it is looked at again.
  else if (!(await writeDown(db, siteId, [[customer, account]])).size) return tieCustomer(db, siteId, customer, account, corrected);
  await claimPayments(db, siteId, [[customer, account]], corrected && before && before !== account ? before : null);
  // Until now their own number stood in for the account, or the one that they have in a shop.
  if (before && (before === customer || (link.made_by === HEARSAY && before !== account && await onlyNumber(db, siteId, before)))) await moveAccount(db, siteId, before, account);
}
/** Whether an account is nothing but a visit, or the number of a customer somewhere: no date, no property, no user, and nobody has said whose it is. */
export const onlyNumber = async (db: Queryable, siteId: string, account: string): Promise<boolean> => !!(await db.query(`select 1 from frondsight.accounts a where a.site_id = $1 and a.id = $2 and a.created_at is null and a.props = '{}'
  and (a.id ~ '^buyer_[0-9a-f]{12}$' or exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.customer_id = a.id and c.account_id = a.id)) and not exists (select 1 from frondsight.users u where u.site_id = $1 and u.account_id = a.id)`, [siteId, account])).rowCount;

/**
 * An order of a shop and a payment at Stripe are the same money, so whoever paid has a number at both. The account that one of
 * them knows is that of the other too, and what only stood in for it goes along. Where both know one, nobody says which is
 * right, and both stay. Nor does the number of one guest become that of another: every order of a guest stands for itself.
 */
export async function oneBuyer(db: Queryable, siteId: string, shop: { customer: string | null; account: string | null }, stripe: { customer: string | null; account?: string | null }) {
  const { rows } = await db.query("select customer_id, account_id from frondsight.stripe_customers where site_id = $1 and customer_id = any($2) order by customer_id for update", [siteId, [shop.customer, stripe.customer].filter(Boolean)]);
  const tied = (customer: string | null) => rows.find(row => row.customer_id === customer)?.account_id as string | undefined, mine = tied(shop.customer) ?? shop.account, theirs = tied(stripe.customer) ?? stripe.account ?? null;
  if (!mine || !(stripe.customer || theirs)) return;
  if (theirs && theirs !== mine && !standsIn(theirs, stripe.customer)) {
    if (shop.customer && !whoIs(theirs) && standsIn(mine, shop.customer)) await tieCustomer(db, siteId, shop.customer, theirs);
    return;
  }
  if (theirs && theirs !== mine) await moveAccount(db, siteId, theirs, mine);
  // Nobody of the shop has said so. Whoever names an account for this customer of Stripe later on is believed.
  if (stripe.customer && !tied(stripe.customer)) await writeDown(db, siteId, [[stripe.customer, mine]]);
  if (stripe.customer && theirs !== mine) await db.query("update frondsight.stripe_customers set made_by = $4 where site_id = $1 and customer_id = $2 and account_id = $3 and made_by is null", [siteId, stripe.customer, mine, HEARSAY]);
}
/** Writes down customers that are new, and gives back those that were. */
async function writeDown(db: Queryable, siteId: string, ties: [customer: string, account: string][]): Promise<Set<string>> {
  const { rows } = await db.query(`insert into frondsight.stripe_customers as c (site_id, customer_id, account_id) select $1, t.customer, t.account from unnest($2::text[], $3::text[]) as t (customer, account)
    on conflict (site_id, customer_id) do nothing returning c.customer_id, ${sizeOf("stripe_customers", "c")} as bytes`, [siteId, ties.map(([customer]) => customer), ties.map(([, account]) => account)]);
  tallyRoom(db, rows.reduce((sum, row) => sum + row.bytes, 0));
  return new Set(rows.map(row => row.customer_id as string));
}

/** What these customers of one provider paid and subscribed to before anybody knew whose it was, or while it was taken for that of `former`. */
export async function claimPayments(db: Queryable, siteId: string, ties: [customer: string, account: string][], former: string | null = null) {
  const values = [siteId, ties.map(([customer]) => customer), ties.map(([, account]) => account), former];
  // One look for each customer, through the index for payments, which `offset 0` holds Postgres to. Otherwise it reads the whole table, and so it does unless the ids come as a list. The names of the providers stand in our code.
  await db.query(`update frondsight.events e set account_id = t.account from unnest($2::text[], $3::text[]) as t (customer, account) where e.site_id = $1 and t.customer = e.props ->> 'customer' and e.id = any(array(select x.id from unnest($2::text[]) as c (id) cross join lateral (
      select p.id from frondsight.events p where p.site_id = $1 and p.source = '${whoIs(ties[0][0])?.provider ?? "stripe"}' and p.props ->> 'customer' = c.id and (p.account_id is null or p.account_id = $4) offset 0) x))`, values);
  await db.query("update frondsight.subscriptions s set account_id = t.account from unnest($2::text[], $3::text[]) as t (customer, account) where s.site_id = $1 and s.customer_id = t.customer and (s.account_id is null or s.account_id = $4)", values);
}

/** Nobody knows when this account began, and it had paid for a day or longer when it came to the site for the first time that we know of. So no visit brought it. */
const PAID_BEFORE = `a.created_at is null and exists (select 1 from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.revenue > 0
  and e.ts < (select min(s.started_at) from frondsight.sessions s where s.site_id = a.site_id and s.account_id = a.id) - interval '1 day')`;

/** Gives a visit to the account it led to, unless it belongs to somebody else already. The payment names it, so it counts as well where nobody has said when the account began. */
async function give(db: Queryable, siteId: string, visit: Visit, account: string, user: string | null) {
  if (visit.accountId && visit.accountId !== account) return;
  if (!visit.accountId || (user && !visit.userId)) await claimVisits(db, siteId, visit, user, account);
  const { rowCount: before } = await db.query(`select 1 from frondsight.accounts a where a.site_id = $1 and a.id = $2 and ${PAID_BEFORE}`, [siteId, account]);
  await attributeAccounts(db, siteId, account, { named: !before });
  visit.accountId = account; visit.userId ??= user;
}

/**
 * The past is read from the newest to the oldest, so an account can have got its source from a visit before anybody knew that it
 * had paid long before that. Once all of it is here, such a source goes again.
 */
export async function settleSources(siteId: string): Promise<void> {
  await sql(`update frondsight.accounts a set ${ORIGIN.map(name => `${name} = null`).join(", ")}, attributed_by = null where a.site_id = $1 and a.channel is not null and a.attributed_by in ('visit', 'day') and ${PAID_BEFORE}`, [siteId]);
}

/** Whose a subscription is, as a table of the shop's own says it. */
export interface InTable { account: string | null; /** The connected database that the table is in. */ database: string | null }
/** SQL, for a subscription: the database whose table told of it. Such a line reads "y:<database>:<name>:", see `lineKey`. */
export const DATABASE = "split_part(line, ':', 2)";

/** What stands in `made_by` when only a page said whose a customer is: a database that does not exist. So whatever a provider, your server or a real database says later counts more, and takes back what went to the wrong account. */
export const HEARSAY = "00000000-0000-0000-0000-000000000000";
/** SQL: nobody of your own said whose this customer is. */
export const OURS = `(made_by is null or made_by = '${HEARSAY}')`;

/**
 * Many pay first and sign up after that, on the page that they come back to. Then a number stood in for their account, and from
 * here on everything belongs to the real one: the payment, the visit and what brought them. `visit` is the one that goes on
 * under the new name. For an id that the visitor agreed to keep, it is all visits under it. `sure` is for your server. True
 * when the visit belongs to the account now.
 */
export async function comeForward(db: Queryable, siteId: string, visit: { accountId: string | null; visitorId: string }, account: string, sure = false): Promise<boolean> {
  // An account with a date, a property or a user is a real one. And where accounts go by the number of the customer themselves, nobody can tell, so none of them ever becomes another one.
  const { rows } = await db.query(`with theirs as (select $3::text as id union select s.account_id from frondsight.sessions s where s.site_id = $1 and s.visitor_id = $4 and $4 like 'p%')
    select a.id from theirs t join frondsight.accounts a on a.site_id = $1 and a.id = t.id where a.id <> $2 and a.created_at is null and a.props = '{}'
      and (a.id ~ '^buyer_[0-9a-f]{12}$' or exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.customer_id = a.id and c.account_id = a.id))
      and not exists (select 1 from frondsight.users u where u.site_id = $1 and u.account_id = a.id) and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.customer_id = $2)
    order by a.id limit 20`, [siteId, account, visit.accountId, visit.visitorId]);
  for (const { id } of rows) {
    // A payment that is just written down holds the customer, and then it is here as well when this goes on.
    await db.query("update frondsight.stripe_customers set made_by = coalesce(made_by, $3) where site_id = $1 and account_id = $2", [siteId, id, sure ? null : HEARSAY]);
    await moveAccount(db, siteId, id, account);
  }
  return rows.some(row => row.id === visit.accountId);
}

/**
 * For the page that a buyer comes back to, when the payment was here first: the visit that the script calls `key` belongs to
 * that customer. Everything is looked at once more after it is locked, because the buyer can be signing in just now.
 */
export async function tieVisit(db: Queryable, siteId: string, customer: string, key: string): Promise<void> {
  const known = (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0]?.account_id as string | undefined;
  const visit = (await visitsBy(db, siteId, [key])).get(key);
  if (!visit) return;
  const account = known && known !== customer ? known : visit.accountId ?? customer;
  if (account !== known) await tieCustomer(db, siteId, customer, account);
  await touchAccount(db, siteId, { id: account, trusted: true });
  await give(db, siteId, visit, account, null);
}
/** The same for a guest at Stripe, who has no number. All that is known is `payment`, the key under which the money was stored. */
export async function tieGuest(db: Queryable, siteId: string, payment: string, key: string): Promise<void> {
  const visit = (await visitsBy(db, siteId, [key])).get(key);
  if (!visit) return;
  const { rows } = await db.query(`with paid as (select e.id, e.props ->> 'payment' as payment from frondsight.events e where e.site_id = $1 and e.dedupe_key = $2 and e.source = 'stripe' and e.account_id is null)
    select id from paid union select back.id from paid cross join lateral (select e.id from frondsight.events e where e.site_id = $1 and e.source = 'stripe' and e.props ->> 'payment' = paid.payment and e.account_id is null) back`, [siteId, payment]), account = visit.accountId ?? buyerOf(key);
  if (!rows.length) return;
  await touchAccount(db, siteId, { id: account, trusted: true });
  await db.query("update frondsight.events set account_id = $3 where site_id = $1 and id = any($2)", [siteId, rows.map(row => row.id), account]);
  await give(db, siteId, visit, account, null);
}

/** What is left of customers of Stripe whose payment turned out to be that of an order, when nothing else is here of them. `accounts` are visits that stood in for one. */
export async function dropAlone(db: Queryable, siteId: string, customers: string[], accounts: string[]) {
  const { rows } = customers.length ? await db.query(`delete from frondsight.stripe_customers c where c.site_id = $1 and c.customer_id = any($2) and c.account_id = c.customer_id and ${OURS} and not exists (select 1 from frondsight.subscriptions s where s.site_id = $1 and s.customer_id = c.customer_id)
    and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.source = 'stripe' and e.props ->> 'customer' = c.customer_id) returning ${sizeOf("stripe_customers", "c")} as bytes`, [siteId, customers]) : { rows: [] };
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  if (customers.length || accounts.length) await dropGuests(db, siteId, [...customers, ...accounts], false);
}
/**
 * What is left of guests once their payments were taken out: accounts that only stood in for these customers, or for a visit.
 * Those with nothing else to them go as well, and their visits are the ones of somebody unknown again. Without `all` only
 * these are looked at, and not everybody who is known by a visit.
 */
export async function dropGuests(db: Queryable, siteId: string, customers: string[], all = true) {
  const { rows } = await db.query(`select a.id from frondsight.accounts a where a.site_id = $1 and (a.id = any($2::text[])${all ? " or a.id ~ '^buyer_[0-9a-f]{12}$'" : ""}) and a.created_at is null and a.props = '{}'
      and not exists (select 1 from frondsight.users u where u.site_id = $1 and u.account_id = a.id) and not exists (select 1 from frondsight.leads l where l.site_id = $1 and l.account_id = a.id) and not exists (select 1 from frondsight.subscriptions s where s.site_id = $1 and s.account_id = a.id)
      and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.account_id = a.id) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = a.id and e.source <> 'browser')`, [siteId, customers]);
  for (let at = 0; at < rows.length; at += 1_000) {
    const ids = rows.slice(at, at + 1_000).map(row => row.id as string);
    for (const table of ["events", "sessions"]) await db.query(`update frondsight.${table} set account_id = null where site_id = $1 and account_id = any($2)`, [siteId, ids]);
    await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = any($2)", [siteId, ids]);
    tallyRoom(db, -(await db.query(`delete from frondsight.accounts where site_id = $1 and id = any($2) returning ${sizeOf("accounts")} as bytes`, [siteId, ids])).rows.reduce((sum, row) => sum + row.bytes, 0));
  }
}

/** Finds out about all of a page at once, and then about one after the other. */
export class Owners {
  private readonly db: Queryable; private readonly siteId: string;
  /** Which account each customer is tied to. `fresh` holds those that nobody has written down yet. */
  private readonly links = new Map<string, string>(); private readonly fresh = new Set<string>();
  /** Those of whom only a page says whose they are. */
  private readonly loose = new Set<string>();
  private accounts = new Set<string>(); private users = new Map<string, string | null>(); private visits = new Map<string, Visit>();
  /** The visits that came to the page after paying, by the number of the checkout in its address. */
  private back = new Map<string, string>();
  /** Whether an account holds users here. Where it does not, each user is an account. */
  private own = false;
  gone: Gone = () => false;
  private constructor(db: Queryable, siteId: string) { this.db = db; this.siteId = siteId; }

  /** `others` are customers of Stripe who turned out to be some of these. They are held together with them, and `tied` knows them too. */
  static async of(db: Queryable, site: Pick<Site, "id">, all: Paid[], payments: string[] = [], others: string[] = []): Promise<Owners> {
    const owners = new Owners(db, site.id), some = (list: (string | null | undefined)[]) => [...new Set(list.filter((value): value is string => !!value))];
    const customers = some(all.map(({ customer }) => customer)), ids = some(all.flatMap(({ who }) => [who.account, who.user, who.external, ...who.hints]));
    owners.own = (await db.query("select own_accounts from frondsight.sites where id = $1", [site.id])).rows[0]?.own_accounts === true;
    // Everybody locks in this order: the number of a checkout, the customer, the visit. The number is only looked up where nothing else names a visit that is here.
    const erased = await goneAmong(db, site.id, { customer: customers }), here = await visitsAmong(db, site.id, some(all.map(({ who }) => who.visit)));
    owners.back = await visitsWith(db, site.id, all.flatMap(({ who, customer, checkout }) => (checkout && !(who.visit && here.has(who.visit)) && !erased("customer", customer) ? [{ number: checkout, customer }] : [])));
    if (customers.length || others.length) for (const { customer_id, account_id, loose } of (await db.query(`select customer_id, account_id, made_by is not distinct from '${HEARSAY}' as loose from frondsight.stripe_customers where site_id = $1 and customer_id = any($2) order by customer_id for update`, [site.id, some([...customers, ...others])])).rows) { owners.links.set(customer_id, account_id); if (loose) owners.loose.add(customer_id); }
    owners.visits = await visitsBy(db, site.id, [...new Set([...here, ...owners.back.values()])]);
    if (ids.length) {
      owners.accounts = new Set((await db.query("select id from frondsight.accounts where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => row.id as string));
      owners.users = new Map((await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => [row.id as string, row.account_id as string | null]));
    }
    owners.gone = await goneAmong(db, site.id, { account: [...ids, ...customers, ...owners.links.values()], user: ids, customer: customers, payment: payments });
    return owners;
  }

  /** The account that one of the shop's own ids stands for, as far as that is certain. Many write the id of their user under the name of an account. That one stands for the account the user is in. */
  private named({ account, user, external, hints }: Whose): string | null {
    const inside = (id: string | null | undefined) => (id ? this.users.get(id) ?? null : null), known = (id: string) => inside(id) ?? (this.accounts.has(id) || (this.users.has(id) && !this.own) ? id : null);
    const sure = (account && !this.accounts.has(account) ? inside(account) : null) ?? account ?? inside(user) ?? (user && !this.own ? user : null) ?? (external ? known(external) : null);
    if (sure) return sure;
    // An id under a name of the shop's own counts when exactly one account can be meant.
    const found = new Set(hints.flatMap(hint => known(hint) ?? []));
    return found.size === 1 ? [...found][0] : null;
  }

  /** What the script calls the visit that it was, as far as anybody says so. */
  private keyOf({ who, checkout }: Pick<Paid, "who" | "checkout">): string | null { return who.visit && this.visits.has(who.visit) ? who.visit : (checkout ? this.back.get(checkout) : null) ?? who.visit; }
  /** Which visit it was. */
  visit(paid: Pick<Paid, "who" | "checkout">): Visit | null { const key = this.keyOf(paid); return (key ? this.visits.get(key) : null) ?? null; }

  /**
   * Whose this is, and ties the customer and the visit to the account when that is news. Null when it belongs to somebody
   * who was erased. `stored` is the account it has here already. With `only` nobody gets an account who has none yet. `past` is
   * for a list that is read from the newest to the oldest: what was said about a customer on the pages before is newer.
   */
  async find(paid: Paid, stored: string | null = null, { only = false, past = false, corrected = false }: { only?: boolean; past?: boolean; /** It is the customer itself that says so. */ corrected?: boolean } = {}): Promise<Owner | null> {
    const { who, customer } = paid, named = this.named(who), tied = customer ? this.links.get(customer) ?? null : null, visit = this.visit(paid);
    // A number that stands in for an account says nothing.
    const real = (account: string | null | undefined) => (account && !standsIn(account, customer) ? account : null);
    if ([named, tied, who.external, customer].some(id => this.gone("account", id)) || this.gone("customer", customer) || (!this.own && [who.user, who.external].some(id => this.gone("user", id)))) return null;
    const user = this.gone("user", who.user) ? null : who.user, sure = named ?? real(stored) ?? real(tied) ?? visit?.accountId ?? null, said = !!(named ?? visit);
    // Without a payment there has to be somebody who can pay later on.
    if (only && !sure && !(visit && customer)) return { account: null, user, visit, said };
    const key = this.keyOf(paid), account = sure ?? who.external ?? customer ?? stored ?? (key ? buyerOf(key) : null);
    if (!account) return { account, user, visit, said };
    // What was here already ties nobody anew: reading the past again must not undo what a newer payment said.
    if (customer && account !== tied && (!tied || tied === customer || (account !== stored && !(past && !this.fresh.has(customer))))) await this.tie(customer, account, corrected);
    if (visit) {
      // The account has to be there to take its source from the visit.
      await touchAccount(this.db, this.siteId, { id: account, trusted: true });
      await give(this.db, this.siteId, visit, account, user);
    }
    return { account, user, visit, said };
  }
  /**
   * What a table of the shop's own says of a subscription goes for the customer who pays for it, as long as nobody knows better.
   * It stays the word of that table, which can take it back. So it comes out the same as when the provider told of it first.
   */
  async hear(said: (InTable & { customer: string | null })[]) {
    for (const { customer, account, database } of [...said].sort((a, b) => ((a.customer ?? "") < (b.customer ?? "") ? -1 : 1))) {
      if (!customer || !account || !database || this.gone("customer", customer) || !(standsIn(this.links.get(customer) ?? null, customer) || this.loose.has(customer))) continue;
      await linkCustomer(this.db, this.siteId, customer, account, { corrected: true, database });
      this.links.set(customer, account); this.loose.delete(customer);
    }
  }
  /** The account that a customer is tied to by now. */
  tied(customer: string | null | undefined): string | null { return customer ? this.links.get(customer) ?? null : null; }
  /** Two customers turned out to be one, or somebody knows whose this one is. */
  async tie(customer: string, account: string, corrected = false) {
    const before = this.links.get(customer);
    if (before === account) return;
    if (!before) this.fresh.add(customer);
    this.links.set(customer, account);
    if (!this.fresh.has(customer)) await tieCustomer(this.db, this.siteId, customer, account, corrected);
  }
  /**
   * Writes down the customers that are new, before their payments are. From here on the rows are locked, so a database of the
   * shop that names an account for one of them waits. When it was faster, its word counts more than a number that stands in.
   */
  async save() {
    const { db, siteId, links } = this, news = [...this.fresh].sort().map((customer): [string, string] => [customer, links.get(customer)!]);
    this.fresh.clear();
    if (!news.length) return;
    const made = await writeDown(db, siteId, news), first = news.filter(([customer]) => made.has(customer));
    if (first.length) await claimPayments(db, siteId, first);
    for (const [customer, account] of news) if (!made.has(customer)) {
      if (account !== customer) await tieCustomer(db, siteId, customer, account);
      else links.set(customer, (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0]?.account_id ?? customer);
    }
  }
}
