import { createHmac, randomBytes } from "node:crypto";
import { anew, sql, type Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { bringPaid } from "../payments/owner.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";
import { BROUGHT, NO_SOURCE, ORIGIN, visitOrigin } from "./origin.ts";
import type { Props } from "./privacy.ts";

const DAY = 86_400_000;
const salts = new Map<string, string>();
const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);

/** One random salt per UTC day. It is deleted after two days, and from then on a visitor id cannot be recomputed. */
async function saltFor(day: string): Promise<string> {
  const known = salts.get(day);
  if (known) return known;
  await sql("insert into frondsight.daily_salts (day, salt) values ($1, $2) on conflict do nothing", [day, randomBytes(32).toString("hex")]);
  const salt = (await sql<{ salt: string }>("select salt from frondsight.daily_salts where day = $1", [day]))[0].salt;
  // The memory forgets as well, also in a process where dropOldSalts never runs.
  for (const old of salts.keys()) if (old < dayKey(Date.parse(day) - DAY) || salts.size > 4) salts.delete(old);
  salts.set(day, salt);
  return salt;
}

export async function dropOldSalts(now = Date.now()) {
  await sql("delete from frondsight.daily_salts where day < $1", [dayKey(now - DAY)]);
  for (const day of salts.keys()) if (day < dayKey(now - DAY)) salts.delete(day);
}

const hash = (salt: string, siteId: string, ip: string, ua: string) => "d" + createHmac("sha256", salt).update(`${siteId}|${ip}|${ua}`).digest("base64url").slice(0, 21);

/** Today's id, and yesterday's while a visit may still be running across midnight. The address itself is never stored. */
export async function visitorIds(siteId: string, ip: string, ua: string, at: number): Promise<{ today: string; yesterday: string | null }> {
  const today = hash(await saltFor(dayKey(at)), siteId, ip, ua);
  const nearMidnight = dayKey(at - 30 * 60_000) !== dayKey(at);
  return { today, yesterday: nearMidnight ? hash(await saltFor(dayKey(at - DAY)), siteId, ip, ua) : null };
}

/**
 * Who somebody is when only their user id is named.
 *
 * Where several people share an account, such as a company, a user stands for the account they are in. Where they do not, each
 * user is an account by themself, under the same id (`accounts.is_user`). That people share accounts is said by your server,
 * your database or an admin in the settings (`sites.own_accounts`), and never by a browser, where anyone can write anything.
 * From then on a user alone makes no account any more. One who had become an account moves into the one that is named for them.
 *
 * Some call their users accounts on their server. So an account with the very id of a user is theirs, as long as the id is
 * long enough that this is no chance: the account with number 12 is not the user with number 12.
 */
const UNIQUE_FROM = 8;
export const isUnique = (id: string) => id.length >= UNIQUE_FROM;

/**
 * SQL, for an account a: nobody but payments has named it so far, and none of them put somebody else into it. Checkouts have room
 * for one id of the shop's own, and nobody says there whether that is an account or a user. So it is the user as soon as somebody
 * goes by this id who is named alone.
 */
export const BARE = `(a.first_seen_at is null and a.created_at is null and a.made_by is null and a.props = '{}'
  and not exists (select 1 from frondsight.users o where o.site_id = a.site_id and o.account_id = a.id and o.id <> a.id))`;
/** SQL, for an account a: it is one user. That was said when it was made, or it is told by an id of which only payments have spoken, and which is long enough that it is no chance. */
export const ONE = `(a.is_user or (length(a.id) >= ${UNIQUE_FROM} and ${BARE}))`;

/** As many people at once wait for each other. Where more come together, it is a table or the past, and that takes its time. */
const HELD = 200;
export const lockOf = (siteId: string, userId: string) => `${siteId} is ${userId}`;
/**
 * A page, your server and a provider that tells of a payment can speak of the same person in the very same moment, and each of
 * them looks first who that is. So whoever writes down somebody new, says which account they are in from now on, or takes what
 * they paid, waits here until the others are done, and only then looks. All of one transaction come at once and in the order
 * of their ids, or two would wait for each other. False when there was nobody to wait for.
 */
export async function holdPeople(db: Queryable, siteId: string, ids: (string | null | undefined)[]): Promise<boolean> {
  const all = [...new Set(ids.filter((id): id is string => !!id))].sort();
  if (!all.length || all.length > HELD) return false;
  await db.query("select pg_advisory_xact_lock(hashtextextended(id, 0)) from unnest($1::text[]) as id", [all.map(id => lockOf(siteId, id))]);
  return true;
}

