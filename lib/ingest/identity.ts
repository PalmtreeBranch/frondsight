import { createHmac, randomBytes } from "node:crypto";
import { sql, type Queryable } from "../core/db.ts";
import { grown, tallyRoom } from "../usage/meter.ts";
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

export interface AccountTouch {
  id: string;
  /** When it was active. Left out when something is only being described, such as a plan that changed. */
  first?: Date; last?: Date;
  props?: Props; createdAt?: Date | null;
  /** Your server and your database are believed over a browser, where anyone can write anything. */
  trusted: boolean;
  /** Which connected database says so. An account that only ever came from one can leave with it. */
  database?: string;
}

export async function touchAccount(db: Queryable, siteId: string, touch: AccountTouch): Promise<void> {
  const { rows } = await db.query(
    `insert into frondsight.accounts as a (site_id, id, props, trusted_keys, created_at, first_seen_at, last_seen_at, made_by)
     values ($1, $2, $3::jsonb, case when $4::boolean then array(select jsonb_object_keys($3::jsonb)) else '{}'::text[] end, $5, $6, $7, $8)
     on conflict (site_id, id) do update set
       props = frondsight.merge_props(a.props, excluded.props, case when $4::boolean then '{}'::text[] else a.trusted_keys end),
       trusted_keys = case when a.trusted_keys @> excluded.trusted_keys or cardinality(a.trusted_keys) >= 100 then a.trusted_keys else array(select distinct unnest(a.trusted_keys || excluded.trusted_keys)) end,
       created_at = coalesce(excluded.created_at, a.created_at),
       first_seen_at = least(a.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(a.last_seen_at, excluded.last_seen_at),
       made_by = case when a.made_by = excluded.made_by then a.made_by end
     where (a.made_by is not null and a.made_by is distinct from excluded.made_by) or frondsight.merge_props(a.props, excluded.props, case when $4::boolean then '{}'::text[] else a.trusted_keys end) is distinct from a.props
       or (not a.trusted_keys @> excluded.trusted_keys and cardinality(a.trusted_keys) < 100) or (excluded.created_at is not null and excluded.created_at is distinct from a.created_at)
       or (a.last_seen_at is null and excluded.last_seen_at is not null) or excluded.first_seen_at < a.first_seen_at or excluded.last_seen_at > a.last_seen_at + interval '1 minute' returning ${grown("accounts", "a", "before.id = a.id")}`,
    [siteId, touch.id, touch.props ?? {}, touch.trusted, touch.createdAt ?? null, touch.first ?? null, touch.last ?? touch.first ?? null, touch.database ?? null]);
  if (rows.length) tallyRoom(db, rows[0].grown, !touch.trusted);
}

export interface UserTouch { id: string; accountId: string | null; first: Date; last?: Date; props?: Props; /** A browser can say whose account a new person is in. It cannot move someone to another one. */ trusted: boolean }

export async function touchUser(db: Queryable, siteId: string, touch: UserTouch): Promise<void> {
  const { rows } = await db.query(
    `insert into frondsight.users as u (site_id, id, account_id, props, first_seen_at, last_seen_at) values ($1, $2, $3, $4, $5, $6)
     on conflict (site_id, id) do update set
       account_id = case when $7::boolean then coalesce(excluded.account_id, u.account_id) else coalesce(u.account_id, excluded.account_id) end,
       props = frondsight.merge_props(u.props, excluded.props, '{}'),
       first_seen_at = least(u.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(u.last_seen_at, excluded.last_seen_at)
     where not u.props @> excluded.props or (excluded.account_id is not null and excluded.account_id is distinct from u.account_id and ($7::boolean or u.account_id is null))
       or excluded.first_seen_at < u.first_seen_at or excluded.last_seen_at > u.last_seen_at + interval '1 minute' returning ${grown("users", "u", "before.id = u.id")}`,
    [siteId, touch.id, touch.accountId, touch.props ?? {}, touch.first, touch.last ?? touch.first, touch.trusted]);
  if (rows.length) tallyRoom(db, rows[0].grown, !touch.trusted);
}

/** What happened in one batch, gathered per account and per person so that each row is written once. */
export class Touches {
  private readonly accounts = new Map<string, { first: Date; last: Date }>();
  private readonly users = new Map<string, { first: Date; last: Date; accountId: string | null }>();
  add(accountId: string | null, userId: string | null, at: Date) {
    const wider = (seen: { first: Date; last: Date } | undefined) => ({ first: seen && seen.first < at ? seen.first : at, last: seen && seen.last > at ? seen.last : at });
    if (accountId) this.accounts.set(accountId, wider(this.accounts.get(accountId)));
    if (userId) { const seen = this.users.get(userId); this.users.set(userId, { ...wider(seen), accountId: accountId ?? seen?.accountId ?? null }); }
  }
  /** Always accounts before people, and each in the order of their ids, so two batches never wait for each other in a circle. */
  async save(db: Queryable, siteId: string, database?: string) {
    for (const [id, { first, last }] of [...this.accounts].sort(byId)) await touchAccount(db, siteId, { id, first, last, trusted: true, database });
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
     where a.site_id = $1 and a.id = t.account_id and (a.channel is null or (a.device is null and c.device is not null))`, [siteId, accounts === undefined ? null : [accounts].flat(), named]);
}

/** For accounts whose credit for the day may no longer hold. Somebody had said which visit was theirs, or they would have none. */
export async function creditAnew(db: Queryable, siteId: string, accounts: string[]) {
  const { rows } = await db.query(`update frondsight.accounts set ${NO_SOURCE} where site_id = $1 and id = any($2) and attributed_by = 'day' returning id`, [siteId, accounts]);
  if (rows.length) await attributeAccounts(db, siteId, rows.map(row => row.id), { named: true });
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
