/**
 * Whose a payment is. It belongs to the first of these that is known:
 *
 *   1. the account that the shop named at the checkout, or one that an id of the shop is known here to stand for
 *   2. the account that this customer of the provider was tied to before
 *   3. the account of the visit that led to the checkout, or the one that all other visits of the same visitor have, when
 *      they agreed to be known again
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
import { anew, sql, type Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { forget, goneAmong, type Gone } from "../ingest/erase.ts";
import { attributeAccounts, BARE, holdPeople, isUnique, itself, ONE, settle, standing, touchAccount } from "../ingest/identity.ts";
import { NO_SOURCE } from "../ingest/origin.ts";
import { join, part } from "../ingest/person.ts";
import { byAnother, claimVisits, type Visit } from "../ingest/visit.ts";
import { linkCustomer, moveAccount } from "../stripe/owner.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";
import { forgetCheckout, visitsWith } from "./checkouts.ts";
import { whoIs } from "./common.ts";
import type { Provider } from "./names.ts";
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

/** Nobody signed in to this account: it goes by the number of a customer, or by the visit that paid. */
export const onlyPaid = (account: string): boolean => standsIn(account, null) || /^cus_\w/.test(account) || !!whoIs(account);

/** What the account of a customer says, and null for one that only stands in. As long as nobody but a visit tied them, which is what `loose` means, the number of somebody else who paid in it says as little as their own. */
const known = (account: string | null, customer: string | null, loose: boolean): string | null => (standsIn(account, customer) || (loose && (account!.startsWith("cus_") || !!whoIs(account!))) ? null : account);
/** The account that a visit gives a customer. For one who was tied by a visit before, only a real one counts, or they would go back and forth between two numbers. Where somebody else is signed in than the payment names, the visit says nothing. */
const seenIn = (visit: Found | null, customer: string | null, loose: boolean, user: string | null): string | null => { const account = visit && !byAnother(visit, user) ? visit.accountId ?? (user && visit.others?.some(id => id !== user) ? null : visit.home) : null; return loose ? known(account, customer, true) : account; };

/** SQL, for payments as `e` with their accounts as `a`: nobody knows what led to it. There is no account, or one that only stands in, and no visit is known of it. */
export const LONE = `(a.channel is null and (e.account_id is null or e.account_id = e.props ->> 'customer' or e.account_id ~ '^buyer_[0-9a-f]{12}$'))`;

/** SQL: accounts go by the number of the customer themselves, as this one does. Then nobody can tell, so none of them ever becomes another one. */
const numbered = (id: string) => `exists (select 1 from frondsight.stripe_customers nc where nc.site_id = $1 and nc.customer_id = ${id})`;

/** Payments that never come back, under every key by which somebody can tell of them. Only a hash of each is kept. */
export const leaveOut = (db: Queryable, siteId: string, keys: string[]) => forget(db, siteId, "payment", keys);

/** `home` is for a visit that nobody signed in to: the account that the same visitor has everywhere else, when they agreed to be known again and it is only one. `others` are the users who were signed in there: of somebody else at the same computer it says nothing. */
type Found = Visit & { home: string | null; others: string[] | null };
/** The visits with these keys, as far as they are here. Somebody can be signing in in one of them just now, and either sees what the other has done. */
export async function visitsBy(db: Queryable, siteId: string, keys: string[]): Promise<Map<string, Found>> {
  if (!keys.length) return new Map();
  const { rows } = await db.query(`select e.dedupe_key as key, s.id as "sessionId", s.visitor_id as "visitorId", s.account_id as "accountId", s.user_id as "userId", e.path, elsewhere.home, elsewhere.others
    from frondsight.events e join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id left join lateral (
      select min(o.account_id) as home, array_agg(distinct o.user_id) filter (where o.account_id is not null and o.user_id is not null) as others from frondsight.sessions o
      where s.account_id is null and s.visitor_id ~ '^[pa]' and o.site_id = s.site_id and o.visitor_id = s.visitor_id and (o.user_id = s.user_id) is not false having count(distinct o.account_id) = 1) elsewhere on true
    where e.site_id = $1 and e.dedupe_key = any($2) order by s.id for update of s`, [siteId, keys.map(key => `b:${key}`)]);
  return new Map(rows.map(({ key, ...visit }) => [key.slice(2), visit]));
}
/** Which of these visits are here at all, and whose they are so far. */
const visitsAmong = async (db: Queryable, siteId: string, keys: string[]) => new Map(keys.length ? (await db.query("select e.dedupe_key as key, s.account_id as account, s.user_id as \"user\" from frondsight.events e left join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id where e.site_id = $1 and e.dedupe_key = any($2)", [siteId, keys.map(key => `b:${key}`)])).rows.map(({ key, ...row }) => [key.slice(2) as string, row as { account: string | null; user: string | null }]) : []);
/** Nobody else says from here on which account these people are in, nor those who are signed in on these visits, see `holdPeople`. Gives back who that is. `here` are visits that were looked up already. */
export async function holdPayers(db: Queryable, siteId: string, ids: (string | null)[], visits: string[], here: Awaited<ReturnType<typeof visitsAmong>> = new Map()): Promise<Set<string | null>> {
  const people = new Set([...ids, ...[...here.values(), ...(await visitsAmong(db, siteId, visits)).values()].map(({ user }) => user)]);
  await holdPeople(db, siteId, [...people]);
  return people;
}

/**
 * From here on, everything that this customer pays belongs to the account, and so does what came before anybody knew that.
 * `corrected` is for when the customer itself names another account than before: then what went to the former one goes along.
 * True when they were known by a number until now, and all of that is the account's. `user` is for `moveAccount`.
 */
