import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";

/**
 * What a workspace takes in, by the day it happened in UTC, and whether it may take in more. A self-hosted install counts
 * nothing and has no limit, so nothing in here asks the database there.
 */
export interface Amount { events?: number; browser?: number; bytes?: number; browserBytes?: number; refused?: number; slowed?: number }

/** Adds up in memory and is written every two seconds. Every row that was stored counts once. Stub: usage counts for real. */
export function countUsage(_workspaceId: string, _at: Date, _amount: Amount): void {}
/** Resolves once everything counted so far is stored. A route that counts calls `after(() => written())`: Next waits for that when it stops, and for nothing else. Stub: usage writes for real. */
export async function written(): Promise<void> {}
/**
 * A transaction that stores for one site, in place of `tx`. What `tally` puts down inside of it counts once it has gone
 * through, so one that fails counts nothing. Stub: usage counts for real.
 */
export const storing = <T>(_site: Pick<Site, "id" | "workspace_id">, run: (db: Queryable) => Promise<T>, options?: { slow?: boolean }): Promise<T> => tx(run, options);
/** Puts down what a statement has just stored, by the day it happened. Outside of `storing` it does nothing. Stub: usage keeps it for real. */
export function tally(_db: Queryable, _at: Date, _amount: Amount): void {}
/** Takes events and their bytes off again, in the transaction that deletes them because they are read anew. The key is the day. Stub: usage takes off for real. */
export async function uncount(_db: Queryable, _workspaceId: string, _days: Map<string, Amount>): Promise<void> {}

export interface Usage { /** Such as "2026-12". */ month: string; events: number; browser: number; bytes: number; browserBytes: number; refused: number; /** From before the workspace was made, whichever month it was. */ past: number; pastBytes: number }

/** A day can stand below zero for a moment, when something is taken off that is not written down yet. */
const total = (column: string, when = "true") => `greatest(0, coalesce(sum(u.${column}) filter (where ${when}), 0))`;
/** The day on which the workspace was made. What happened before it uses up no month. */
const MADE = "(w.created_at at time zone 'UTC')::date";

/** Asked anew every time, for screens and messages. */
export async function usageOf(workspaceId: string, now = new Date()): Promise<Usage> {
  const month = now.toISOString().slice(0, 7), nothing: Usage = { month, events: 0, browser: 0, bytes: 0, browserBytes: 0, refused: 0, past: 0, pastBytes: 0 }, here = `u.day >= ${MADE}`, before = `u.day < ${MADE}`;
  if (!hosted()) return nothing;
  return { ...nothing, ...await one<Omit<Usage, "month">>(`select ${total("events", here)} as events, ${total("browser", here)} as browser, ${total("bytes", here)} as bytes, ${total("browser_bytes", here)} as "browserBytes", ${total("refused", here)} as refused,
      ${total("events", before)} as past, ${total("bytes", before)} as "pastBytes"
    from frondsight.workspaces w join frondsight.usage u on u.workspace_id = w.id where w.id = $1 and (${before} or (u.day >= $2::date and u.day < $2::date + interval '1 month'))`, [workspaceId, `${month}-01`]) };
}

/** The last `months` months, the one that is running now included, the oldest first. None from before the workspace was made. */
export async function usageByMonth(workspaceId: string, months = 12): Promise<{ month: string; events: number; refused: number }[]> {
  if (!hosted()) return [];
  return sql(`select to_char(m, 'YYYY-MM') as month, ${total("events")} as events, ${total("refused")} as refused
    from frondsight.workspaces w cross join generate_series(greatest(date_trunc('month', w.created_at at time zone 'UTC'), date_trunc('month', now() at time zone 'UTC') - ($2::int - 1) * interval '1 month'), now() at time zone 'UTC', interval '1 month') m
      left join frondsight.usage u on u.workspace_id = w.id and u.day >= ${MADE} and u.day >= m and u.day < m + interval '1 month'
    where w.id = $1 group by m order by m`, [workspaceId, months]);
}

/** The days from which something was turned away. */
export async function refusedDays(workspaceId: string): Promise<{ day: string; refused: number; slowed: number }[]> {
  if (!hosted()) return [];
  return sql("select day, greatest(0, refused) as refused, greatest(0, slowed) as slowed from frondsight.usage where workspace_id = $1 and (refused > 0 or slowed > 0) order by day", [workspaceId]);
}

/** Why something is not stored. The text is for the customer and names the way out. */
export interface Refusal { reason: "stopped" | "suspended" | "full"; text: string }
/** Payments get some room beyond a full month, because a sum with holes in it is worse than none. */
export type From = "browser" | "key" | "database" | "payments";

/** Undefined when an event of this site from that day may be stored. Remembered for a few seconds. Stub: usage also looks at how full the month is. */
export async function refusal(site: Pick<Site, "id" | "workspace_id">, _from: From, _at = new Date()): Promise<Refusal | undefined> {
  const now = await standing(site.workspace_id);
  if (now.collects) return undefined;
  if (now.state === "suspended") return { reason: "suspended", text: "This workspace is suspended, so nothing is taken in." };
  if (now.state === "closed") return { reason: "stopped", text: "This workspace no longer exists." };
  return { reason: "stopped", text: now.state === "new" ? "This workspace has no plan yet, so nothing is taken in. An admin can choose one." : `The ${now.plan ? "plan" : "trial"} of this workspace has ended, so nothing is taken in any more. An admin can choose a plan.` };
}
