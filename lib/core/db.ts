import pg from "pg";
import { migrations } from "./migrations.ts";

/** int8 and numeric come back as numbers here: every value we store is far below 2^53. */
const types = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    if (oid === 20 || oid === 1700) return (value: string) => Number(value);
    if (oid === 1082) return (value: string) => value;
    return pg.types.getTypeParser(oid, format as "text");
  },
} as pg.CustomTypesConfig;

const holder = globalThis as unknown as { __frondsightPool?: pg.Pool; __frondsightReady?: Promise<void> };

export function pool(): pg.Pool {
  if (holder.__frondsightPool) return holder.__frondsightPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set. Point it at a Postgres 14 or newer database.");
  const created = new pg.Pool({ connectionString, max: Number(process.env.DATABASE_POOL_SIZE || 10), types, query_timeout: 60_000, idleTimeoutMillis: 30_000 });
  created.on("error", error => console.error("[frondsight] idle database connection failed:", error.message));
  holder.__frondsightPool = created;
  return created;
}

export type Row = Record<string, any>;
export interface Queryable { query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> }

/** Migrations run once per process, before the first query. */
export function ready(): Promise<void> {
  holder.__frondsightReady ??= migrate().catch(error => { holder.__frondsightReady = undefined; throw error; });
  return holder.__frondsightReady;
}

export async function sql<T = Row>(text: string, values: unknown[] = []): Promise<T[]> {
  await ready();
  return (await pool().query(text, values)).rows as T[];
}

export async function one<T = Row>(text: string, values: unknown[] = []): Promise<T | undefined> {
  return (await sql<T>(text, values))[0];
}

export async function tx<T>(run: (client: Queryable) => Promise<T>): Promise<T> {
  await ready();
  const client = await pool().connect();
  try {
    await client.query("begin");
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(): Promise<void> {
  const client = await pool().connect();
  try {
    await client.query("begin");
    // Two containers starting together must not both create the schema.
    await client.query("select pg_advisory_xact_lock(718203991)");
    // A restricted role may own the schema without the right to create one, so look first.
    const exists = await client.query("select 1 from pg_namespace where nspname = 'frondsight'");
    if (!exists.rowCount) await client.query("create schema frondsight");
    await client.query("create table if not exists frondsight.migrations (id text primary key, ran_at timestamptz not null default now())");
    const done = new Set((await client.query("select id from frondsight.migrations")).rows.map(row => row.id));
    for (const migration of migrations) {
      if (done.has(migration.id)) continue;
      await client.query(migration.sql);
      await client.query("insert into frondsight.migrations (id) values ($1)", [migration.id]);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Collects bind values so a query can be assembled from parts without ever putting a value in its text. */
export class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
}

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