/** What is known of an id as a user: the account they are in, whether that is only themselves, whether they are in none yet, and whether somebody has named an account under the same id. */
export interface Known { home: string | null; alone: boolean; person: boolean; free: boolean; named: boolean }
export const KNOWN = `coalesce(u.account_id, case when a.is_user or length(a.id) >= ${UNIQUE_FROM} then a.id end) as home, (${ONE} and coalesce(u.account_id, a.id) = a.id) is true as alone,
  u.id is not null as person, u.id is not null and u.account_id is null as free, a.id is not null and not ${BARE} as named`;
export const looking = (id: string) => `left join frondsight.users u on u.site_id = $1 and u.id = ${id} left join frondsight.accounts a on a.site_id = $1 and a.id = ${id}`;

/** The account that a user is by themself, when no other is known. One that was named under the same short id is somebody else's. */
export const itself = (site: Pick<Site, "own_accounts" | "accounts_fixed">, userId: string, known?: Pick<Known, "named">) => (site.own_accounts || (known?.named && !site.accounts_fixed) ? null : userId);
/**
 * SQL: the account with this id is nothing but the beginning of a visit, or the number of a customer somewhere: no date, no
 * property, no user, and nobody has said whose it is. It stands in for whoever paid, until they say who they are.
 */
export function standing(id: string) { return `exists (select 1 from frondsight.accounts st where st.site_id = $1 and st.id = ${id} and st.created_at is null and st.props = '{}' and (st.id ~ '^buyer_[0-9a-f]{12}$' or exists (select 1 from frondsight.stripe_customers sc
  where sc.site_id = $1 and sc.customer_id = st.id and sc.account_id = st.id)) and not exists (select 1 from frondsight.users su where su.site_id = $1 and su.account_id = st.id))`; }

export interface AccountTouch {
  id: string;
  /** When it was active. Left out when something is only being described, such as a plan that changed. */
  first?: Date; last?: Date;
  props?: Props; createdAt?: Date | null;
  /** Your server and your database are believed over a browser, where anyone can write anything. */
  trusted: boolean;
  /** Which connected database says so. An account that only ever came from one can leave with it. */
  database?: string;
  /** True when it is a user by themself, under the same id, and false when your server or your database named it as an account. An account that is there already becomes a user only when a table of people says so, or when nobody but payments has named it. */
  user?: boolean;
  /** It stood here when it was looked up. If it is gone, somebody has just brought it into another one, and what is stored with this belongs there as well. */
  there?: boolean;
}
const IS_USER = `case when $9::boolean and $8::uuid is null then a.is_user or ${BARE} else coalesce($9::boolean, a.is_user) end`;

/** Most of what arrives says when somebody was there and nothing about them. Then the statements below do without what it takes to put properties together. */
const says = (props: Props | undefined) => !!props && Object.keys(props).length > 0;

/** Gives back whether the account is new here. */
export async function touchAccount(db: Queryable, siteId: string, touch: AccountTouch): Promise<boolean> {
  const merged = "frondsight.merge_props(a.props, excluded.props, case when $4::boolean then '{}'::text[] else a.trusted_keys end)", about = says(touch.props);
  const { rows } = await db.query(
    `insert into frondsight.accounts as a (site_id, id, props, trusted_keys, created_at, first_seen_at, last_seen_at, made_by, is_user)
     values ($1, $2, $3::jsonb, case when $4::boolean then array(select jsonb_object_keys($3::jsonb)) else '{}'::text[] end, $5, $6, $7, $8, $9::boolean is true)
     on conflict (site_id, id) do update set${about ? `
       props = ${merged},
       trusted_keys = case when a.trusted_keys @> excluded.trusted_keys or cardinality(a.trusted_keys) >= 100 then a.trusted_keys else array(select distinct unnest(a.trusted_keys || excluded.trusted_keys)) end,` : ""}
       created_at = coalesce(excluded.created_at, a.created_at),
       first_seen_at = least(a.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(a.last_seen_at, excluded.last_seen_at),
       made_by = case when a.made_by = excluded.made_by then a.made_by end,
       is_user = ${IS_USER}
     where a.is_user <> (${IS_USER}) or (a.made_by is not null and a.made_by is distinct from excluded.made_by) or (excluded.created_at is not null and excluded.created_at is distinct from a.created_at)${about ? `
       or ${merged} is distinct from a.props or (not a.trusted_keys @> excluded.trusted_keys and cardinality(a.trusted_keys) < 100)` : ""}
       or (a.last_seen_at is null and excluded.last_seen_at is not null) or excluded.first_seen_at < a.first_seen_at or excluded.last_seen_at > a.last_seen_at + interval '1 minute' returning ${grown("accounts", "a", "before.id = a.id")}, a.xmax = 0 as fresh`,
    [siteId, touch.id, touch.props ?? {}, touch.trusted, touch.createdAt ?? null, touch.first ?? null, touch.last ?? touch.first ?? null, touch.database ?? null, touch.user ?? null]);
  if (touch.there && rows[0]?.fresh) throw anew();
  if (rows.length) tallyRoom(db, rows[0].grown, !touch.trusted);
  return rows[0]?.fresh === true;
}

