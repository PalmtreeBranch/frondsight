/**
 * Whose a payment is. It belongs to the first of these that is known:
 *
 *   1. the account that the shop named at the checkout, or one that an id of the shop is known here to stand for
 *   2. the account that this customer of the provider was tied to before
 *   3. the account of the visit that led to the checkout
 *   4. the shop's own id of the customer, kept beside the customer over there
 *   5. the number that the customer has at the provider: "polar:…", "paddle:ctm_…", "dodo:cus_…", "creem:cust_…", "wc_26",
 *      "shopify_7001", and "wc_order_727" for a guest of a shop, who is one order and not a person
 *   6. "buyer_" and the beginning of the visit, when there is nothing but a visit
 *
 * So whoever pays is a customer from the first read on. An account under 5 or 6 only stands in for the real one: it has no
 * date on which it was created, so nobody counts it as a signup, and everything goes over once somebody names the real one.
 * Which customer is which account stands in `stripe_customers`, for all providers.
 */
import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { goneAmong, type Gone } from "../ingest/erase.ts";
import { attributeAccounts, touchAccount } from "../ingest/identity.ts";
import { claimVisits, type Visit } from "../ingest/visit.ts";
import { moveAccount } from "../stripe/owner.ts";
import { whoIs } from "./common.ts";
import type { Whose } from "./types.ts";

/** Somebody who paid, or whose something is. */
export interface Paid {
  who: Whose;
  /** Their number at the provider, in the form of `customerOf`. */
  customer: string | null;
  /** The number of the checkout, for a visit that is only known by the page after paying. */
  checkout?: string | null;
  at: Date;
}
export interface Owner { account: string | null; user: string | null; visit: Visit | null }

/** An account that only stands in for the real one, as long as nobody knows that: the number of the customer at the provider, or the beginning of a visit. */
export const standsIn = (account: string | null, customer: string | null): boolean => account === null || account === customer || /^buyer_[0-9a-f]{12}$/.test(account);

/** The visits with these keys, as far as they are here. */
export async function visitsBy(db: Queryable, siteId: string, keys: string[]): Promise<Map<string, Visit>> {
  if (!keys.length) return new Map();
  const { rows } = await db.query(`select e.dedupe_key as key, s.id as "sessionId", s.visitor_id as "visitorId", s.account_id as "accountId", s.user_id as "userId", e.path
    from frondsight.events e join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id where e.site_id = $1 and e.dedupe_key = any($2)`, [siteId, keys.map(key => `b:${key}`)]);
  return new Map(rows.map(({ key, ...visit }) => [key.slice(2), visit]));
}

/** From here on, everything that this customer pays belongs to the account, and so does what came before anybody knew that. */
export async function tieCustomer(db: Queryable, siteId: string, customer: string, account: string) {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], before = link?.account_id as string | undefined;
  if (before === account && !link.made_by) return;
  await db.query("insert into frondsight.stripe_customers (site_id, customer_id, account_id) values ($1, $2, $3) on conflict (site_id, customer_id) do update set account_id = excluded.account_id, made_by = null", [siteId, customer, account]);
  // Written out, so that the index for payments is used. The names of the providers stand in our code.
  await db.query(`update frondsight.events set account_id = $3 where site_id = $1 and source = '${whoIs(customer)?.provider ?? "stripe"}' and props ->> 'customer' = $2 and account_id is null`, [siteId, customer, account]);
  await db.query("update frondsight.subscriptions set account_id = $3 where site_id = $1 and customer_id = $2 and account_id is null", [siteId, customer, account]);
  // Until now their own number stood in for the account.
  if (before === customer) await moveAccount(db, siteId, customer, account);
}

/** Gives a visit to the account it led to, unless it belongs to somebody else already. */
async function give(db: Queryable, siteId: string, visit: Visit, account: string, user: string | null) {
  if ((visit.accountId && visit.accountId !== account) || (visit.accountId === account && (visit.userId || !user))) return;
  await claimVisits(db, siteId, visit, user, account);
  await attributeAccounts(db, siteId, account);
  visit.accountId = account; visit.userId ??= user;
}

/**
 * For the page that a buyer comes back to, when the payment was here first: this visit belongs to that customer. Gives back
 * the account of the two.
 */
export async function tieVisit(db: Queryable, siteId: string, customer: string, visit: Visit): Promise<string> {
  const known = (await db.query("select account_id from frondsight.stripe_customers where site_id = $1 and customer_id = $2", [siteId, customer])).rows[0]?.account_id as string | undefined, account = known && known !== customer ? known : visit.accountId ?? customer;
  if (account !== known) await tieCustomer(db, siteId, customer, account);
  await touchAccount(db, siteId, { id: account, trusted: true });
  await give(db, siteId, visit, account, null);
  return account;
}

/** Finds out about all of a page at once, and then about one after the other. */
export class Owners {
  private readonly db: Queryable; private readonly siteId: string;
  /** Which account each customer is tied to. `fresh` holds those that nobody has written down yet. */
  private readonly links = new Map<string, string>(); private readonly fresh = new Set<string>();
  private accounts = new Set<string>(); private users = new Map<string, string | null>(); private visits = new Map<string, Visit>(); private checkouts = new Map<string, Visit>();
  /** Whether an account holds users here. Where it does not, each user is an account. */
  private own = false;
  gone: (kind: Parameters<Gone>[0] | "payment", id: string | null | undefined) => boolean = () => false;
  private constructor(db: Queryable, siteId: string) { this.db = db; this.siteId = siteId; }