export async function tieCustomer(db: Queryable, siteId: string, customer: string, account: string, corrected = false, user?: boolean): Promise<boolean> {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], before = link?.account_id as string | undefined;
  corrected ||= link?.made_by === HEARSAY;
  if (before === account && !link.made_by) return false;
  if (link) tallyRoom(db, (await db.query(`update frondsight.stripe_customers c set account_id = $3, made_by = null where c.site_id = $1 and c.customer_id = $2 returning ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`, [siteId, customer, account])).rows[0].grown);
  // Somebody else can have written the same customer down since then. Its room counts once, so it is looked at again.
  else if (!(await writeDown(db, siteId, [[customer, account]])).size) return tieCustomer(db, siteId, customer, account, corrected, user);
  await claimPayments(db, siteId, [[customer, account]], corrected && before && before !== account ? before : null);
  return !!before && takeAlong(db, siteId, customer, before, account, link.made_by === HEARSAY, user);
}
/**
 * Until now a number stood in for the account of this customer: their own, the one that they have in a shop, or that of
 * whoever paid in the same visit, which only a visit can have said. Then everything of that one goes over as well.
 */
export async function takeAlong(db: Queryable, siteId: string, customer: string, before: string, account: string, heard: boolean, user?: boolean): Promise<boolean> {
  if (before === account) return false;
  if (before !== customer) {
    if (!heard || !(await db.query(`select 1 where ${standing("$2")} and not ${numbered("$3")}`, [siteId, before, account])).rowCount) return false;
    await db.query("update frondsight.stripe_customers set made_by = $3 where site_id = $1 and account_id = $2 and made_by is null", [siteId, before, HEARSAY]);
  }
  await moveAccount(db, siteId, before, account, user);
  return true;
}
/** Whether an account only stands in for somebody. */
export const onlyNumber = async (db: Queryable, siteId: string, account: string): Promise<boolean> => !!(await db.query(`select 1 where ${standing("$2")}`, [siteId, account])).rowCount;

/**
 * An order of a shop and a payment at Stripe are the same money, so whoever paid has a number at both. The account that one of
 * them knows is that of the other too, and what only stood in for it goes along. Where both know one, nobody says which is
 * right, and both stay. Nor does the number of one guest become that of another: every order of a guest stands for itself.
 * Gives back which number went over to which account.
 */
