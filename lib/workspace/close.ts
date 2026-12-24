import { dropMornings } from "../alerts/forget.ts";
import { endSearch } from "../search/connection.ts";
import { outOfLists } from "../auth/rights.ts";
import { cancelPlan, closeCheckout, endSubscription } from "../billing/billing.ts";
import { CLOSE_DAYS, WARN_DAYS } from "../billing/plans.ts";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { withLease } from "../core/lease.ts";
import { forgetSite } from "../core/sites.ts";
import { printable, tellOperator } from "../operator-notes.ts";
import { billingReady } from "../operator.ts";
import { goneNote, tellGone, writeToAdmins } from "./notices.ts";
import { forgetStanding, standingOf, WORKSPACE, type WorkspaceRow } from "./standing.ts";

/**
 * Closing and deleting on a hosted install. What is closed is gone for everybody at once, and its data a few days later, so
 * that a click too much can be taken back. Deleting goes in steps that hold nobody up, and every one of them can be repeated.
 */

export const DAY = 86_400_000;
export const later = (at: Date, days: number) => new Date(at.getTime() + days * DAY);
/** The end that a message is about, by its day in UTC. */
export const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const GONE = "This workspace no longer exists.", CHANGING = "The plan of this workspace is being changed right now. Wait a moment, then try again.";
/** An open payment. Without a plan there is none. */
export const owes = (row: WorkspaceRow) => ["past_due", "unpaid", "paused"].includes(row.status);

export const openWorkspace = async (id: string): Promise<WorkspaceRow | undefined> => (isUuid(id) ? one<WorkspaceRow>(`${WORKSPACE} where w.id = $1 and w.closed_at is null`, [id]) : undefined);

/** A read that is running, from a database or from Stripe, notices that something changed and stops at its next page. */
async function stopReads(db: Queryable, sites: string[]) {
  await db.query("update frondsight.sources set version = version + 1 where site_id = any($1)", [sites]);
  for (const table of ["stripe_connections", "payment_connections"]) await db.query(`update frondsight.${table} set connected_at = greatest(date_trunc('milliseconds', now()), connected_at + interval '1 millisecond') where site_id = any($1)`, [sites]);
}

/**
 * Closes a workspace, unless `fine` finds something against it. Nobody can begin to buy a plan in the meantime, so nobody pays
 * for one that is closed. Undefined when somebody does change the plan right now.
 */
async function shut(id: string, closed: Date, gone: Date, fine: (row: WorkspaceRow) => boolean): Promise<boolean | undefined> {
  const sites = await withLease(`billing:${id}`, () => tx(async db => {
    // First the lock and then the look, or something that is being stored at this moment would not be seen.
    await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [id]);
    const [row] = (await db.query(`${WORKSPACE} where w.id = $1 and w.closed_at is null`, [id])).rows;
    if (!row || !fine(row)) return null;
    await db.query("update frondsight.workspaces set closed_at = $2, delete_after = $3 where id = $1", [id, closed, gone]);
    const ids = (await db.query("select id from frondsight.sites where workspace_id = $1", [id])).rows.map(site => site.id as string);
    await stopReads(db, ids);
    return ids;
  }));
  sites?.forEach(forgetSite); forgetStanding(id);
  return sites === undefined ? undefined : !!sites;
}
/** By now it is closed, whatever becomes of the message. */
const say = (id: string, facts: Record<string, string | undefined>) => writeToAdmins(id, "closing", Object.fromEntries(Object.entries(facts).filter(([, fact]) => fact)) as Record<string, string>).catch(error => console.error(`[frondsight] "closing" for workspace ${id} was not sent:`, error instanceof Error ? error.message : error));

/** Somebody deletes a workspace. `by` is their address, and without one it was the operator. A plan ends with what is paid, and with an open payment at once. */
export async function closeWorkspace(workspaceId: string, by?: string): Promise<void> {
  const before = await openWorkspace(workspaceId);
  if (!before) throw new Error(GONE);
  await closeCheckout(workspaceId);
  await cancelPlan(workspaceId);
  const now = await openWorkspace(workspaceId);
  if (now && owes(now)) await endSubscription(workspaceId);
  const at = new Date(), until = later(at, CLOSE_DAYS), closed = await shut(workspaceId, at, until, row => row.checkout_id === now?.checkout_id);
  if (closed === undefined || (!closed && (await openWorkspace(workspaceId)))) throw new Error(CHANGING);
  if (!closed) throw new Error(GONE);
  await say(workspaceId, { by, until: until.toISOString(), plan: owes(before) || ["active", "trialing"].includes(before.status) ? "yes" : undefined });
}

