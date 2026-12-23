import type { Queryable } from "../core/db.ts";
import { comeForward } from "../payments/owner.ts";
import { attributeAccounts } from "./identity.ts";

/** The tracker names every page view, as window.frondsight.visit. Whoever holds the name can say whose visit it was. */
const VISIT = /^fs_visit_([A-Za-z0-9-]{8,40})$/;
export const visitKey = (value: unknown): string | null => (typeof value === "string" ? VISIT.exec(value.trim())?.[1] ?? null : null);

/**
 * What the same person did before signing in belongs to them. A daily id can be shared by two people on one network, so
 * only this visit is linked. An id that the person agreed to keep links every visit.
 */
export async function claimVisits(db: Queryable, siteId: string, visit: { sessionId: string; visitorId: string }, userId: string | null, accountId: string | null) {
  const lasting = visit.visitorId.startsWith("p"), owner = lasting ? visit.visitorId : visit.sessionId;
  for (const [table, visitColumn] of [["events", "session_id"], ["leads", "session_id"], ["sessions", "id"]]) await db.query(
    `update frondsight.${table} set user_id = coalesce(user_id, $2), account_id = coalesce(account_id, $3)
     where site_id = $1 and ${lasting ? "visitor_id" : visitColumn} = $4 and ((account_id is null and $3::text is not null) or (user_id is null and $2::text is not null and (account_id is null or account_id = $3)))`, [siteId, userId, accountId, owner]);
}

export interface Visit { sessionId: string; visitorId: string; accountId: string | null; userId: string | null; /** The page that was open. */ path?: string | null }
const VISIT_COLUMNS = `s.id as "sessionId", s.visitor_id as "visitorId", s.account_id as "accountId", s.user_id as "userId"`;

export const visitOf = async (db: Queryable, siteId: string, key: string): Promise<Visit | null> => (await db.query(
  `select ${VISIT_COLUMNS}, e.path from frondsight.events e join frondsight.sessions s on s.site_id = e.site_id and s.id = e.session_id where e.site_id = $1 and e.dedupe_key = $2`, [siteId, `b:${key}`])).rows[0] ?? null;
/** The same visit later on, when somebody may have been found to be behind it. */
export const visitNow = async (db: Queryable, siteId: string, sessionId: string): Promise<Visit | null> => (await db.query(`select ${VISIT_COLUMNS} from frondsight.sessions s where s.site_id = $1 and s.id = $2`, [siteId, sessionId])).rows[0] ?? null;

/** Credits an account with the visit that led to it. The visit keeps its owner when it already has one, unless that was only the number of whoever paid in it. */
export async function linkVisit(db: Queryable, siteId: string, key: string, accountId: string, userId: string | null = null) {
  const visit = await visitOf(db, siteId, key);
  if (!visit || (visit.accountId && visit.accountId !== accountId && !(await comeForward(db, siteId, visit, accountId, true)))) return;
  await claimVisits(db, siteId, visit, userId, accountId);
  await attributeAccounts(db, siteId, accountId);
}