export async function oneBuyer(db: Queryable, siteId: string, shop: { customer: string | null; account: string | null }, stripe: { customer: string | null; account?: string | null }): Promise<[number: string, account: string] | null> {
  const { rows } = await db.query("select customer_id, account_id from frondsight.stripe_customers where site_id = $1 and customer_id = any($2) order by customer_id for update", [siteId, [shop.customer, stripe.customer].filter(Boolean)]);
  const tied = (customer: string | null) => rows.find(row => row.customer_id === customer)?.account_id as string | undefined, mine = tied(shop.customer) ?? shop.account, theirs = tied(stripe.customer) ?? stripe.account ?? null;
  if (!mine || !(stripe.customer || theirs)) return null;
  if (theirs && theirs !== mine && !standsIn(theirs, stripe.customer)) return shop.customer && !whoIs(theirs) && standsIn(mine, shop.customer) && await tieCustomer(db, siteId, shop.customer, theirs) ? [mine, theirs] : null;
  if (theirs && theirs !== mine) await moveAccount(db, siteId, theirs, mine);
  // Nobody of the shop has said so. Whoever names an account for this customer of Stripe later on is believed.
  if (stripe.customer && !tied(stripe.customer)) await writeDown(db, siteId, [[stripe.customer, mine]]);
  if (stripe.customer && theirs !== mine) await db.query("update frondsight.stripe_customers set made_by = $4 where site_id = $1 and customer_id = $2 and account_id = $3 and made_by is null", [siteId, stripe.customer, mine, HEARSAY]);
  return theirs && theirs !== mine ? [theirs, mine] : null;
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

/**
 * Gives a visit to the account it led to, unless it belongs to somebody else already. The payment names it, so it counts as
 * well where nobody has said when the account began. Whoever paid there before without saying who they are turns out to be
 * this account: `gone` are the numbers that stood in for them until now. `claimed` is true when nobody had the visit yet.
 * Where somebody else is signed in, both are theirs. And where the page knew only the user, who was an account by themself,
 * they are in this one from now on: `joined`. That moves all of a person, so it takes a payment that names the account itself,
 * which is what `sure` says. A customer of a company can pay while somebody else is signed in.
 */
async function give(db: Queryable, siteId: string, visit: Visit, account: string, user: string | null, sure = false): Promise<{ gone: string[]; claimed: boolean; joined: string | null }> {
  if (visit.accountId !== account && byAnother(visit, user)) return { gone: [], claimed: false, joined: null };
  // Another user by themself is no account that this one can be in.
  const joined = sure && visit.accountId && visit.accountId === visit.userId && visit.accountId !== account && !(await db.query("select 1 from frondsight.accounts where site_id = $1 and id = $2 and is_user", [siteId, account])).rowCount && (await join(db, siteId, visit.accountId, account, true)) ? visit.accountId : null;
  if (joined) visit.accountId = account;
  const who = user ?? visit.userId, gone = visit.accountId !== account && !standsIn(account, null) && (visit.accountId || /^[pa]/.test(visit.visitorId)) ? await forward(db, siteId, visit, account, { who }) : [];
  if (gone.includes(visit.accountId!)) visit.accountId = account;
  if (visit.accountId && visit.accountId !== account) return { gone, claimed: false, joined };
  // Whoever agreed to be known again can have been here before or since without saying who they are.
  const claimed = !visit.accountId || !!(user && !visit.userId) || (/^[pa]/.test(visit.visitorId) && !!(await db.query("select 1 from frondsight.sessions where site_id = $1 and visitor_id = $2 and account_id is null and (user_id is null or user_id = $3) limit 1", [siteId, visit.visitorId, who])).rowCount);
  if (claimed) await claimVisits(db, siteId, visit, who, account);
  // They were here, also when they never say who they are.
  await db.query("update frondsight.accounts a set last_seen_at = s.last_at from frondsight.sessions s where a.site_id = $1 and a.id = $2 and s.site_id = $1 and s.id = $3 and (a.last_seen_at is null or a.last_seen_at < s.last_at)", [siteId, account, visit.sessionId]);
  const { rowCount: older } = await db.query(`select 1 from frondsight.accounts a where a.site_id = $1 and a.id = $2 and ${PAID_BEFORE}`, [siteId, account]);
  await attributeAccounts(db, siteId, account, { named: !older });
  visit.accountId = account; visit.userId ??= user;
  return { gone, claimed, joined };
}

/**
 * The past is read from the newest to the oldest, so an account can have got its source from a visit before anybody knew that it
 * had paid long before that. Once all of it is here, such a source goes again.
 */
export async function settleSources(siteId: string): Promise<void> {
  await sql(`update frondsight.accounts a set ${NO_SOURCE} where a.site_id = $1 and a.channel is not null and a.attributed_by in ('visit', 'day') and ${PAID_BEFORE}`, [siteId]);
}

/** Whose a subscription is, as a table of the shop's own says it. */
export interface InTable { account: string | null; /** The connected database that the table is in. */ database: string | null }
/** SQL, for a subscription: the database whose table told of it. Such a line reads "y:<database>:<name>:", see `lineKey`. */
export const DATABASE = "split_part(line, ':', 2)";

/** What stands in `made_by` when only a page or a visit said whose a customer is: a database that does not exist. So whatever a provider, your server or a real database says later counts more, and takes back what went to the wrong account. */
export const HEARSAY = "00000000-0000-0000-0000-000000000000";
/** Notes that of these customers. One whose own number stands in for the account is nobody's yet. */
const hearsay = (db: Queryable, siteId: string, customers: string[]) => db.query("update frondsight.stripe_customers set made_by = $3 where site_id = $1 and customer_id = any($2) and account_id <> customer_id and made_by is null", [siteId, customers, HEARSAY]);
/** SQL: nobody of your own said whose this customer is. */
export const OURS = `(made_by is null or made_by = '${HEARSAY}')`;

/**
 * Many pay first and sign up after that, on the page that they come back to. Then a number stood in for their account, and from
 * here on everything belongs to the real one: the payment, the visit and what brought them. `visit` is the one that goes on
 * under the new name. For an id that stays with a browser or a phone, it is all visits under it, except for those in which
 * somebody else was signed in than `who`. `sure` is for your server, and `user` for `moveAccount`. True when the visit belongs
 * to the account now.
 */
export const comeForward = async (db: Queryable, siteId: string, visit: { accountId: string | null; visitorId: string }, account: string, how?: Forward): Promise<boolean> => (await forward(db, siteId, visit, account, how)).includes(visit.accountId!);
interface Forward { sure?: boolean; user?: boolean; who?: string | null }
/** The same, and gives back all the numbers that stood in for the account. */
async function forward(db: Queryable, siteId: string, visit: { accountId: string | null; visitorId: string }, account: string, { sure = false, user, who = null }: Forward = {}): Promise<string[]> {
  const { rows } = await db.query(`with theirs as (select $3::text as id union select s.account_id from frondsight.sessions s where s.site_id = $1 and s.visitor_id = $4 and $4 ~ '^[pa]' and (s.user_id = $5::text) is not false)
    select t.id from theirs t where t.id <> $2 and ${standing("t.id")} and not ${numbered("$2")} order by t.id limit 20`, [siteId, account, visit.accountId, visit.visitorId, who]);
  for (const { id } of rows) await giveWay(db, siteId, id, account, sure, user);
  return rows.map(row => row.id as string);
}
/** All that stands under a number goes to the account that it stood in for. */
async function giveWay(db: Queryable, siteId: string, number: string, account: string, sure: boolean, user?: boolean) {
  // A payment that is just written down holds the customer, and then it is here as well when this goes on.
  await db.query("update frondsight.stripe_customers set made_by = coalesce(made_by, $3) where site_id = $1 and account_id = $2", [siteId, number, sure ? null : HEARSAY]);
  await moveAccount(db, siteId, number, account, user);
}

/**
 * What these users paid while nobody knew which account they are in stands under a number. It goes along with them into the one
 * that they are in from now on. Without `account` each of them is one by themself. `sure` is as for `comeForward`.
 */
export async function bringPaid(db: Queryable, siteId: string, users: string[], account: string | null = null, sure = true): Promise<void> {
  // Of whom only a visit has spoken so far, or nobody: a payment that names one of these users says it better.
  if (sure) for (const { customer, home } of (await db.query(`select c.customer_id as customer, min(coalesce($3, e.user_id)) as home from frondsight.events e join frondsight.stripe_customers c on c.site_id = e.site_id and c.customer_id = e.props ->> 'customer'
    where e.site_id = $1 and e.user_id = any($2) and e.source <> 'browser' and (c.made_by = '${HEARSAY}' or c.account_id = c.customer_id) group by c.customer_id order by c.customer_id`, [siteId, users, account])).rows) await tieCustomer(db, siteId, customer, home);
  const { rows } = await db.query(`select t.id, min(t.home) as home, bool_or(t.named) as named from (select distinct e.account_id as id, coalesce($3, e.user_id) as home, e.source <> 'browser' as named from frondsight.events e where e.site_id = $1 and e.user_id = any($2)
      union select s.account_id, coalesce($3, s.user_id), false from frondsight.sessions s where s.site_id = $1 and s.user_id = any($2)) t
    where t.id <> t.home and ${standing("t.id")} and not ${numbered("t.home")} group by t.id order by t.id`, [siteId, users, account]);
  // Where no payment names the user, only the visit in which it was made says that it was them.
  for (const { id, home, named } of rows) await giveWay(db, siteId, id, home, sure && named);
}
/**
 * The other way around: a company goes by the number of a user who was an account by themself, see `part`. What the user paid
 * stands under the number of the customer again, until somebody says which account they are in. A payment that names no user
 * stays with the company, and so does a customer that your database ties to it.
 */
export async function giveBack(db: Queryable, siteId: string, id: string): Promise<void> {
  const { rows } = await db.query(`update frondsight.stripe_customers c set account_id = c.customer_id, made_by = null where c.site_id = $1 and c.account_id = $2 and c.customer_id <> $2 and ${OURS}
    and exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = $2 and e.user_id = $2 and e.props ->> 'customer' = c.customer_id) returning c.customer_id as customer, ${grown("stripe_customers", "c", "before.customer_id = c.customer_id")}`, [siteId, id]);
  const customers = rows.map(row => row.customer as string).sort();
  tallyRoom(db, rows.reduce((sum, row) => sum + row.grown, 0));
  for (const customer of customers) await touchAccount(db, siteId, { id: customer, trusted: true });
  if (customers.length) for (const [table, whose] of [["subscriptions", "customer_id"], ["events", "props ->> 'customer'"]]) await db.query(`update frondsight.${table} set account_id = ${whose} where site_id = $1 and account_id = $2 and ${whose} = any($3)`, [siteId, id, customers]);
  // A guest at Stripe has no number. What went back of their payment names nobody.
  await db.query(`update frondsight.events b set account_id = null where b.site_id = $1 and b.account_id = $2 and b.source = 'stripe' and b.user_id is null and b.props ->> 'payment' = any(array(select e.props ->> 'payment' from frondsight.events e where e.site_id = $1 and e.account_id = $2 and e.user_id = $2 and e.source = 'stripe' and e.props ->> 'customer' is null))`, [siteId, id]);
}

/**
 * For the page that a buyer comes back to, when the payment was here first: the visit that the script calls `key` belongs to
 * that customer. It ends as if the page had been first, and `user` is whom the payment named. Everything is looked at once
 * more after it is locked, because the buyer can be signing in just now.
 */
export async function tieVisit(db: Queryable, siteId: string, customer: string, key: string, user: string | null, named: boolean): Promise<void> {
  const link = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0], tied: string | null = link?.account_id ?? null, loose = link?.made_by === HEARSAY;
  const visit = (await visitsBy(db, siteId, [key])).get(key);
  if (!visit) return;
  const account = known(tied, customer, loose) ?? seenIn(visit, customer, loose, user) ?? tied ?? customer;
  if (account !== tied) { await tieCustomer(db, siteId, customer, account); await hearsay(db, siteId, [customer]); }
  await touchAccount(db, siteId, { id: account, trusted: true });
  await give(db, siteId, visit, account, user, named && !loose && account === tied);
}
/**
 * The same for a guest at Stripe, who has no number. All that is known is `payment`, the key under which the money was stored.
 * It can have named the account itself, or a visit that is not here, and then only that one's beginning stands in for them.
 */
