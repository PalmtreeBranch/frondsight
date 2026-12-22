import { randomUUID } from "node:crypto";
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
