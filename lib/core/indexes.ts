import type pg from "pg";
import { gatherStatistics, pool } from "./db.ts";
import { withLease } from "./lease.ts";

/**
 * Indexes on the tables that every visit is written to. Inside of a migration they would hold up all visits until they are
 * finished, and with many million events that is minutes. So they are made afterwards, one after the other, while visits come
 * in. Until then the ones that they replace are still there, and nothing is missing but speed.
 */
const PAID = "where source not in ('browser', 'server', 'sync')";
export const INDEXES: { name: string; table: string; on: string; instead?: string }[] = [
  // What a provider tells about a payment or a customer finds the rows it belongs to, whichever provider that is.
  { name: "events_paid_customer", table: "events", on: `(site_id, (props ->> 'customer')) ${PAID}`, instead: "events_stripe_customer" },
  { name: "events_paid_payment", table: "events", on: `(site_id, (props ->> 'payment')) ${PAID}`, instead: "events_stripe_payment" },
  // What an account has paid, without looking through everything it ever did.
  { name: "events_paid_account", table: "events", on: "(site_id, account_id, ts) where revenue is not null" },
  // Payments that the shop itself tells of, with those whose amount is left out because a provider tells of them too. OWN_PAID in lib/payments/twice.ts says the same.
  { name: "events_paid_own", table: "events", on: "(site_id, ts, id) where source in ('server', 'sync') and (revenue is not null or was is not null)" },
  // What went back of a payment that the shop's own server sent, see REFUNDS in lib/payments/server.ts.
  { name: "events_own_refunds", table: "events", on: "(site_id, (props ->> 'payment')) where name = 'refund' and source = 'server'" },
  // Payments without their amount: those that somebody took out by hand, and one's own where only the provider's count.
  { name: "events_paid_off", table: "events", on: "(site_id, ts, id) where revenue is null and was is not null" },
  // What a webhook of Stripe told of the payments of one invoice, see lib/stripe/parts.ts.
  { name: "events_paid_invoice", table: "events", on: "(site_id, (props ->> 'invoice')) where source = 'stripe' and props ->> 'invoice' is not null" },
  // Orders of a shop that went through a Stripe account of its own, by their number over there, see lib/payments/charge.ts.
  { name: "events_paid_charge", table: "events", on: "(site_id, (props ->> 'charge'), ts) where props ->> 'charge' is not null" },
  // Every hour it is asked whether a site has ids of clicks that are too old. Nearly none has any, and without this every visit is looked at.
  { name: "sessions_clicks", table: "sessions", on: "(site_id, started_at) where click_ids is not null" },
];
const LOCK = 718203992, HOURS = 6 * 60 * 60_000;

/**
 * Makes what is missing, and says whether there was anything to do. Whoever starts the app or brings its tables up to date
 * calls it, after the tables are there. One process does it, and the others go on without waiting.
 */
export async function makeIndexes(): Promise<boolean> {
  // A pooler hands every statement to another connection, so nothing can be held there or set beforehand.
  const pooler = (globalThis as { __frondsightPooler?: boolean }).__frondsightPooler;
  return pooler ? (await withLease("indexes", () => make(true))) ?? false : make(false);
}
async function make(pooler: boolean): Promise<boolean> {
  const client = await pool().connect();
  let mine = false, broken: Error | undefined;
  const run = async (text: string) => { await client.query({ text, query_timeout: HOURS } as pg.QueryConfig); };
  try {
    if (!pooler && !(mine = (await client.query("select pg_try_advisory_lock($1) as mine", [LOCK])).rows[0].mine)) return false;
    if (!pooler) await run("set statement_timeout = 0");
    // Postgres finishes what it has begun, also when the one who asked for it is gone or was put to sleep.
    if ((await client.query("select 1 from pg_stat_progress_create_index p join pg_class c on c.oid = p.relid join pg_namespace n on n.oid = c.relnamespace where p.datname = current_database() and n.nspname = 'frondsight'")).rowCount) return false;
    const names = INDEXES.flatMap(({ name, instead }) => (instead ? [name, instead] : [name]));
    const there = new Map((await client.query(`select c.relname as name, i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'frondsight' and c.relname = any($1)`, [names])).rows.map(row => [row.name as string, row.valid as boolean]));
    // Before 14.4 an index that was made beside running work could be wrong.
    const beside = Number((await client.query("show server_version_num")).rows[0].server_version_num) < 140_004 ? "" : "concurrently ", made = new Set<string>();
    for (const { name, table, on, instead } of INDEXES) {
      if (!there.get(name)) {
        // One that was cut off is there, takes up time with every visit, and is used for nothing.
        if (there.has(name)) await run(`drop index ${beside}frondsight.${name}`);
        await run(`create index ${beside}${name} on frondsight.${table} ${on}`);
        made.add(table);
      }
      if (instead && there.has(instead)) { await run(`drop index ${beside}frondsight.${instead}`); made.add(table); }
    }
    if (made.size) await gatherStatistics([...made]);
    return made.size > 0;
  } catch (error) { broken = error as Error; throw error; } finally {
    // The connection goes back to others with its own limits. One that failed is closed, and the lock goes with it.
    if (!broken && !pooler) await client.query(`${mine ? `select pg_advisory_unlock(${LOCK}); ` : ""}reset statement_timeout`).catch(error => { broken = error; });
    client.release(broken);
  }
}

/** The same for whoever has something else to do: an index that could not be made costs speed, and nothing else. */
export const tryIndexes = () => makeIndexes().then(made => { if (made) console.log("[frondsight] new indexes are ready"); }, error => console.warn("[frondsight] an index could not be made, so some pages are slower. It is tried again later:", error instanceof Error ? error.message : error));