export async function tieGuest(db: Queryable, siteId: string, payment: string, key: string, user: string | null): Promise<void> {
  const visit = (await visitsBy(db, siteId, [key])).get(key);
  if (!visit) return;
  const { rows: [paid] } = await db.query(`select e.id, e.account_id as account, e.props ->> 'payment' as number from frondsight.events e where e.site_id = $1 and e.dedupe_key = $2 and e.source = 'stripe'`, [siteId, payment]);
  if (!paid) return;
  const account: string = known(paid.account, null, false) ?? seenIn(visit, null, false, user) ?? paid.account ?? buyerOf(key);
  await touchAccount(db, siteId, { id: account, trusted: true });
  if (paid.account && paid.account !== account) await moveAccount(db, siteId, paid.account, account);
  // What went back of it goes along.
  if (!paid.account) await db.query("update frondsight.events e set account_id = $4 where e.site_id = $1 and e.account_id is null and e.id = any(array(select $2::bigint union select b.id from frondsight.events b where b.site_id = $1 and b.source = 'stripe' and b.props ->> 'payment' = $3))", [siteId, paid.id, paid.number, account]);
  await give(db, siteId, visit, account, user, !!known(paid.account, null, false));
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
  await dropAccounts(db, siteId, rows.map(row => row.id as string));
}
/** Takes these accounts out. What was looked at under them stays, as the visits of somebody unknown. */
async function dropAccounts(db: Queryable, siteId: string, accounts: string[]) {
  for (let at = 0; at < accounts.length; at += 1_000) {
    const ids = accounts.slice(at, at + 1_000);
    for (const table of ["events", "sessions"]) await db.query(`update frondsight.${table} set account_id = null where site_id = $1 and account_id = any($2)`, [siteId, ids]);
    await db.query("delete from frondsight.alert_firings where site_id = $1 and account_id = any($2)", [siteId, ids]);
    tallyRoom(db, -(await db.query(`delete from frondsight.accounts where site_id = $1 and id = any($2) returning ${sizeOf("accounts")} as bytes`, [siteId, ids])).rows.reduce((sum, row) => sum + row.bytes, 0));
  }
}