export interface UserTouch { id: string; accountId: string | null; first: Date; last?: Date; props?: Props; /** A browser can say whose account a new person is in, and add what nobody has said about them yet. It cannot move someone to another account, or change what is there. */ trusted: boolean }

export async function touchUser(db: Queryable, siteId: string, touch: UserTouch): Promise<void> {
  const merged = "frondsight.merge_props(u.props, excluded.props, case when $7::boolean then '{}'::text[] else array(select jsonb_object_keys(u.props)) end)", about = says(touch.props);
  const { rows } = await db.query(
    `insert into frondsight.users as u (site_id, id, account_id, props, first_seen_at, last_seen_at) values ($1, $2, $3, $4, $5, $6)
     on conflict (site_id, id) do update set
       account_id = case when $7::boolean then coalesce(excluded.account_id, u.account_id) else coalesce(u.account_id, excluded.account_id) end,${about ? `
       props = ${merged},` : ""}
       first_seen_at = least(u.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(u.last_seen_at, excluded.last_seen_at)
     where ${about ? `${merged} is distinct from u.props or ` : ""}(excluded.account_id is not null and excluded.account_id is distinct from u.account_id and ($7::boolean or u.account_id is null))
       or u.last_seen_at is null or excluded.first_seen_at < u.first_seen_at or excluded.last_seen_at > u.last_seen_at + interval '1 minute'
     returning ${grown("users", "u", "before.id = u.id")}, u.account_id as account, (select o.account_id is null from frondsight.users o where o.site_id = u.site_id and o.id = u.id) as free`,
    [siteId, touch.id, touch.accountId, touch.props ?? {}, touch.first, touch.last ?? touch.first, touch.trusted]);
  if (rows.length) tallyRoom(db, rows[0].grown, !touch.trusted);
  if (rows[0]?.free && rows[0].account) await bring(db, siteId, touch.id, rows[0].account, touch.trusted);
}

/**
 * What somebody did before anybody had said which account they are in belongs to it as well, in their visits and on your server.
 * So the account is as old as that, and nobody who comes back looks new. A visit from before can hold what somebody else did
 * who signed in after them, and that is not theirs. What they paid stands under a number until then. And whoever paid in one of
 * their visits can have been taken for them. That was no more than a guess, so your own word takes such a visit back.
 */
async function bring(db: Queryable, siteId: string, userId: string, accountId: string, trusted: boolean) {
  await bringPaid(db, siteId, [userId], accountId, trusted);
  const open = trusted ? "(account_id is null or (source = 'browser' and account_id <> $3))" : "account_id is null";
  const visits = (await db.query(`update frondsight.sessions set account_id = $3 where site_id = $1 and user_id = $2 and ${trusted ? "account_id is distinct from $3" : "account_id is null"} returning id`, [siteId, userId, accountId])).rows.map(row => row.id as string);
  const { rows: [{ began, leads }] } = await db.query(
    `with moved as (update frondsight.events set account_id = $3 where site_id = $1 and id = any(array(select id from frondsight.events where site_id = $1 and user_id = $2 and ${open}
         union all select id from frondsight.events where site_id = $1 and session_id = any($4) and user_id is null and ${open})) returning name, ts, dedupe_key)
     select min(ts) filter (where name = (select signup_event from frondsight.sites where id = $1)) as began, coalesce(array_agg(substr(dedupe_key, 3)) filter (where ${OF_LEAD}), '{}') as leads from moved`, [siteId, userId, accountId, visits]);
  if (leads.length) await db.query("update frondsight.leads set account_id = $3 where site_id = $1 and id = any($2) and account_id is null", [siteId, leads, accountId]);
  await db.query("update frondsight.accounts a set first_seen_at = least(a.first_seen_at, u.first_seen_at), created_at = least(a.created_at, $4::timestamptz) from frondsight.users u where a.site_id = $1 and a.id = $3 and u.site_id = $1 and u.id = $2", [siteId, userId, accountId, began]);
  if (visits.length || began || leads.length) await attributeAccounts(db, siteId, accountId);
}
/** Every lead stands among the events too, under its own id. */
const OF_LEAD = "name = 'lead' and starts_with(dedupe_key, 'l:')";
/** Puts somebody who is in no account into this one. */
export async function settle(db: Queryable, siteId: string, userId: string, accountId: string) {
  const { rows } = await db.query(`update frondsight.users u set account_id = $3 where u.site_id = $1 and u.id = $2 and u.account_id is null returning ${grown("users", "u", "before.id = u.id")}`, [siteId, userId, accountId]);
  if (rows.length) { tallyRoom(db, rows[0].grown); await bring(db, siteId, userId, accountId, true); }
}

