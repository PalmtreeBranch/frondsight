import { expect, vi } from "vitest";
import { sql } from "./helpers.ts";
import { pool, tx } from "../lib/core/db.ts";

/** What two people at the same moment, or a database that goes away in the middle, do to a transaction. */

/** Every row of every table, to see that something has changed nothing. */
export async function everything(): Promise<Record<string, string[]>> {
  const tables = (await sql("select tablename as name from pg_tables where schemaname = 'frondsight' order by 1")).map(row => row.name as string);
  return Object.fromEntries(await Promise.all(tables.map(async name => [name, (await sql(`select t.*::text as row from frondsight.${name} t order by 1`)).map(row => row.row)])));
}

/** Runs `before` ahead of every statement of every transaction. */
function watch(before: (statement: number) => Promise<unknown>) {
  const real = pool().connect.bind(pool()), seen = { opened: 0, stop: () => {} };
  // The pool itself connects with a callback for a query without a transaction. Those go their way.
  const spy = vi.spyOn(pool(), "connect").mockImplementation(((callback?: () => void) => (callback ? real(callback) : real().then(client => {
    let statement = 0;
    seen.opened++;
    return new Proxy(client, { get: (target, name) => (name === "query" ? async (...given: [string]) => { await before(++statement); return target.query(...given); } : name === "release" ? target.release.bind(target) : Reflect.get(target, name)) });
  }))) as never);
  seen.stop = () => spy.mockRestore();
  return seen;
}

/**
 * The answers of several at the same moment, "done" or the error. Their transactions begin together, and each runs its second
 * statement when the others do. None may wait for one that waits for it: Postgres stops one of them after a second and `tx`
 * runs it again, so nobody would ever see it but here.
 */
export async function together(...calls: Promise<unknown>[]): Promise<string[]> {
  let refused = 0, began = 0;
  const seen = watch(async statement => {
    // Whoever is refused before it opens a transaction is not waited for.
    while (!began && seen.opened + refused < calls.length) await new Promise(resolve => setTimeout(resolve, 1));
    // Many tests stop the clock, so this goes by another one.
    began ||= performance.now();
    await new Promise(resolve => setTimeout(resolve, began + 15 * statement - performance.now()));
  });
  const answers = await Promise.all(calls.map(call => call.then(() => "done", (error: Error) => error.message).finally(() => refused++)));
  seen.stop();
  expect(seen.opened).toBeLessThanOrEqual(calls.length);
  return answers;
}

/**
 * Runs `work` with a database that goes away at the first statement of its transactions, then at the second, and so on until
 * it goes through, and gives back how many statements that took. After every failure each table has to be what it was before.
 */
export async function wherever(work: () => Promise<unknown>): Promise<number> {
  const before = await everything();
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let last = 1; ; last++) {
    let asked = 0;
    const seen = watch(async () => { if (++asked === last) throw new Error("Connection terminated"); });
    try { await work(); return asked; }
    catch (error) { expect((error as Error).message).toBe("Connection terminated"); }
    finally { seen.stop(); }
    expect(await everything()).toEqual(before);
    // By tomorrow the limits have forgotten this.
    vi.setSystemTime(Date.now() + 86_400_000);
  }
}

/** Runs `other` once the first transaction of `work` is over and before its second one begins, for example while a mail is on its way. */
export async function inBetween(work: () => Promise<unknown>, other: () => Promise<unknown>): Promise<string> {
  let done = false;
  const seen = watch(async () => { if (seen.opened === 2 && !done) { done = true; await other(); } });
  try { return await work().then(() => "done", (error: Error) => error.message); }
  finally { seen.stop(); expect(done).toBe(true); }
}

/**
 * Lets `work` run into a row that somebody else holds, changes something while it waits there, and lets it go on. `row` finds
 * the row, as in `select 1 from ${row}`. Gives "done" or the message, also when it never had to wait.
 */
export async function whileItWaits(work: () => Promise<unknown>, row: string, change: string): Promise<string> {
  let over = false, answer = Promise.resolve("");
  await tx(async db => {
    await db.query(`select 1 from ${row} for update`);
    answer = work().then(() => "done", (error: Error) => error.message).finally(() => { over = true; });
    // Asked on another connection, because within one transaction the activity stays what it was when it was first asked for.
    while (!over && !(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).length) await new Promise(resolve => setTimeout(resolve, 5));
    await db.query(change);
  });
  return answer;
}
