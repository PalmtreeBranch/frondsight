import type { Queryable } from "../core/db.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { comeForward, giveBack, onlyNumber } from "../payments/owner.ts";
import { moveAccount } from "../stripe/owner.ts";
import { grown, tallyRoom } from "../usage/meter.ts";
import { goneAmong, type Gone } from "./erase.ts";
import { attributeAccounts, holdPeople, isUnique, itself, KNOWN, looking, ONE, settle, type Known } from "./identity.ts";
import { NO_SOURCE } from "./origin.ts";
import { byAnother, claimVisits, isTaken, visitOf, type Visit } from "./visit.ts";

/** The account that a page named in a visit, unless that was somebody else's. `about` is whom a message names: for them, a number that only stands in for whoever paid there says nothing. */
export const accountFrom = (visit: Visit | null | undefined, userId: string | null | undefined, about: string | null | undefined = userId) => (visit && (!userId || !visit.userId || visit.userId === userId) && !(about && visit.stands) ? visit.accountId : null);

export interface Named { account: string | null | undefined; user: string | null | undefined }
export interface People {
  /** The account that something is about: the one that was named, the one that the user is in, or else `besides`. Without all of them it is the user, where people do not share accounts, and null where they do. */
  of(account: string | null | undefined, user: string | null | undefined, besides?: string | null): string | null;
  /** Whoever something is about was erased, so nothing of it may come back. */
  erased(account: string | null | undefined, user: string | null | undefined): boolean;
  gone: Gone;
  /** For `touchAccount`: whether an account is made of a user. One that was named itself is not, unless a table of people names it. */
  made(named: string | null | undefined, accountId: string | null, userId: string | null | undefined): boolean | undefined;
  /** For `touchAccount`: whether this is somebody who was found to be an account by themself. */
  there(account: string): boolean;
  /** That people share accounts here is news, for `nowShares`. */
  news: boolean;
}
/** Once that is stored, everybody has to hear of it who has read the site already. */
export const nowShares = (site: Site) => { site.own_accounts = true; forgetSite(site.id); };

/**
 * Sorts out who is who among all that a server or a database names in one message or page, and brings together what belongs
 * together. `leads` are the ids of leads, which can be erased too. `people` says that the accounts of this database come from
 * a table of people, so each that it names is a user.
 */
export async function sortOut(db: Queryable, site: Site, all: Named[], { leads = [], people = false }: { leads?: (string | null)[]; people?: boolean } = {}): Promise<People> {
  const gone = await goneAmong(db, site.id, { account: all.flatMap(({ account, user }) => [account, user]), user: all.map(({ user }) => user), lead: leads });
  const named = all.filter(({ account }) => !gone("account", account)).map(({ account, user }) => ({ account, user: gone("user", user) ? null : user }));
  const users = new Set(named.flatMap(({ user }) => user ?? [])), ids = [...new Set([...users, ...named.flatMap(({ account }) => account ?? [])])].sort();
  const told = new Map(named.flatMap(({ account, user }) => (account && user ? [[user, account] as const] : []))), look = async () => new Map(ids.length ? (await db.query(`select w.id, ${KNOWN} from unnest($2::text[]) as w (id) ${looking("w.id")}`, [site.id, ids])).rows.map(({ id, ...row }) => [id as string, row as Known]) : []);
  let known = await look();
  // Whoever is new here, is in no account so far, or gets into another one from here on.
  const open = ids.filter(id => { const { person, free, alone, named } = known.get(id)!, next = told.get(id); return free || (users.has(id) ? !person || (alone && !!next && next !== id) : !named); });
  if (await holdPeople(db, site.id, open)) known = await look();
  // Somebody is in an account that goes by another id, or an account is named that is nobody here. A short id is only that of a user when a page has named the account too.
  const others = new Set(people ? [] : named.flatMap(({ account, user }) => (account && account !== user ? account : [])));
  const isTheirs = (id: string) => { const { person, alone, home } = known.get(id)!; return isUnique(id) ? users.has(id) || person : home === id && !alone; };
  const sure = named.some(({ account, user }) => account && others.has(account) && account !== user && (user || !isTheirs(account)));
  const shared = site.own_accounts || (sure && !site.accounts_fixed), home = new Map<string, string>();
  if (shared && !site.own_accounts) await db.query("update frondsight.sites set own_accounts = true where id = $1 and not own_accounts and not accounts_fixed", [site.id]);
  for (const id of ids) {
    let { home: is, alone, person, free } = known.get(id)!; const next = told.get(id);
    if (others.has(id) && shared && alone && person && !isUnique(id)) { await part(db, site.id, id); is = null; alone = false; free = true; known.get(id)!.named = true; }
    if (alone && next && next !== id) { await join(db, site.id, id, next, true); is = next; }
    // Your server calls its users accounts, so this account is that user.
    else if (free && !next && !users.has(id) && (isUnique(id) || !shared || people)) { await settle(db, site.id, id, id); is = id; }
    if (users.has(id) && (is ?? next)) home.set(id, (is ?? next)!);
  }
  const alone = (user: string) => itself({ own_accounts: shared, accounts_fixed: site.accounts_fixed }, user, known.get(user));
  /** Who is an account by themself, and was erased as one. */
  const lost = (user: string) => !home.has(user) && !!alone(user) && gone("account", user);
  return {
    of: (account, user, besides) => account ?? (user ? home.get(user) : null) ?? besides ?? (user && !lost(user) ? alone(user) : null),
    erased: (account, user) => (account ? gone("account", account) : !!user && (gone("user", user) || lost(user))), gone, news: shared && !site.own_accounts,
    made: (account, id, user) => (account ? people : (!!id && id === user) || undefined), there: account => home.get(account) === account && known.get(account)!.alone,
  };
}

