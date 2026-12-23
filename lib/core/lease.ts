import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { sql } from "./db.ts";

const SECONDS = 90;

/**
 * Runs work that only one process may do at a time. The lease is renewed while the work goes on, and it runs out by itself
 * when a process dies, so nothing has to be cleaned up by hand. Returns undefined when someone else holds it.
 */
export async function withLease<T>(name: string, work: () => Promise<T>): Promise<T | undefined> {
  const holder = randomUUID();
  const claimed = await sql(
    `insert into frondsight.leases as l (name, holder, until) values ($1, $2, now() + $3::int * interval '1 second')
     on conflict (name) do update set holder = excluded.holder, until = excluded.until where l.until < now() returning name`, [name, holder, SECONDS]);
  if (!claimed.length) return undefined;
  const renew = setInterval(() => {
    sql("update frondsight.leases set until = now() + $3::int * interval '1 second' where name = $1 and holder = $2", [name, holder, SECONDS]).catch(error => console.error(`[frondsight] could not renew "${name}":`, error.message));
  }, (SECONDS / 3) * 1000);
  renew.unref();
  try { return await work(); }
  finally {
    clearInterval(renew);
    await sql("delete from frondsight.leases where name = $1 and holder = $2", [name, holder]).catch(() => {});
  }
}

/** The background work of a hosted install goes round in these (scheduler.ts). */
export const LOOPS = ["sources", "stripe", "sites", "care", "chores", "calls"] as const;
export type Loop = (typeof LOOPS)[number];
/** Longer than any round takes. Whoever stays away for so many minutes has stopped, and nobody else would notice. */
export const LATE = 30;

/** Notes that a loop came round. One process runs them and another is asked about them, so the time stands in the database. */
export const cameRound = (loop: Loop) => sql(
  "insert into frondsight.leases as l (name, holder, until) values ($1, $2, now()) on conflict (name) do update set holder = excluded.holder, until = excluded.until", [`round:${loop}`, hostname()]);
/** When each loop last came round, and whether one of them is late or never did. */
export async function lastRounds(): Promise<{ work: Record<Loop, Date | null>; late: boolean }> {
  const rows = await sql<{ name: string; until: Date; late: boolean }>(`select name, until, until < now() - interval '${LATE} minutes' as late from frondsight.leases where name = any($1)`, [LOOPS.map(loop => `round:${loop}`)]);
  const found = LOOPS.map(loop => rows.find(row => row.name === `round:${loop}`));
  return { work: Object.fromEntries(LOOPS.map((loop, i) => [loop, found[i]?.until ?? null])) as Record<Loop, Date | null>, late: found.some(row => !row || row.late) };
}