/** A minute early, because the clocks of two machines are never quite the same. */
const STILL = "delete_after > now() + interval '1 minute'";
/** The operator brings one back, as long as nothing of it is gone. When its plan is over, its time starts anew. */
export async function reopenWorkspace(workspaceId: string): Promise<void> {
  const [open] = isUuid(workspaceId) ? await sql(`update frondsight.workspaces set closed_at = null, delete_after = null, ended_at = null where id = $1 and ${STILL} returning id`, [workspaceId]) : [];
  if (!open) throw new Error("There is no closed workspace with this id that can still be opened. Once its day has come, a part of its data may be gone.");
  for (const { id } of await sql("select id from frondsight.sites where workspace_id = $1", [workspaceId])) forgetSite(id);
  forgetStanding(workspaceId);
}

export async function closeSite(siteId: string, by?: string): Promise<void> {
  const site = await tx(async db => {
    const [site] = (await db.query("update frondsight.sites set closed_at = now(), delete_after = now() + $2::int * interval '1 day' where id = $1 and closed_at is null returning id, name, workspace_id, delete_after", [siteId, CLOSE_DAYS])).rows;
    if (site) await stopReads(db, [site.id]);
    return site;
  });
  if (!site) throw new Error("This site no longer exists.");
  forgetSite(siteId);
  await say(site.workspace_id, { by, site: site.name, until: site.delete_after.toISOString() });
}
export async function reopenSite(siteId: string): Promise<void> {
  const [open] = await sql(`update frondsight.sites set closed_at = null, delete_after = null where id = $1 and ${STILL} returning id`, [siteId]);
  if (!open) throw new Error("There is no closed site with this id that can still be opened. Once its day has come, a part of its data may be gone.");
  forgetSite(siteId);
}

/** Whether the data of a workspace has been kept long enough by now, or that and so many days more. An end that is new, or not written down yet, is always too young for that. */
export const isOver = (row: WorkspaceRow, now: Date, more = 0) => { const at = standingOf(row, row, billingReady(), now).deletesAt; return !!at && later(at, more) <= now; };
/**
 * Closes a workspace whose time is over, to be deleted at once. Its admins must have been told of this very end long enough
 * ago, and Stripe is asked once more whether somebody has paid after all.
 */
export async function closeOver(workspaceId: string, now: Date): Promise<void> {
  const row = await openWorkspace(workspaceId);
  if (!row || !isOver(row, now)) return;
  if (!(await one("select 1 from frondsight.notices where workspace_id = $1 and kind = 'deleting' and period = $2 and sent_at <= $3", [workspaceId, dayOf(row.ended_at!), later(now, -WARN_DAYS)]))) return;
  await closeCheckout(workspaceId);
  // A checkout that is still noted can have been paid a moment ago. Its plan runs within a day, or never.
  await shut(workspaceId, now, now, again => isOver(again, now, again.checkout_id ? 2 : 0));
}

/** So many rows go at once. More would keep others waiting who write into the same tables. */
const STEP = 5_000;
/**
 * The tables of a site that can be long, each with the column that comes after the site in one of its indexes. What refers to
 * another one goes first. Every other table goes with the row of the site, and so does what somebody wrote in between.
 */
export const LONG: [table: string, key: string][] = [
  ["events", "ts"], ["sessions", "started_at"], ["leads", "at"], ["subscription_changes", "subscription_id"], ["subscriptions", "id"], ["users", "id"], ["accounts", "id"],
  ["stripe_customers", "customer_id"], ["spend", "first_day"], ["alert_firings", "fired_at"], ["erased", "hash"], ["campaigns", "id"],
  ["imported", "kind"], ["crawls", "span"], ["crawl_ids", "id"], ["notes", "id"], ["seen_hosts", "host"], ["sent", "at"], ["alert_queue", "id"],
  ["checkouts", "key"],
];
/** False when the time was over before the end. Each step goes on where the last one stopped, because the way there leads past everything that was deleted already. */
async function empty(siteId: string, end: number): Promise<boolean> {
  for (const [table, key] of LONG) for (let last: string | undefined; ;) {
    if (Date.now() >= end) return false;
    const [step] = await sql<{ n: number; last: string }>(`with old as (select ctid, ${key} as key from frondsight.${table} where site_id = $1 ${last === undefined ? "" : `and ${key} >= $2`} order by ${key} limit ${STEP}),
      gone as (delete from frondsight.${table} where ctid = any(array(select ctid from old)) and site_id = $1)
      select count(*) as n, max(key)::text as last from old`, last === undefined ? [siteId] : [siteId, last]);
    if (step.n < STEP) break;
    last = step.last;
  }
  return true;
}