/** How many people one step is about, and how much of what they did it takes at once, so that a visit of one of them hardly waits. */
const STEP = { people: HELD, visits: 1_000, events: 5_000 };
/**
 * Makes an account of each user from before that was done, where people do not share accounts: with all they did, and with the
 * day they began when their signup is known. `after` is the user up to whom that is done. It gives back where it stands, and
 * null once everybody had their turn. Who has a long past takes several steps, and is in no account until the last one.
 */
export async function eachAnAccount(db: Queryable, siteId: string, after: string, gone: (ids: string[]) => Promise<(id: string) => boolean>): Promise<string | null> {
  const { rows } = await db.query(
    `select u.id, a.id is null or a.is_user or s.accounts_fixed or length(a.id) >= ${UNIQUE_FROM} as theirs from frondsight.sites s join frondsight.users u on u.site_id = s.id left join frondsight.accounts a on a.site_id = u.site_id and a.id = u.id
     where s.id = $1 and not s.own_accounts and u.account_id is null and u.id > $2 order by u.id limit ${STEP.people}`, [siteId, after]);
  if (!rows.length) return null;
  const erased = await gone(rows.map(row => row.id)), theirs = rows.filter(row => row.theirs && !erased(row.id)).map(row => row.id as string);
  // Somebody can get into an account in this very moment.
  const people = (await holdPeople(db, siteId, theirs)) ? (await db.query("select id from frondsight.users where site_id = $1 and id = any($2) and account_id is null order by id", [siteId, theirs])).rows.map(row => row.id as string) : [];
  if (people.length) {
    const { rows: made } = await db.query(
      `insert into frondsight.accounts as a (site_id, id, is_user, props, trusted_keys, first_seen_at, last_seen_at) select u.site_id, u.id, true, u.props, array(select jsonb_object_keys(u.props)), u.first_seen_at, u.last_seen_at
       from frondsight.users u where u.site_id = $1 and u.id = any($2) order by u.id on conflict do nothing returning ${sizeOf("accounts", "a")} as bytes`, [siteId, people]);
    tallyRoom(db, made.reduce((sum, row) => sum + row.bytes, 0));
    const visits = (await db.query(`update frondsight.sessions set account_id = user_id where site_id = $1 and id = any(array(select id from frondsight.sessions where site_id = $1 and user_id = any($2) and account_id is null limit ${STEP.visits})) returning id`, [siteId, people])).rows.map(row => row.id as string);
    await db.query("update frondsight.events e set account_id = s.account_id from frondsight.sessions s where s.site_id = $1 and s.id = any($2) and e.site_id = $1 and e.session_id = s.id and e.account_id is null and e.user_id is null", [siteId, visits]);
    const { rowCount } = await db.query(`update frondsight.events set account_id = user_id where site_id = $1 and id = any(array(select id from frondsight.events where site_id = $1 and user_id = any($2) and account_id is null limit ${STEP.events}))`, [siteId, people]);
    if (visits.length === STEP.visits || rowCount === STEP.events) return after;
    await bringPaid(db, siteId, people);
    await db.query(`update frondsight.leads l set account_id = e.account_id from (select account_id, substr(dedupe_key, 3) as id from frondsight.events where site_id = $1 and account_id = any($2) and ${OF_LEAD}) e where l.site_id = $1 and l.id = e.id and l.account_id is null`, [siteId, people]);
    const { rows: settled } = await db.query(`update frondsight.users u set account_id = u.id where u.site_id = $1 and u.id = any($2) and u.account_id is null returning ${grown("users", "u", "before.id = u.id")}`, [siteId, people]);
    tallyRoom(db, settled.reduce((sum, row) => sum + row.grown, 0));
    await db.query(
      `update frondsight.accounts a set created_at = least(a.created_at, b.at), first_seen_at = least(a.first_seen_at, u.first_seen_at) from frondsight.users u left join lateral (select min(e.ts) as at from frondsight.events e
         where e.site_id = $1 and e.account_id = u.id and e.name = (select signup_event from frondsight.sites where id = $1)) b on true where a.site_id = $1 and a.id = u.id and u.site_id = $1 and u.id = any($2)`, [siteId, people]);
    await attributeAccounts(db, siteId, people);
  }
  return rows.at(-1)!.id;
}