/**
 * What is left of buyers once what they bought was taken out, because it does not count here. Whoever has nothing else goes:
 * the number of a customer, a visit that paid, and an account or a user of whom only their payments have ever spoken. Nobody
 * goes who was seen here, signed up, or stands in a database of yours. `source` is the provider that told of them. At Stripe the
 * account can stand on the customer, who is read only once. So a number that is known to be an account goes on being one there.
 */
export async function dropBuyers(db: Queryable, siteId: string, source: Provider | "server", customers: string[], accounts: string[]): Promise<void> {
  if (!customers.length && !accounts.length) return;
  const loose = source === "stripe" ? `(c.account_id = c.customer_id or c.account_id ~ '^buyer_[0-9a-f]{12}$' or c.made_by = '${HEARSAY}')` : OURS;
  const { rows: ties } = customers.length ? await db.query(`delete from frondsight.stripe_customers c where c.site_id = $1 and c.customer_id = any($2) and ${OURS} and ${loose} and not exists (select 1 from frondsight.subscriptions s where s.site_id = $1 and s.customer_id = c.customer_id)
    and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.source = '${source}' and e.props ->> 'customer' = c.customer_id) returning c.account_id as account, ${sizeOf("stripe_customers", "c")} as bytes`, [siteId, customers]) : { rows: [] };
  tallyRoom(db, -ties.reduce((sum, row) => sum + row.bytes, 0));
  // A page, your server and a database always say when they saw a user first, and a payment never does.
  const going = (await db.query(`select a.id from frondsight.accounts a where a.site_id = $1 and a.id = any($2) and (a.id = any($3) or a.id ~ '^buyer_[0-9a-f]{12}$' or a.first_seen_at is null) and a.created_at is null and a.made_by is null and a.props = '{}'
      and not exists (select 1 from frondsight.users u where u.site_id = $1 and u.account_id = a.id and (u.first_seen_at is not null or u.props <> '{}')) and not exists (select 1 from frondsight.leads l where l.site_id = $1 and l.account_id = a.id)
      and not exists (select 1 from frondsight.subscriptions s where s.site_id = $1 and s.account_id = a.id) and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.account_id = a.id and not (c.customer_id = any($3) and ${OURS})) and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = a.id and e.source <> 'browser')`,
    [siteId, [...new Set([...customers, ...accounts, ...ties.map(row => row.account as string)])], customers])).rows.map(row => row.id as string);
  if (!going.length) return;
  tallyRoom(db, -(await db.query(`delete from frondsight.users u where u.site_id = $1 and u.account_id = any($2) returning ${sizeOf("users", "u")} as bytes`, [siteId, going])).rows.reduce((sum, row) => sum + row.bytes, 0));
  await dropAccounts(db, siteId, going);
}

/** Finds out about all of a page at once, and then about one after the other. */
export class Owners {
  private readonly db: Queryable; private readonly siteId: string;
  /** Which account each customer is tied to. `young` holds those that are new on this page, and `fresh` those of them that nobody has written down yet. */
  private readonly links = new Map<string, string>(); private readonly young = new Set<string>(); private readonly fresh = new Set<string>();
  /** Those of whom only a page says whose they are. */
  private readonly loose = new Set<string>();
  /** Which accounts are users by themselves, or are none, as far as a payment on this page says it. */
  private readonly people = new Map<string, boolean>();
  /** Which accounts are here, whether each is a user by themself, and whether only payments have spoken of it. Which users are here, and the account that each is in. */
  private accounts = new Map<string, { alone: boolean; bare: boolean }>(); private users = new Map<string, string | null>(); private visits = new Map<string, Found>();
  /** Users of whom a payment on this page is the first word, and those of them who are still to be written down. */
  private readonly heard = new Set<string>(); private readonly folk = new Map<string, string | null>();
  private asked: { customers: string[]; visits: string[]; ids: string[] } = { customers: [], visits: [], ids: [] };
  /** The visits that came to the page after paying, by the number of the checkout in its address. */
  private back = new Map<string, string>();
  /** What has an account on this page, and by customer that of which nobody has named the account, see `hold`. */
  private readonly held: { account: string | null }[] = []; private readonly open = new Map<string, { account: string | null }[]>();
  /** Whether an account holds users here. Where it does not, each user is an account. And whether an admin has said so. */
  private own = false; private fixed = false;
  gone: Gone = () => false;
  private constructor(db: Queryable, siteId: string) { this.db = db; this.siteId = siteId; }

