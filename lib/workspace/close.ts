import { cancelPlan, closeCheckout, endSubscription } from "../billing/billing.ts";
import { CLOSE_DAYS } from "../billing/plans.ts";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { forgetSite } from "../core/sites.ts";
import { forgetStanding } from "./standing.ts";

/**
 * Closing and deleting on a hosted install. What is closed is gone for everybody at once, and its data a few days later, so
 * that a click too much can be taken back. Stub: care writes to the admins, and deletes in steps that hold nobody up.
 */

const LATER = `now() + ${CLOSE_DAYS} * interval '1 day'`;
/** A read that is running, from a database or from Stripe, notices that something changed and stops at its next page. */
async function stopReads(db: Queryable, sites: string[]) {
  await db.query("update frondsight.sources set version = version + 1 where site_id = any($1)", [sites]);
  await db.query("update frondsight.stripe_connections set connected_at = greatest(date_trunc('milliseconds', now()), connected_at + interval '1 millisecond') where site_id = any($1)", [sites]);
}

/** Somebody deletes a workspace. `by` is their address. A plan ends with what is paid. */
export async function closeWorkspace(workspaceId: string, _by?: string): Promise<void> {
  if (!isUuid(workspaceId) || !(await one("select 1 from frondsight.workspaces where id = $1 and closed_at is null", [workspaceId]))) throw new Error("This workspace no longer exists.");
  await closeCheckout(workspaceId);
  await cancelPlan(workspaceId);
  const sites = await tx(async db => {
    await db.query(`update frondsight.workspaces set closed_at = now(), delete_after = ${LATER} where id = $1 and closed_at is null`, [workspaceId]);
    const ids = (await db.query("select id from frondsight.sites where workspace_id = $1", [workspaceId])).rows.map(row => row.id as string);
    await stopReads(db, ids);
    return ids;
  });
  sites.forEach(forgetSite); forgetStanding(workspaceId);
}

/** The operator brings one back, as long as nothing of it is gone. When its plan is over, its time starts anew. */
export async function reopenWorkspace(workspaceId: string): Promise<void> {
  const [open] = isUuid(workspaceId) ? await sql("update frondsight.workspaces set closed_at = null, delete_after = null, ended_at = null where id = $1 and delete_after > now() returning id", [workspaceId]) : [];
  if (!open) throw new Error("There is no closed workspace with this id that can still be opened. Once its day has come, a part of its data may be gone.");
  for (const { id } of await sql("select id from frondsight.sites where workspace_id = $1", [workspaceId])) forgetSite(id);
  forgetStanding(workspaceId);
}

export async function closeSite(siteId: string, _by?: string): Promise<void> {
  const closed = await tx(async db => {
    const { rows } = await db.query(`update frondsight.sites set closed_at = now(), delete_after = ${LATER} where id = $1 and closed_at is null returning id`, [siteId]);
    await stopReads(db, rows.map(row => row.id));
    return rows.length;
  });
  if (!closed) throw new Error("This site no longer exists.");
  forgetSite(siteId);
}
export async function reopenSite(siteId: string): Promise<void> {
  const [open] = await sql("update frondsight.sites set closed_at = null, delete_after = null where id = $1 and delete_after > now() returning id", [siteId]);
  if (!open) throw new Error("There is no closed site with this id that can still be opened. Once its day has come, a part of its data may be gone.");
  forgetSite(siteId);
}

/** What was deleted is noted, so it can be deleted again after a backup was put back. */
const NOTED = "on conflict (kind, id) do update set at = now()";
const dropSites = (db: Queryable, which: string, values: unknown[]) => db.query(`with gone as (delete from frondsight.sites where ${which} returning id) insert into frondsight.removed (kind, id) select 'site', id from gone ${NOTED}`, values);

/** Deletes what is closed and past its date, for at most `limit` milliseconds. */
export async function removeClosed(now: Date, limit = Infinity): Promise<void> {
  const end = Date.now() + limit;
  for (const { id } of await sql("select id from frondsight.sites where delete_after <= $1", [now])) {
    if (Date.now() > end) return;
    await tx(db => dropSites(db, "id = $1 and delete_after <= $2", [id, now]));
  }
  for (const { id } of await sql("select id from frondsight.workspaces where delete_after <= $1", [now])) {
    if (Date.now() > end) return;
    // Nothing is deleted while this fails, or somebody would go on paying for nothing.
    await endSubscription(id);
    await tx(async db => {
      if (!(await db.query("select 1 from frondsight.workspaces where id = $1 and delete_after <= $2 for update", [id, now])).rows.length) return;
      await dropSites(db, "workspace_id = $1", [id]);
      await db.query("update frondsight.agreements set workspace_deleted_at = now() where workspace_id = $1", [id]);
      await db.query(`insert into frondsight.removed (kind, id) values ('workspace', $1) ${NOTED}`, [id]);
      await db.query("delete from frondsight.workspaces where id = $1", [id]);
    });
  }
}