/** What happened in one batch, gathered per account and per person so that each row is written once. */
export class Touches {
  private readonly accounts = new Map<string, { first: Date; last: Date; user?: boolean }>();
  private readonly users = new Map<string, { first: Date; last: Date; accountId: string | null }>();
  /** `user` is that of `touchAccount`. */
  add(accountId: string | null, userId: string | null, at: Date, user?: boolean) {
    const wider = (seen: { first: Date; last: Date } | undefined) => ({ first: seen && seen.first < at ? seen.first : at, last: seen && seen.last > at ? seen.last : at });
    if (accountId) { const seen = this.accounts.get(accountId); this.accounts.set(accountId, { ...wider(seen), user: seen?.user === false ? false : user ?? seen?.user }); }
    if (userId) { const seen = this.users.get(userId); this.users.set(userId, { ...wider(seen), accountId: accountId ?? seen?.accountId ?? null }); }
  }
  /** Always accounts before people, and each in the order of their ids, so two batches never wait for each other in a circle. `database` and `there` are those of `touchAccount`. */
  async save(db: Queryable, siteId: string, { database, there }: { database?: string; there?: (account: string) => boolean } = {}) {
    for (const [id, touch] of [...this.accounts].sort(byId)) await touchAccount(db, siteId, { id, ...touch, trusted: true, database, there: there?.(id) });
    for (const [id, touch] of [...this.users].sort(byId)) await touchUser(db, siteId, { id, ...touch, trusted: true });
  }
}
const byId = (a: [string, unknown], b: [string, unknown]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

export const markCreated = (db: Queryable, siteId: string, accountId: string, at: Date) =>
  db.query("update frondsight.accounts set created_at = least(created_at, $3) where site_id = $1 and id = $2 and created_at is distinct from least(created_at, $3)", [siteId, accountId, at]);

/**
 * First-touch attribution. An account takes its channel from the first visit linked to it, or from a lead before that visit
 * which says itself where it came from, such as a phone call. Only what came before the account was created counts, or within
 * a day after. Without that rule, an old customer who signs in would look like a new "Direct" one. `named` is for a payment or
 * a lead that says itself which visit it came from. Then the visits count too where nobody has said when the account began.
 *
 * Without consent we know a browser for one day. So when somebody came over an ad in the morning and signs up in the afternoon,
 * the account takes the first visit of that day under the same id ("day"). That visit stays nobody's, because several people in
 * one office can share an id. As soon as somebody else signed in under it that day, only the visit of the account itself counts.
 *
 * It also takes along what `BROUGHT` names, from the first visit there is, also when your own server or database said where it
 * came from. Without `accounts` it is about every account that has no source yet, and about the new ones. Older ones are looked
 * after by the chore in lib/chores/arrivals.ts.
 */
export async function attributeAccounts(db: Queryable, siteId: string, accounts?: string | string[], { named = false }: { named?: boolean } = {}) {
  const open = "(x.created_at is not null or $3) and ($2::text[] is null or x.id = any($2)) and (x.channel is null or (x.device is null and ($2 is not null or x.created_at > now() - interval '2 days')))", soon = "coalesce(x.created_at + interval '1 day', 'infinity')";
  const ids = accounts === undefined ? null : [accounts].flat();
  // Whoever comes back has had a source for long, and that is seen quickly.
  if (ids && !(await db.query(`select 1 from frondsight.accounts x where x.site_id = $1 and ${open} limit 1`, [siteId, ids, named])).rows.length) return;
  const list = (names: readonly string[], row: string) => names.map(name => `${row}.${name}`).join(", "), visit = `${visitOrigin.map(({ name, value }) => `${value} as ${name}`).join(", ")}, ${list(BROUGHT, "s")}`, first = "order by account_id, at, told_by desc";
  await db.query(
    `with own as materialized (
       select s.account_id, s.started_at as at, 'visit' as told_by, ${visit}, s.id as visit, s.visitor_id, s.user_id
       from frondsight.sessions s join frondsight.accounts x on x.site_id = s.site_id and x.id = s.account_id where s.site_id = $1 and ${open} and s.started_at <= ${soon}
       union all
       select l.account_id, l.at, 'lead', ${list(ORIGIN, "l")}, ${list(BROUGHT, "s")}, s.id, s.visitor_id, s.user_id
       from frondsight.leads l join frondsight.accounts x on x.site_id = l.site_id and x.id = l.account_id left join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id and (s.account_id is null or s.account_id = l.account_id)
       where l.site_id = $1 and l.channel is not null and ${open} and l.at <= ${soon}
     ), seen as materialized (
       select account_id, at, told_by, ${[...ORIGIN, ...BROUGHT].join(", ")} from own
       union all
       select o.account_id, s.started_at, 'day', ${visit} from own o cross join lateral (select * from frondsight.sessions d where d.site_id = $1 and d.visitor_id = o.visitor_id order by d.started_at limit 1) s
       where o.visitor_id not like 'p%' and s.id <> o.visit and not exists (select 1 from frondsight.sessions e where e.site_id = $1 and e.visitor_id = o.visitor_id
         and coalesce(e.account_id, e.user_id) is not null and (e.account_id = o.account_id) is not true and (e.user_id = o.user_id) is not true)
     ), told as (select distinct on (account_id) * from seen ${first}), came as (select distinct on (account_id) * from seen where device is not null ${first})
     update frondsight.accounts a set ${ORIGIN.map(name => `${name} = case when a.channel is null then t.${name} else a.${name} end`).join(", ")}, attributed_by = case when a.channel is null then t.told_by else a.attributed_by end,
       ${BROUGHT.map(name => `${name} = case when a.device is null then c.${name} else a.${name} end`).join(", ")}
     from told t left join came c on c.account_id = t.account_id
     where a.site_id = $1 and a.id = t.account_id and (a.channel is null or (a.device is null and c.device is not null))`, [siteId, ids, named]);
}

/** For accounts whose credit for the day may no longer hold. Somebody had said which visit was theirs, or they would have none. */
export async function creditAnew(db: Queryable, siteId: string, accounts: string[]) {
  const { rows } = await db.query(`update frondsight.accounts set ${NO_SOURCE} where site_id = $1 and id = any($2) and attributed_by = 'day' returning id`, [siteId, accounts]);
  if (rows.length) await attributeAccounts(db, siteId, rows.map(row => row.id), { named: true });
}

/** For an account that began today and just got visits which are older than its first one. All that it did is still here, so its source can be looked for anew. */
export async function creditFirst(db: Queryable, siteId: string, account: string, now: Date) {
  const { rowCount } = await db.query(`update frondsight.accounts set ${NO_SOURCE} where site_id = $1 and id = $2 and attributed_by = 'visit' and created_at > $3::timestamptz - interval '1 day'`, [siteId, account, now]);
  if (rowCount) await attributeAccounts(db, siteId, account);
}

const SOURCE = [...ORIGIN, "attributed_by", ...BROUGHT] as const;
export type Source = Record<(typeof SOURCE)[number], string | null> & { began: Date | null };
/** Where an account came from, for when all that is its own goes to another one. */
export const sourceOf = async (db: Queryable, siteId: string, accountId: string): Promise<Source | null> =>
  (await db.query(`select ${SOURCE.join(", ")}, coalesce(created_at, first_seen_at) as began from frondsight.accounts where site_id = $1 and id = $2 and channel is not null`, [siteId, accountId])).rows[0] ?? null;
/**
 * The account that has everything of the other one by now looks for its source among the visits of both. When they tell nothing,
 * such as after they were deleted, it takes over what the other one knew. An account that is older than that began without it.
 */
export async function inherit(db: Queryable, siteId: string, accountId: string, source: Source | null) {
  await attributeAccounts(db, siteId, accountId, { named: !!source });
  if (source) await db.query(
    `update frondsight.accounts set (${SOURCE.join(", ")}) = (${SOURCE.map((_, i) => `$${i + 4}`).join(", ")})
     where site_id = $1 and id = $2 and channel is null and (created_at is null or $3::timestamptz is null or created_at > $3::timestamptz - interval '1 day')`, [siteId, accountId, source.began, ...SOURCE.map(name => source[name])]);
}
