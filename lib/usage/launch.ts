import { LAUNCH_MONTHS } from "../billing/plans.ts";
import { one, sql } from "../core/db.ts";
import { disks } from "../core/disks.ts";
import { hosted } from "../core/env.ts";
import { count } from "../format.ts";
import { tellOperator } from "../operator-notes.ts";
import { ceilingIn, launchRoom, monthOfDay, standing, type Standing } from "../workspace/standing.ts";
import type { Workspace } from "../workspace/workspaces.ts";

/**
 * A launch that goes well. The best day of a site must not be cut off in the middle, and on that day nobody reads mails. So in
 * the moment in which the first page view of a month would be turned away, the limit for what browsers send goes up by itself,
 * for that month and once a year. What comes with a key, from a database or from a payment provider keeps the limit it had.
 */

/** In percent. When a disk of the server is as full as this, room for one customer is taken from all the others. */
const FULL = 70;
/** After a no nobody asks again for so long, or every page view that is turned away would ask the database. */
const AGAIN = 60_000;

// Pages and routes each have a copy of this file.
const holder = globalThis as unknown as { __frondsightLaunches?: Map<string, { until: number; made: Promise<boolean> }> };
const asked = (holder.__frondsightLaunches ??= new Map());

/** The same month so many months before. Months are compared and not days, because a sale in November falls on another day every year. */
const monthsBefore = (month: string, months: number) => { const at = new Date(`${month}-01`); at.setUTCMonth(at.getUTCMonth() - months); return monthOfDay(at); };
/** A plan that is paid, and none that is a gift. The largest ones have as much room without a launch, and so has the month in which the trial ended. */
const canHave = (now: Standing, workspace: Pick<Workspace, "trial_ends_at">, month: string) => now.state === "active" && !now.gift && launchRoom(now.limit!) > ceilingIn(now, workspace, month, true)!;
/** What only the database knows: a payment that has arrived, no launch in the year before, and nobody who floods a site with made-up visits. */
const MAY = `w.id = $1 and (w.self_lifted_at is null or to_char(w.self_lifted_at at time zone 'UTC', 'YYYY-MM') <= $3)
  and exists (select 1 from frondsight.billing b where b.workspace_id = w.id and b.status = 'active')
  and not exists (select 1 from frondsight.sites s where s.workspace_id = w.id and s.closed_at is null and (s.shield = 'on' or (s.shield = 'auto' and s.shield_until > $2)))`;
const values = (workspaceId: string, now: Date) => [workspaceId, now, monthsBefore(monthOfDay(now), LAUNCH_MONTHS)];
/** What nobody can see, such as the disk of a database elsewhere, counts as roomy. The watch over the server says when it is not. */
const roomy = async () => !(await disks()).some(({ share }) => share >= FULL);

/** Whether the next page view makes room, once the month is as full as it may be without. For the pages and mails, which say what will happen. */
export const launchWaits = async (workspace: Pick<Workspace, "id" | "trial_ends_at">, now: Standing, at = new Date()): Promise<boolean> =>
  canHave(now, workspace, monthOfDay(at)) && !!(await one(`select 1 from frondsight.workspaces w where ${MAY}`, values(workspace.id, at))) && (await roomy());

async function make(workspaceId: string, limit: number): Promise<boolean> {
  if (!(await roomy())) return false;
  const now = new Date(), [made] = await sql(`update frondsight.workspaces w set self_lifted_at = $2 where ${MAY} returning w.id`, values(workspaceId, now));
  // Without its name, because the note can stay for longer than the workspace.
  if (made) await tellOperator(`launch ${workspaceId}`, `Workspace ${workspaceId} went far beyond its plan in ${monthOfDay(now)}, so visits to its sites are counted up to ${count(launchRoom(limit))} events in that month. This happens by itself once a year, and there is nothing to do unless the visits look made up.`);
  return true;
}

/** Makes room for a launch where that is possible, and says how the workspace stands then. Undefined when everything stays as it is. */
export async function roomForLaunch(workspace: Pick<Workspace, "id" | "trial_ends_at">, now: Standing, at: Date): Promise<Standing | undefined> {
  const month = monthOfDay(at), { id: workspaceId } = workspace;
  // What arrives late, from the month before, makes no room any more.
  if (month !== monthOfDay(new Date()) || !canHave(now, workspace, month)) return undefined;
  let last = asked.get(workspaceId);
  // Everything that arrives in this moment waits for the same answer.
  if (!last || last.until <= Date.now()) {
    last = { until: Date.now() + AGAIN, made: make(workspaceId, now.limit!) };
    asked.delete(workspaceId); asked.set(workspaceId, last);
    if (asked.size > 1_000) asked.delete(asked.keys().next().value!);
    last.made.catch(() => asked.delete(workspaceId));
  }
  if (!(await last.made)) return undefined;
  // Another process can have done it a moment ago, so what counts is how the workspace stands now.
  const then = await standing(workspaceId, true);
  if (then.launch === month) return then;
  last.made = Promise.resolve(false);
  return undefined;
}

/** Whether this is the month of a launch. Then the sites of the workspace may also send more in a minute. */
export const launching = async (workspaceId: string, at = new Date()): Promise<boolean> => hosted() && (await standing(workspaceId)).launch === monthOfDay(at);