/**
 * A user who was an account by themself is in this one from here on, and all they did and paid goes along. Without `trusted` a
 * browser says so. It is believed as long as nothing in there came from your server or a payment. An account under the very
 * same id has all of it already, and is just no longer taken for the user.
 */
export async function join(db: Queryable, siteId: string, userId: string, accountId: string, trusted: boolean): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from frondsight.accounts a left join frondsight.users u on u.site_id = a.site_id and u.id = a.id
     where a.site_id = $1 and a.id = $2 and ${ONE} and a.made_by is null and coalesce(u.account_id, a.id) = a.id
       ${trusted ? "" : `and a.trusted_keys = '{}' and not exists (select 1 from frondsight.users o where o.site_id = $1 and o.account_id = $2 and o.id <> $2)
       and not exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = $2 and e.source <> 'browser')
       and not exists (select 1 from frondsight.subscriptions p where p.site_id = $1 and p.account_id = $2) and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.account_id = $2)`}`, [siteId, userId]);
  if (rowCount) await (userId === accountId ? db.query("update frondsight.accounts set is_user = false where site_id = $1 and id = $2", [siteId, userId]) : moveAccount(db, siteId, userId, accountId));
  return !!rowCount;
}

/** The account with this number turned out not to be the user with this number. What the user did and paid goes back to them, and the account begins anew. */
export async function part(db: Queryable, siteId: string, id: string) {
  await giveBack(db, siteId, id);
  // A customer that your database ties to the company stays with it, whoever paid.
  for (const table of ["sessions", "events", "leads"]) await db.query(`update frondsight.${table} t set account_id = null where t.site_id = $1 and t.account_id = $2 and t.user_id = $2${table === "events" ? " and not exists (select 1 from frondsight.stripe_customers c where c.site_id = $1 and c.account_id = $2 and c.customer_id = t.props ->> 'customer')" : ""}`, [siteId, id]);
  const { rows: [user] } = await db.query(`update frondsight.users u set account_id = null where u.site_id = $1 and u.id = $2 and u.account_id = $2 returning ${grown("users", "u", "before.id = u.id")}`, [siteId, id]);
  if (user) tallyRoom(db, user.grown);
  const { rows } = await db.query(`update frondsight.accounts a set is_user = false, props = '{}', trusted_keys = '{}', created_at = null, first_seen_at = null, last_seen_at = null, ${NO_SOURCE}
    where a.site_id = $1 and a.id = $2 returning ${grown("accounts", "a", "before.id = a.id")}`, [siteId, id]);
  if (rows.length) tallyRoom(db, rows[0].grown);
}

/** What became of a visit that your server named. One that is taken belongs to somebody else already, and stays theirs. */
export type Credited = "joined" | "unknown" | "taken";
/** Credits an account or a user with the visit that led to them. `named` is what `attributeAccounts` says about it. */
export async function creditVisit(db: Queryable, siteId: string, key: string, accountId: string | null, userId: string | null, named = false): Promise<Credited> {
  const visit = await visitOf(db, siteId, key, true);
  if (!visit) return "unknown";
  // Somebody can have paid there while this waited, and then their number is new as well.
  if (accountId && visit.accountId && visit.accountId !== accountId && !visit.stands) visit.stands = await onlyNumber(db, siteId, visit.accountId);
  // Many pay first and sign up after that. Until then a number stands in for their account, and that is nobody. Where somebody else is signed in, it is theirs.
  if (accountId && visit.stands && visit.accountId !== accountId && !byAnother(visit, userId) && (await comeForward(db, siteId, visit, accountId, { sure: true, who: userId }))) visit.accountId = accountId;
  const guest = !accountId && visit.stands ? visit.accountId : null;
  if (isTaken(guest ? { ...visit, accountId: null } : visit, accountId, userId)) {
    // The page knew only the user, and your server knows the account.
    const same = accountId && visit.userId && visit.accountId === visit.userId && (userId ?? visit.userId) === visit.userId;
    if (!same || !(await join(db, siteId, visit.userId!, accountId, true))) return "taken";
  }
  await claimVisits(db, siteId, visit, userId, accountId ?? guest);
  if (accountId) await attributeAccounts(db, siteId, accountId, { named });
  return "joined";
}