  /** `others` are customers of Stripe who turned out to be some of these. They are held together with them, and so is whoever paid in the same visits before. `tied` knows them too. */
  static async of(db: Queryable, site: Pick<Site, "id">, all: Paid[], payments: string[] = [], others: string[] = []): Promise<Owners> {
    const owners = new Owners(db, site.id), some = (list: (string | null | undefined)[]) => [...new Set(list.filter((value): value is string => !!value))];
    const customers = some(all.map(({ customer }) => customer)), ids = some(all.flatMap(({ who }) => [who.account, who.user, who.external, ...who.hints]));
    // Everybody locks in this order: the number of a checkout, the people, the customer, the visit. The number is only looked up where nothing else names a visit that is here.
    const erased = await goneAmong(db, site.id, { customer: customers, user: all.map(({ who }) => who.user) }), here = await visitsAmong(db, site.id, some(all.map(({ who }) => who.visit)));
    owners.back = await visitsWith(db, site.id, all.flatMap(({ who, customer, checkout }) => (checkout && !(who.visit && here.has(who.visit)) && !erased("customer", customer) ? [{ number: checkout, customer, user: erased("user", who.user) ? null : who.user, named: !!who.account }] : [])));
    const people = await holdPayers(db, site.id, ids, [...owners.back.values()], here);
    const rules = (await db.query("select own_accounts, accounts_fixed from frondsight.sites where id = $1", [site.id])).rows[0];
    owners.own = rules?.own_accounts === true; owners.fixed = rules?.accounts_fixed === true;
    owners.asked = { customers: some([...customers, ...others, ...[...here.values()].map(({ account }) => account)]), visits: [...new Set([...here.keys(), ...owners.back.values()])], ids };
    await owners.look();
    // Somebody signed in there in this very moment, and nobody was waited for who speaks of them.
    if ([...owners.visits.values()].some(({ userId }) => userId && !people.has(userId))) throw anew();
    for (const paid of all) paid.who = owners.meant(paid);
    owners.gone = await goneAmong(db, site.id, { account: [...ids, ...customers, ...owners.links.values()], user: ids, customer: customers, payment: payments });
    return owners;
  }

