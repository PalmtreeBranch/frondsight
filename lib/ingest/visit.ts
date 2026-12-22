import type { Queryable } from "../core/db.ts";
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
  await db.query(
    `update frondsight.events set user_id = coalesce(user_id, $2), account_id = coalesce(account_id, $3)
     where site_id = $1 and ${lasting ? "visitor_id" : "session_id"} = $4 and ((account_id is null and $3::text is not null) or (user_id is null and $2::text is not null and (account_id is null or account_id = $3)))`, [siteId, userId, accountId, owner]);
  await db.query(
    `update frondsight.sessions set user_id = coalesce(user_id, $2), account_id = coalesce(account_id, $3)
     where site_id = $1 and ${lasting ? "visitor_id" : "id"} = $4 and ((account_id is null and $3::text is not null) or (user_id is null and $2::text is not null and (account_id is null or account_id = $3)))`, [siteId, userId, accountId, owner]);
}

export async function visitOf(db: Queryable, siteId: string, key: string): Promise<{ sessionId: string; visitorId: string; accountId: string | null } | null> {
  const [view] = (await db.query(
    "select s.id, s.visitor_id, s.account_id from frondsight.events e join frondsight.sessions s on s.id = e.session_id where e.site_id = $1 and e.dedupe_key = $2", [siteId, `b:${key}`])).rows;
  return view ? { sessionId: view.id, visitorId: view.visitor_id, accountId: view.account_id } : null;
}

/** Credits an account with the visit that led to it. The visit keeps its owner when it already has one. */
export async function linkVisit(db: Queryable, siteId: string, key: string, accountId: string, userId: string | null = null) {
  const visit = await visitOf(db, siteId, key);
  if (!visit || (visit.accountId && visit.accountId !== accountId)) return;
  await claimVisits(db, siteId, visit, userId, accountId);
  await attributeAccounts(db, siteId, accountId);
}
