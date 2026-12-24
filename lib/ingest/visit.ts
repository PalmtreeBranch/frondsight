import type { Queryable } from "../core/db.ts";
import { tallyRoom } from "../usage/meter.ts";
import { attributeAccounts, creditAnew } from "./identity.ts";
import { CLICK_IDS } from "./names.ts";

/** The tracker names every page view, as window.frondsight.visit. Whoever holds the name can say whose visit it was. */
const VISIT = /^fs_visit_([A-Za-z0-9-]{8,40})$/;
export const visitKey = (value: unknown): string | null => (typeof value === "string" ? VISIT.exec(value.trim())?.[1] ?? null : null);

/**
 * What the same person did before signing in belongs to them. A daily id can be shared by two people on one network, so
 * only this visit is linked. An id that the person agreed to keep links every visit, and so does that of an app. What somebody
 * else did who was signed in stays theirs, also when nobody has said yet which account they are in.
 */
export async function claimVisits(db: Queryable, siteId: string, visit: { sessionId: string; visitorId: string }, userId: string | null, accountId: string | null) {
  // The id that an app gives without a yes ends with the app, but it is that of one phone.
  const lasting = /^[pa]/.test(visit.visitorId), values = [siteId, userId, accountId, lasting ? visit.visitorId : visit.sessionId];
  const claim = (table: string, visitColumn: string) => `update frondsight.${table} set user_id = coalesce(user_id, $2), account_id = coalesce(account_id, $3)
     where site_id = $1 and ${lasting ? "visitor_id" : visitColumn} = $4 and (user_id is null or $2::text is null or user_id = $2) and ((account_id is null and $3::text is not null) or (user_id is null and $2::text is not null and (account_id is null or account_id = $3)))`;
  for (const table of ["events", "leads"]) await db.query(claim(table, "session_id"), values);
  if (lasting) { await db.query(claim("sessions", "id"), values); return; }
  // An account may have the credit for the day under this id. It loses that to somebody else who signs in under it, and gets the visit of the day itself once that turns out to be its own.
  const { rows } = await db.query(
    `with claimed as (${claim("sessions", "id")} returning 1)
     select distinct a.id from frondsight.sessions o join frondsight.accounts a on a.site_id = o.site_id and a.id = o.account_id and a.attributed_by = 'day'
     where o.site_id = $1 and o.visitor_id = $5 and ((o.account_id is distinct from $3 and (o.user_id = $2) is not true) or exists (select 1 from claimed))`, [...values, visit.visitorId]);
  if (rows.length) await creditAnew(db, siteId, rows.map(row => row.id));
}

export interface Visit { sessionId: string; visitorId: string; accountId: string | null; userId: string | null; /** The page that was open. */ path?: string | null; country?: string | null; device?: string | null; hostname?: string | null }
const VISIT_COLUMNS = `s.id as "sessionId", s.visitor_id as "visitorId", s.account_id as "accountId", s.user_id as "userId", s.country, s.device, s.hostname`;

/** Whether a visit belongs to another account, or to somebody else of whom nobody has said yet which account they are in. */
export const isTaken = (visit: Pick<Visit, "accountId" | "userId">, accountId: string | null, userId: string | null | undefined) => (visit.accountId ? visit.accountId !== accountId : !!(userId && visit.userId && visit.userId !== userId));

/** The visits with these keys, as far as they are here. */
export async function visitsOf(db: Queryable, siteId: string, keys: string[]): Promise<Map<string, Visit>> {
  const { rows } = keys.length ? await db.query(`select e.dedupe_key as key, ${VISIT_COLUMNS}, e.path from frondsight.events e join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id where e.site_id = $1 and e.dedupe_key = any($2)`, [siteId, keys.map(key => `b:${key}`)]) : { rows: [] };
  return new Map(rows.map(({ key, ...visit }) => [key.slice(2), visit]));
}
export const visitOf = async (db: Queryable, siteId: string, key: string): Promise<Visit | null> => (await visitsOf(db, siteId, [key])).get(key) ?? null;
/** The same visit later on, when somebody may have been found to be behind it. */
export const visitNow = async (db: Queryable, siteId: string, sessionId: string): Promise<Visit | null> => (await db.query(`select ${VISIT_COLUMNS} from frondsight.sessions s where s.site_id = $1 and s.id = $2`, [siteId, sessionId])).rows[0] ?? null;

/** The ids of clicks on ads that a message brings, or null. They end in a file for the ad platform, so they have to look like one. */
export function clickIdsOf(sent: unknown): string | null {
  const given = (sent && typeof sent === "object" ? sent : {}) as Record<string, unknown>, ids = CLICK_IDS.flatMap(name => (typeof given[name] === "string" && /^[A-Za-z0-9][\w-]{9,499}$/.test(given[name]) ? [[name, given[name]]] : []));
  return ids.length ? JSON.stringify(Object.fromEntries(ids)) : null;
}
/** Keeps them with the visit. Of two clicks on ads of one platform the last one counts. */
export async function keepClicks(db: Queryable, siteId: string, sessionId: string, ids: string) {
  const { rowCount } = await db.query("update frondsight.sessions set click_ids = coalesce(click_ids, '{}') || $3::jsonb where site_id = $1 and id = $2 and not coalesce(click_ids @> $3::jsonb, false)", [siteId, sessionId, ids]);
  if (rowCount) tallyRoom(db, ids.length, true);
}

/** Puts a visit into the one that it goes on with. */
export async function goOn(db: Queryable, siteId: string, id: string, into: string) {
  await db.query(`update frondsight.sessions s set last_at = greatest(s.last_at, v.last_at), pageviews = s.pageviews + v.pageviews, custom_events = s.custom_events + v.custom_events, exit_path = v.exit_path
    from frondsight.sessions v where s.site_id = $1 and s.id = $3 and v.site_id = $1 and v.id = $2`, [siteId, id, into]);
  await db.query("update frondsight.events e set session_id = s.id, visitor_id = s.visitor_id, channel = s.channel from frondsight.sessions s where e.site_id = $1 and e.session_id = $2 and s.site_id = $1 and s.id = $3", [siteId, id, into]);
  await db.query("update frondsight.leads l set session_id = s.id, visitor_id = s.visitor_id from frondsight.sessions s where l.site_id = $1 and l.session_id = $2 and s.site_id = $1 and s.id = $3", [siteId, id, into]);
  await db.query("delete from frondsight.sessions where site_id = $1 and id = $2", [siteId, id]);
}

/** Credits an account with the visit that led to it. The visit keeps its owner when it already has one. `named` is for a payment, which says so itself. */
export async function linkVisit(db: Queryable, siteId: string, key: string, accountId: string, userId: string | null = null, named = false) {
  const visit = await visitOf(db, siteId, key);
  if (!visit || isTaken(visit, accountId, userId)) return;
  await claimVisits(db, siteId, visit, userId, accountId);
  await attributeAccounts(db, siteId, accountId, { named });
}
