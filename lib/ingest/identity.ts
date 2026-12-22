import { createHmac, randomBytes } from "node:crypto";
import { sql, type Queryable } from "../core/db.ts";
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
  if (salts.size > 4) salts.clear();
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
  id: string; ts: Date; props?: Props; createdAt?: Date | null; seen?: boolean;
}

export async function touchAccount(db: Queryable, siteId: string, touch: AccountTouch) {
  const seen = touch.seen === false ? null : touch.ts;
  await db.query(
    `insert into frondsight.accounts as a (site_id, id, props, created_at, first_seen_at, last_seen_at) values ($1, $2, $3, $4, $5, $5)
     on conflict (site_id, id) do update set
       props = a.props || excluded.props,
       created_at = coalesce(excluded.created_at, a.created_at),
       first_seen_at = least(a.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(a.last_seen_at, excluded.last_seen_at)
     where excluded.props <> '{}' or excluded.created_at is not null or a.last_seen_at is null
       or excluded.first_seen_at < a.first_seen_at or excluded.last_seen_at > a.last_seen_at + interval '1 minute'`,
    [siteId, touch.id, touch.props ?? {}, touch.createdAt ?? null, seen]);
}

export async function touchUser(db: Queryable, siteId: string, id: string, accountId: string | null, ts: Date, props: Props = {}) {
  await db.query(
    `insert into frondsight.users as u (site_id, id, account_id, props, first_seen_at, last_seen_at) values ($1, $2, $3, $4, $5, $5)
     on conflict (site_id, id) do update set
       account_id = coalesce(excluded.account_id, u.account_id),
       props = u.props || excluded.props,
       first_seen_at = least(u.first_seen_at, excluded.first_seen_at),
       last_seen_at = greatest(u.last_seen_at, excluded.last_seen_at)
     where excluded.props <> '{}' or excluded.account_id is distinct from u.account_id
       or excluded.first_seen_at < u.first_seen_at or excluded.last_seen_at > u.last_seen_at + interval '1 minute'`,
    [siteId, id, accountId, props, ts]);
}

/**
 * First-touch attribution. An account takes its channel from the first visit linked to it, and only when that visit falls
 * within a day of the account being created. Without that rule, an old customer who signs in would look like a new "Direct" one.
 */
export async function attributeAccounts(db: Queryable, siteId: string, accountId?: string) {
  await db.query(
    `update frondsight.accounts a set channel = s.channel, referrer_host = s.referrer_host, utm_source = s.utm_source, utm_medium = s.utm_medium,
       utm_campaign = s.utm_campaign, landing_path = s.entry_path, attributed_by = 'visit'
     from (
       select distinct on (s.account_id) s.* from frondsight.sessions s join frondsight.accounts x on x.site_id = s.site_id and x.id = s.account_id
       where s.site_id = $1 and x.channel is null and x.created_at is not null and ($2::text is null or x.id = $2)
         and s.started_at between x.created_at - interval '1 day' and x.created_at + interval '1 day'
       order by s.account_id, s.started_at
     ) s
     where a.site_id = $1 and a.id = s.account_id and a.channel is null`, [siteId, accountId ?? null]);
}