  /** What is known of all that this page is about. */
  private async look() {
    const { db, siteId, links, loose, asked: { customers, visits, ids } } = this;
    links.clear(); loose.clear();
    if (customers.length) for (const row of (await db.query(`select customer_id, account_id, made_by is not distinct from '${HEARSAY}' as loose from frondsight.stripe_customers where site_id = $1 and customer_id = any($2) order by customer_id for update`, [siteId, customers])).rows) { links.set(row.customer_id, row.account_id); if (row.loose) loose.add(row.customer_id); }
    this.visits = await visitsBy(db, siteId, visits);
    if (!ids.length) return;
    this.accounts = new Map((await db.query(`select a.id, ${ONE} as alone, ${BARE} as bare from frondsight.accounts a where a.site_id = $1 and a.id = any($2)`, [siteId, ids])).rows.map(({ id, ...row }) => [id as string, row as { alone: boolean; bare: boolean }]));
    this.users = new Map((await db.query("select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [siteId, ids])).rows.map(row => [row.id as string, row.account_id as string | null]));
  }

  /**
   * Brings people into the accounts that payments name beside them, the newest last, before anybody is asked whose one is. It
   * goes as if your server had said the same, see `sortOut`, but for two things. Whoever is in another account already stays
   * there, because a subscription repeats what was true when it began. And a payment does not say that people share accounts
   * here in general: one company takes the money for several products, and each has its own ids.
   */
  async seat(all: Whose[]): Promise<void> {
    const { db, siteId, accounts, users } = this, beside = new Map<string, string>(), called = new Set<string>(), long = new Set<string>(); let news = false;
    for (const { account, user, external } of all) {
      for (const id of [account, external]) if (id && isUnique(id) && !this.gone("account", id)) long.add(id);
      if (!account || this.gone("account", account)) continue;
      const into = (isUnique(account) && !accounts.has(account) ? users.get(account) : null) ?? account;
      called.add(account);
      if (user && into !== user && !this.gone("user", user)) beside.set(user, into);
    }
    const others = new Set(beside.values());
    for (const id of [...new Set([...called, ...long, ...beside.keys()])].sort()) {
      const next = beside.get(id); let home = users.get(id), alone = accounts.get(id)?.alone === true && (home ?? id) === id;
      // A company goes by the number of somebody who was an account by themself until now.
      if (alone && home !== undefined && !isUnique(id) && (others.has(id) || (this.own && called.has(id)))) { await part(db, siteId, id); home = null; alone = false; news = true; }
      if (next && alone) news = (await join(db, siteId, id, next, true)) || news;
      // They are here and in no account so far. A long id that names an account is that of the user as well.
      else if (home === null && (next || long.has(id))) { await touchAccount(db, siteId, { id: next ?? id, trusted: true, user: !next }); await settle(db, siteId, id, next ?? id); news = true; }
    }
    if (news) await this.look();
    for (const [user, account] of beside) if (!this.users.has(user)) { this.users.set(user, account); this.heard.add(user); }
  }

  /**
   * The account that one of the shop's own ids stands for, as far as that is certain. Many write the id of their user under the
   * name of an account. A long one stands for the account the user is in, and a short one is what it is called.
   */
  private named({ account, user, external, hints }: Whose): string | null {
    const inside = (id: string) => this.users.get(id) ?? (this.accounts.get(id)?.alone || (this.accounts.has(id) && isUnique(id)) ? id : null), alone = (id: string) => itself({ own_accounts: this.own, accounts_fixed: this.fixed }, id, { named: this.accounts.get(id)?.bare === false });
    const here = (id: string) => (this.accounts.has(id) ? id : this.users.get(id) === null ? alone(id) : null);
    const sure = (account && isUnique(account) && !this.accounts.has(account) ? this.users.get(account) : null) ?? account ?? (user ? inside(user) ?? alone(user) : null) ?? (external && !this.unclear(external) ? inside(external) ?? here(external) : null);
    if (user && sure && (sure === user || sure === account)) this.people.set(sure, sure === user && this.people.get(sure) !== false);
    if (sure) return sure;
    // An id under a name of the shop's own counts when exactly one account can be meant. A short one comes from our script, which writes the account into a link.
    const found = new Set(hints.flatMap(hint => (isUnique(hint) ? inside(hint) : null) ?? here(hint) ?? []));
    return found.size === 1 ? [...found][0] : null;
  }
  /** Beside a customer stands an id that is a user here who is no account, and as short as it is, it can be another account as well. */
  private unclear(id: string | null): boolean { return !!id && !isUnique(id) && this.users.has(id) && this.users.get(id) !== id && (this.users.get(id) !== null || !this.accounts.has(id)); }
  /** An id without a name, as the reference of a checkout has none, is the user when that is who was signed in on the page. */
  private meant(paid: Paid): Whose {
    const { who } = paid, signedIn = this.visit(paid)?.userId;
    if (!signedIn || (who.user ?? signedIn) !== signedIn) return who;
    return { ...who, user: [who.vague ? who.account : null, who.external].includes(signedIn) ? signedIn : who.user, account: who.vague && who.account === signedIn ? null : who.account, external: who.external === signedIn ? null : who.external };
  }

  /**
   * For `touchAccount`: whether an account is one user. It is when a payment names nobody but that user, and it is not when the
   * payment names another user beside it. Of one that is only called an account nobody knows it: company 12 can pay long before
   * somebody says which company user 12 is in, and what it paid stays with it then.
   */
  isUser(account: string): boolean | undefined { return this.people.get(account); }

  /** What the script calls the visit that it was, as far as anybody says so. */
  private keyOf({ who, checkout }: Pick<Paid, "who" | "checkout">): string | null { return who.visit && this.visits.has(who.visit) ? who.visit : (checkout ? this.back.get(checkout) : null) ?? who.visit; }
  /** Which visit it was. */
  visit(paid: Pick<Paid, "who" | "checkout">): Found | null { const key = this.keyOf(paid); return (key ? this.visits.get(key) : null) ?? null; }

  /**
   * Keeps the account of something up to date until all of the page has been looked at, as it would be if one had come after
   * the other. A number that turns out to stand for somebody takes along what it has. And as long as nobody has named the
   * account of a customer, what is theirs goes where they go.
   */
  hold<T extends { account: string | null }>(thing: T, customer: string | null): T {
    this.held.push(thing);
    if (customer && (standsIn(thing.account, customer) || (this.loose.has(customer) && thing.account === this.tied(customer)))) this.open.set(customer, [...(this.open.get(customer) ?? []), thing]);
    return thing;
  }
  private follow(customer: string, account: string) {
    for (const thing of this.open.get(customer) ?? []) thing.account = account;
    if (!this.loose.has(customer) && !standsIn(account, customer)) this.open.delete(customer);
  }
  /** What was known by a number until now belongs to this account. */
  rename(number: string, account: string, sure = false) {
    for (const thing of this.held) if (thing.account === number) thing.account = account;
    for (const [customer, tied] of this.links) if (tied === number) { this.links.set(customer, account); if (!sure) this.loose.add(customer); }
    for (const visit of this.visits.values()) { if (visit.accountId === number) visit.accountId = account; if (visit.home === number) visit.home = account; }
  }

  /**
   * Whose this is, and ties the customer and the visit to the account when that is news. Null when it belongs to somebody
   * who was erased. `stored` is the account it has here already. With `only` nobody gets an account who has none yet. `past` is
   * for a list that is read from the newest to the oldest: what was said about a customer on the pages before is newer.
   */
  async find(paid: Paid, stored: string | null = null, { only = false, past = false, corrected = false }: { only?: boolean; past?: boolean; /** It is the customer itself that says so. */ corrected?: boolean } = {}): Promise<Owner | null> {
    const { who, customer, checkout } = paid, written = this.named(who), tied = customer ? this.links.get(customer) ?? null : null, visit = this.visit(paid);
    // A number that stands in for an account says nothing, and what a visit has said about the customer is no more than that.
    const loose = !!customer && this.loose.has(customer), kept = loose && stored === tied ? null : known(stored, customer, loose), theirs = known(tied, customer, loose);
    // Whoever is named by their own id can have gone over to another account since then. What they paid before stays where it was.
    const named = written && kept && ![who.account, who.user, who.external, ...who.hints].includes(written) ? kept : written, firm = named ?? kept;
    if ([named, tied, who.external, customer].some(id => this.gone("account", id)) || this.gone("customer", customer) || (!this.own && [who.user, who.external].some(id => this.gone("user", id) || this.gone("account", id)))) { if (checkout) await forgetCheckout(this.db, this.siteId, checkout); return null; }
    const user = this.gone("user", who.user) ? null : who.user, sure = firm ?? theirs ?? seenIn(visit, customer, loose, user), said = !!(named ?? visit);
    // Without a payment there has to be somebody who can pay later on.
    if (only && !sure && !(visit && customer)) return { account: null, user, visit, said };
    // Whoever is named as a user is written down as one, as your server would do it, so that all they paid is found once their account is known.
    if (user && (!this.users.has(user) || this.heard.has(user))) { const home = this.users.get(user) ?? (named === user ? user : null); this.users.set(user, home); this.folk.set(user, home); this.heard.delete(user); }
    const key = this.keyOf(paid), account = sure ?? (this.unclear(who.external) ? null : who.external) ?? tied ?? customer ?? stored ?? (key ? buyerOf(key) : null);
    if (!account) return { account, user, visit, said };
    // What was here already ties nobody anew: reading the past again must not undo what a newer payment said. That one's visit says less than a name.
    if (customer && account !== tied && (!theirs || (account !== stored && !(past && !this.young.has(customer) && !(loose && named))))) await this.tie(customer, account, corrected, !firm && !!sure);
    // Until now only a page or a visit had said so.
    else if (customer && loose && named && named === tied) await this.confirm(customer, named);
    if (visit) await this.claim(visit, account, user, !!who.account && account === written);
    return this.hold({ account, user, visit, said }, customer);
  }
  /** The visit goes to the account that paid, with all that hangs on it. */
  private async claim(visit: Found, account: string, user: string | null, sure: boolean) {
    const { db, siteId } = this, theirs = [...this.visits.values()].filter(({ visitorId }) => visitorId === visit.visitorId);
    // The account has to be there to take its source from the visit.
    await touchAccount(db, siteId, { id: account, trusted: true, user: this.isUser(account) });
    // Somebody who paid in a visit of theirs can stand on this page as well, and so can the number that this account is. Both are only known as such once they are written down.
    if (theirs.some(({ accountId }) => accountId && accountId !== account && (this.fresh.has(accountId) || this.fresh.has(account)))) await this.save();
    const { gone, claimed, joined } = await give(db, siteId, visit, account, user, sure);
    if (joined) { this.rename(joined, account, true); this.users.set(joined, account); this.accounts.delete(joined); this.people.set(account, false); }
    for (const number of gone) this.rename(number, account);
    // The other pages of the visit go along, and so does every visit of somebody who agreed to be known again, except for those of somebody else at the same computer.
    if (claimed) for (const other of theirs) if ((other.sessionId === visit.sessionId || /^[pa]/.test(visit.visitorId)) && (other.accountId ?? account) === account && !byAnother(other, visit.userId)) { other.accountId = account; other.userId ??= visit.userId; }
  }
  /**
   * What a table of the shop's own says of a subscription goes for the customer who pays for it, as long as nobody knows better.
   * It stays the word of that table, which can take it back. So it comes out the same as when the provider told of it first.
   */
  async hear(said: (InTable & { customer: string | null })[]) {
    for (const { customer, account, database } of [...said].sort((a, b) => ((a.customer ?? "") < (b.customer ?? "") ? -1 : 1))) {
      const before = this.tied(customer);
      if (!customer || !account || !database || this.gone("customer", customer) || !(standsIn(before, customer) || this.loose.has(customer))) continue;
      const moved = await linkCustomer(this.db, this.siteId, customer, account, { corrected: true, database });
      this.links.set(customer, account); this.loose.delete(customer); this.follow(customer, account);
      if (moved) this.rename(before!, account);
    }
  }
  /** The account that a customer is tied to by now. */
  tied(customer: string | null | undefined): string | null { return customer ? this.links.get(customer) ?? null : null; }
  private async confirm(customer: string, account: string) { this.loose.delete(customer); this.follow(customer, account); if (!this.fresh.has(customer)) await tieCustomer(this.db, this.siteId, customer, account, false, this.isUser(account)); }
  /** Two customers turned out to be one, or somebody knows whose this one is. `heard` is for when only the visit says so. */
  async tie(customer: string, account: string, corrected = false, heard = false) {
    // A visit can have gone to the former account by now. It goes over as well, which takes that one being written down.
    if (this.fresh.has(customer)) await this.save();
    const before = this.links.get(customer);
    if (before === account) return;
    this.links.set(customer, account);
    if (heard) this.loose.add(customer); else this.loose.delete(customer);
    this.follow(customer, account);
    if (!before) { this.young.add(customer); this.fresh.add(customer); return; }
    if (await tieCustomer(this.db, this.siteId, customer, account, corrected, this.isUser(account))) this.rename(before, account);
    if (heard) await hearsay(this.db, this.siteId, [customer]);
  }
  /** Writes down the users that are new. Who came to a page in this very moment is here already, and in no account yet. */
  private async writeFolk() {
    const { db, siteId } = this, people = [...this.folk].sort(([a], [b]) => (a < b ? -1 : 1));
    this.folk.clear();
    if (!people.length) return;
    const { rows } = await db.query(`insert into frondsight.users as u (site_id, id, account_id) select $1, t.id, t.account from unnest($2::text[], $3::text[]) as t (id, account) on conflict (site_id, id) do nothing returning u.id, ${sizeOf("users", "u")} as bytes`, [siteId, people.map(([id]) => id), people.map(([, account]) => account)]), made = new Set(rows.map(row => row.id));
    tallyRoom(db, rows.reduce((sum, row) => sum + row.bytes, 0));
    for (const [id, account] of people) if (account && !made.has(id)) { await touchAccount(db, siteId, { id: account, trusted: true, user: this.isUser(account) }); await settle(db, siteId, id, account); }
  }
  /**
   * Writes down the customers that are new, before their payments are. From here on the rows are locked, so a database of the
   * shop that names an account for one of them waits. When it was faster, its word counts more than a number that stands in.
   */
  async save() {
    const { db, siteId, links } = this, news = [...this.fresh].sort().map((customer): [string, string] => [customer, links.get(customer)!]);
    this.fresh.clear();
    await this.writeFolk();
    if (!news.length) return;
    const made = await writeDown(db, siteId, news), first = news.filter(([customer]) => made.has(customer));
    if (first.length) await claimPayments(db, siteId, first);
    const heard = first.flatMap(([customer]) => (this.loose.has(customer) ? [customer] : []));
    if (heard.length) await hearsay(db, siteId, heard);
    for (const [customer, account] of news) if (!made.has(customer)) {
      const { account_id: there = customer, made_by = null } = (await db.query("select account_id, made_by from frondsight.stripe_customers where site_id = $1 and customer_id = $2 for update", [siteId, customer])).rows[0] ?? {}, only = this.loose.has(customer);
      if (account === customer || (only && there !== customer)) { links.set(customer, there); if (made_by === HEARSAY) this.loose.add(customer); else this.loose.delete(customer); this.follow(customer, there); continue; }
      if (await tieCustomer(db, siteId, customer, account, false, this.isUser(account))) this.rename(there, account);
      if (only) await hearsay(db, siteId, [customer]);
    }
  }
}