  static async of(db: Queryable, site: Pick<Site, "id">, all: Paid[], payments: string[] = [], checkouts: Map<string, Visit> = new Map()): Promise<Owners> {
    const owners = new Owners(db, site.id), some = (list: (string | null | undefined)[]) => [...new Set(list.filter((value): value is string => !!value))];
    const customers = some(all.map(({ customer }) => customer)), ids = some(all.flatMap(({ who }) => [who.account, who.user, who.external, ...who.hints])), visits = some(all.map(({ who }) => who.visit));
    owners.checkouts = checkouts;
    owners.own = (await db.query("select own_accounts from frondsight.sites where id = $1", [site.id])).rows[0]?.own_accounts === true;
    if (customers.length) for (const { customer_id, account_id } of (await db.query("select customer_id, account_id from frondsight.stripe_customers where site_id = $1 and customer_id = any($2)", [site.id, customers])).rows) owners.links.set(customer_id, account_id);
    if (ids.length) {
      owners.accounts = new Set((await db.query("select id from frondsight.accounts where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => row.id as string));
      owners.users = new Map((await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, ids])).rows.map(row => [row.id as string, row.account_id as string | null]));
    }
    owners.visits = await visitsBy(db, site.id, visits);
    // `payment` is a kind that a person can have left out for good. The table has room for it, and the list of kinds follows.
    owners.gone = await goneAmong(db, site.id, { account: [...ids, ...customers, ...owners.links.values()], user: ids, customer: customers, payment: payments } as Parameters<typeof goneAmong>[2]) as Owners["gone"];
    return owners;
  }

  /** The account that one of the shop's own ids stands for, as far as that is certain. */
  private named({ account, user, external, hints }: Whose): string | null {
    const inside = (id: string | null | undefined) => (id ? this.users.get(id) ?? null : null), known = (id: string) => inside(id) ?? (this.accounts.has(id) || (this.users.has(id) && !this.own) ? id : null);
    const sure = account ?? inside(user) ?? (user && !this.own ? user : null) ?? (external ? known(external) : null);
    if (sure) return sure;
    // An id under a name of the shop's own counts when exactly one account can be meant.
    const found = new Set(hints.flatMap(hint => known(hint) ?? []));
    return found.size === 1 ? [...found][0] : null;
  }

  /** Which visit it was. */
  visit({ who, checkout }: Pick<Paid, "who" | "checkout">): Visit | null { return (who.visit ? this.visits.get(who.visit) : undefined) ?? (checkout ? this.checkouts.get(checkout) : undefined) ?? null; }

  /**
   * Whose this is, and ties the customer and the visit to the account when that is news. Null when it belongs to somebody
   * who was erased. `stored` is the account it has here already. With `only` nobody gets an account who has none yet.
   */
  async find(paid: Paid, stored: string | null = null, only = false): Promise<Owner | null> {
    const { who, customer } = paid, named = this.named(who), tied = customer ? this.links.get(customer) ?? null : null, visit = this.visit(paid);
    // A number that stands in for an account says nothing.
    const real = (account: string | null | undefined) => (account && account !== customer ? account : null);
    if ([named, tied, who.external, customer].some(id => this.gone("account", id)) || this.gone("customer", customer) || (!this.own && [who.user, who.external].some(id => this.gone("user", id)))) return null;
    const user = this.gone("user", who.user) ? null : who.user, sure = named ?? real(stored) ?? real(tied) ?? visit?.accountId ?? null;
    if (only && !sure && !visit) return { account: null, user, visit };
    const account = sure ?? who.external ?? customer ?? (who.visit ? `buyer_${who.visit.replace(/-/g, "").slice(0, 12)}` : null);
    if (!account) return { account, user, visit };
    // What was here already ties nobody anew: reading the past again must not undo what a newer payment said.
    if (customer && account !== tied && (!tied || tied === customer || account !== stored)) await this.tie(customer, account);
    if (visit) await give(this.db, this.siteId, visit, account, user);
    return { account, user, visit };
  }
  /** The account that a customer is tied to by now. */
  tied(customer: string | null | undefined): string | null { return customer ? this.links.get(customer) ?? null : null; }
  /** Two customers turned out to be one, or somebody knows whose this one is. */
  async tie(customer: string, account: string) {
    const before = this.links.get(customer);
    if (before === account) return;
    if (!before) this.fresh.add(customer);
    this.links.set(customer, account);
    if (!this.fresh.has(customer)) await tieCustomer(this.db, this.siteId, customer, account);
  }
  /**
   * Writes down the customers that are new, before their payments are. From here on the rows are locked, so a database of the
   * shop that names an account for one of them waits. When it was faster, its word counts more than a number that stands in.
   */
  async save() {
    const news = [...this.fresh].sort();
    if (news.length) for (const { customer_id, account_id } of (await this.db.query(`insert into frondsight.stripe_customers as c (site_id, customer_id, account_id) select $1, t.customer, t.account from unnest($2::text[], $3::text[]) as t (customer, account)
      on conflict (site_id, customer_id) do update set account_id = case when excluded.account_id = excluded.customer_id then c.account_id else excluded.account_id end, made_by = case when excluded.account_id = excluded.customer_id then c.made_by end returning customer_id, account_id`, [this.siteId, news, news.map(customer => this.links.get(customer)!)])).rows) this.links.set(customer_id, account_id);
    this.fresh.clear();
  }
}
