import type pg from "pg";
import { cut } from "./connect.ts";

/** How long a connection may rest before it has to say that it is still there, and how long whoever is there needs for a word. */
const RESTED = 5_000;
export const WORD = 2_000;

/**
 * A pool that does not trust a connection that has rested. A host that puts a process to sleep, a pooler or a firewall can
 * drop a quiet connection, and nobody hears of it: the next question would wait for a minute for an answer that never comes.
 * So such a connection is asked for a word first. When none comes, all others that have rested since then go with it, and
 * there is one short wait instead of one for each. This goes by the time of day, because every other clock can stand still
 * while a process sleeps.
 */
export function askFirst(pool: pg.Pool): pg.Pool {
  const take = pool.connect.bind(pool) as () => Promise<pg.PoolClient>, resting = new WeakMap<pg.PoolClient, { since: number; losses: number }>();
  /** How many times one of them was found to be lost. */
  let losses = 0;
  pool.on("release", (_broken, client) => { resting.set(client, { since: Date.now(), losses }); });
  async function next(): Promise<pg.PoolClient> {
    // It comes to an end, because a new connection has not rested, and every other one is either there or taken out.
    for (;;) {
      const client = await take(), rest = resting.get(client);
      if (!rest || Math.abs(Date.now() - rest.since) < RESTED) return client;
      // While it is out of the pool nobody else listens, and an error that nobody listens to ends the process.
      const deaf = () => {};
      client.on("error", deaf);
      const ask = async () => { await client.query({ text: "select 1", query_timeout: WORD } as pg.QueryConfig); return true; };
      if (rest.losses === losses && await ask().catch(() => false)) { client.off("error", deaf); return client; }
      if (rest.losses === losses) losses++;
      client.release(true);
      cut(client as unknown as pg.Client);
    }
  }
  // The pool itself connects with a callback, for a question without a transaction.
  pool.connect = ((told?: (error: unknown, client: pg.PoolClient | undefined, done: (broken?: Error | boolean) => void) => void) => {
    const found = next();
    if (!told) return found;
    found.then(client => told(undefined, client, client.release), error => told(error, undefined, () => {}));
  }) as pg.Pool["connect"];
  return pool;
}