/** What was deleted is noted, so it can be deleted again after a backup was put back. */
const NOTED = "on conflict (kind, id) do update set at = excluded.at";
const dropSites = async (db: Queryable, which: string, id: string, now: Date) => {
  const sites = (await db.query(`select id from frondsight.sites where ${which}`, [id])).rows.map(row => row.id as string);
  await outOfLists(db, sites);
  // What somebody allowed at Google ends with the last site that used it.
  await endSearch(db, { sites });
  await dropMornings(db, sites);
  return db.query(`with gone as (delete from frondsight.sites where ${which} returning id) insert into frondsight.removed (kind, id, at) select 'site', id, $2 from gone ${NOTED}`, [id, now]);
};
/** Deletes those of these people who are in no workspace. Whoever is being taken into one at this moment is waited for first, and then stays. */
export async function dropPeople(db: Queryable, ids: string[], now: Date): Promise<void> {
  await db.query("select 1 from frondsight.members where id = any($1) order by id for update", [ids]);
  await db.query(`with gone as (delete from frondsight.members m where id = any($1) and not exists (select 1 from frondsight.workspace_members p where p.member_id = m.id) returning id) insert into frondsight.removed (kind, id, at) select 'member', id::text, $2 from gone ${NOTED}`, [ids, now]);
}

/** Tries again in the next round. After a day of that somebody has to look. */
async function stuck(what: "site" | "workspace", id: string, since: Date, now: Date, error: unknown): Promise<void> {
  console.error(`[frondsight] could not delete ${what} ${id} yet:`, error instanceof Error ? printable(error.message) : error);
  if (later(since, 1) <= now) await tellOperator(`undeleted ${id}`, `The ${what} ${id} should have been deleted on ${dayOf(since)}, and that does not work. The log says why.`);
}

/**
 * Deletes what is closed and past its date, for at most `limit` milliseconds. One that cannot be deleted stops none of the others.
 * What is left keeps its date, so the next round goes on with it, and a command can ask how much that is.
 */
export async function removeClosed(now: Date, limit = Infinity): Promise<void> {
  const end = Date.now() + limit, late = () => Date.now() >= end;
  for (const { id, delete_after } of await sql("select id, delete_after from frondsight.sites where delete_after <= $1 order by delete_after, id", [now])) {
    if (late()) return;
    try { if (!(await empty(id, end))) return; await tx(db => dropSites(db, "id = $1", id, now)); }
    catch (error) { await stuck("site", id, delete_after, now, error); }
  }
  for (const { id, delete_after } of await sql("select id, delete_after from frondsight.workspaces where delete_after <= $1 order by delete_after, id", [now])) {
    if (late()) return;
    try {
      // Nothing is deleted while this fails, or somebody would go on paying for nothing.
      await endSubscription(id);
      for (const site of await sql("select id from frondsight.sites where workspace_id = $1 order by id", [id])) { if (!(await empty(site.id, end))) return; await tx(db => dropSites(db, "id = $1", site.id, now)); }
      await removeWorkspace(id, now);
    } catch (error) { await stuck("workspace", id, delete_after, now, error); }
  }
}

/** The last step: the row itself. Who its admins were is read before, and they are told once it is gone. */
async function removeWorkspace(id: string, now: Date): Promise<void> {
  const gone = await tx(async db => {
    const [row] = (await db.query("select * from frondsight.workspaces where id = $1 for update", [id])).rows as WorkspaceRow[];
    if (!row) return undefined;
    const people: { id: string; email: string; role: string }[] = (await db.query("select m.id, m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at, m.email", [id])).rows;
    // Somebody who deletes a workspace gets some days to think it over. One that is due at once was closed for its age.
    const admins = people.filter(person => person.role === "admin"), byAge = +row.delete_after! <= +row.closed_at!, note = goneNote(row, admins, false);
    await dropSites(db, "workspace_id = $1", id, now);
    await db.query("update frondsight.agreements set workspace_deleted_at = $2 where workspace_id = $1", [id, now]);
    await db.query(`insert into frondsight.removed (kind, id, at) values ('workspace', $1, $2) ${NOTED}`, [id, now]);
    await db.query("delete from frondsight.workspaces where id = $1", [id]);
    if (byAge) await dropPeople(db, people.map(person => person.id), now);
    // If this process dies before the message is out, the operator hears of it.
    if (admins.length) await db.query("insert into frondsight.operator_notes (key, text, noted_at) values ($1, $2, $3) on conflict (key) do update set text = excluded.text, noted_at = excluded.noted_at, sent_at = null", [note.key, note.text, now]);
    return { row, admins, byAge };
  });
  if (!gone) return;
  forgetStanding(id);
  // After a backup was put back, its people left before it is deleted once more. They know already.
  if (!gone.admins.length) return;
  const { key, text } = goneNote(gone.row, gone.admins, true);
  if ((await tellGone(gone.row, gone.admins, now, gone.byAge)) === "sent") await sql("delete from frondsight.operator_notes where key = $1", [key]);
  else await tellOperator(key, text);
}
