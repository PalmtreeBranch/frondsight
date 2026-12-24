import pg from "pg";
import { connect, travelsOpen, waysTo } from "./connect.ts";
import { hosted, numberEnv, sleeps } from "./env.ts";
import { migrations } from "./migrations.ts";
import { throughPooler } from "./pooler.ts";
import { askFirst, WORD } from "./rested.ts";

/** int8 and numeric come back as numbers here: every value we store is far below 2^53. */
const types = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    if (oid === 20 || oid === 1700) return (value: string) => Number(value);
    if (oid === 1082) return (value: string) => value;
    return pg.types.getTypeParser(oid, format as "text");
  },
} as pg.CustomTypesConfig;

const holder = globalThis as unknown as { __frondsightPool?: pg.Pool; __frondsightReady?: Promise<void>; __frondsightPooler?: boolean; __frondsightAddress?: string; __frondsightStop?: pg.Pool };

/** The server gives up first, so a slow query frees its connection. The longer limit here is for a server that no longer answers. */
const SERVER_LIMIT = 55_000, CLIENT_LIMIT = 60_000, SLOW_LIMIT = 15 * 60_000;
/** A process that dies in the middle of a transaction, or is put to sleep there, holds what others need for so long and no longer. */
const IDLE_LIMIT = 60_000;
/**
 * How Postgres goes about our questions. Compiling one costs more than it saves here: with two million events, a funnel over a
 * year takes a third of the time without it. Rows are written in the order of time, so those of a month lie side by side, and
 * fetching them out of a large table costs far less than Postgres takes for granted. Left to itself (4) it reads the whole
 * table, which is ten times the work for a filtered month out of five million events. With the 1.1 that is often advised it
 * walks through a whole year row by row.
 */
const SETTINGS = Object.entries({ jit: "off", random_page_cost: "1.5" });
/** A connection pooler hands every transaction to another connection, so a setting has to come with the transaction, and must not outlast it. */
const begin = (slow = false) => ["begin", `set local idle_in_transaction_session_timeout = ${IDLE_LIMIT}`, ...(holder.__frondsightPooler ? [...SETTINGS.map(([name, value]) => `set local ${name} = ${value}`), `set local statement_timeout = ${SERVER_LIMIT}`] : []), ...(slow ? [`set local statement_timeout = ${SLOW_LIMIT}`] : [])].join("; ");

/** How many connections this process holds at most. Reports get only a part of them (query/ask.ts). Where a process sleeps between two requests there can be many of them, and each keeps its own. */
export const poolSize = () => numberEnv("DATABASE_POOL_SIZE", sleeps() ? 5 : 10, 1, 200);

/** Where the database is, and how to talk to it. */
function way(): pg.PoolConfig {
  const { DATABASE_URL, DATABASE_HOST, DATABASE_PASSWORD } = process.env;
  if (!DATABASE_URL && !DATABASE_HOST) throw new Error("DATABASE_URL is not set. Point it at a Postgres 14 or newer database.");
  return {
    // Docker Compose names the database it brings along in parts, so its password may hold any symbol.
    ...(DATABASE_URL ? { connectionString: holder.__frondsightAddress ?? DATABASE_URL } : { host: DATABASE_HOST, user: "frondsight", database: "frondsight", password: DATABASE_PASSWORD || "frondsight" }),
    types, query_timeout: CLIENT_LIMIT, connectionTimeoutMillis: 10_000,
    ...(holder.__frondsightPooler ? {} : { statement_timeout: SERVER_LIMIT, options: SETTINGS.map(([name, value]) => `-c ${name}=${value}`).join(" ") }),
  };
}

export function pool(): pg.Pool {
  if (holder.__frondsightPool) return holder.__frondsightPool;
  const created = new pg.Pool({ ...way(), max: poolSize(), idleTimeoutMillis: 30_000 });
  created.on("error", error => console.error("[frondsight] idle database connection failed:", error.message));
  holder.__frondsightPool = created;
  return askFirst(created);
}

export type Row = Record<string, any>;
export interface Queryable { query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> }

/** Migrations run once per process, before the first query. */
export function ready(): Promise<void> {
  holder.__frondsightReady ??= start().catch(error => { holder.__frondsightReady = undefined; throw error; });
  return holder.__frondsightReady;
}

/** Whether FrondSight's own data crosses the internet unencrypted on its way to the database. */
export const databaseIsOpen = () => !!process.env.DATABASE_URL && travelsOpen(holder.__frondsightAddress ?? process.env.DATABASE_URL);

async function start() {
  const { DATABASE_URL } = process.env;
  holder.__frondsightPooler ||= throughPooler(DATABASE_URL ?? "");
  if (DATABASE_URL && !holder.__frondsightAddress && !holder.__frondsightPool && waysTo(DATABASE_URL).length > 1) {
    const { client, address } = await connect(DATABASE_URL, { connectionTimeoutMillis: 10_000 });
    holder.__frondsightAddress = address;
    await client.end().catch(() => {});
  }
  try { await migrate(); }
  catch (error) {
    if (holder.__frondsightPooler || !/unsupported startup parameter/i.test(error instanceof Error ? error.message : "")) throw error;
    const refused = holder.__frondsightPool;
    holder.__frondsightPooler = true; holder.__frondsightPool = undefined;
    await refused?.end().catch(() => {});
    await migrate();
  }
  // Some poolers refuse the settings of a connection, and others drop them without a word. The limit shows it: a database can have the other one by itself.
  holder.__frondsightPooler ||= (await pool().query("select current_setting('statement_timeout') as limit")).rows[0].limit !== `${SERVER_LIMIT / 1_000}s`;
  await gatherStatistics();
}

/**
 * Postgres plans a query by what it knows about the rows. After a restore or a first big read it knows nothing yet, and then
 * a page that takes half a second takes minutes. It would look by itself sooner or later. This does not wait for that.
 * Without names, it is about the tables that nobody has looked at yet.
 */
export async function gatherStatistics(tables?: string[]): Promise<void> {
  try {
    const names = tables ?? (await pool().query(`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'frondsight' and c.relkind = 'r' and pg_relation_size(c.oid) > 0
      and not exists (select 1 from pg_stats s where s.schemaname = n.nspname and s.tablename = c.relname)`)).rows.map(row => row.name as string);
    for (const name of names) await pool().query(`analyze (skip_locked) frondsight."${name}"`);
  } catch (error) { console.warn("[frondsight] the database did not gather its statistics, so pages can be slow at first:", error instanceof Error ? error.message : error); }
}

/** What grows with every visitor, and how many rows of a site are too many to be taken for none. */
const GROWING = ["events", "sessions", "accounts", "users", "leads"], MANY = 5_000;
/**
 * Postgres looks again by itself when a tenth of a table is new. Until then it takes a site that is new among many others for
 * an empty one and compares each of its visits with each of its events, so its pages give up after a minute. This asks what
 * Postgres believes, which costs next to nothing, and lets it look again only where that is far from true.
 */
export async function getToKnow(siteId: string): Promise<void> {
  const unknown: string[] = [];
  for (const name of GROWING) {
    const [{ "QUERY PLAN": [{ Plan: plan }] }] = await sql(`explain (format json) select 1 from frondsight.${name} where site_id = $1`, [siteId]);
    if (plan["Plan Rows"] < MANY / 10 && (await one(`select count(*) as n from (select 1 from frondsight.${name} where site_id = $1 limit ${MANY}) found`, [siteId]))!.n === MANY) unknown.push(name);
  }
  if (unknown.length) await gatherStatistics(unknown);
}

/** Postgres refuses a text with a zero byte, and the whole query with it, also one that stands in a list. No search or filter has a use for one. */
const plain = (values: unknown[]): unknown[] => values.map(value => (typeof value === "string" ? value.includes("\0") ? value.replaceAll("\0", "") : value : Array.isArray(value) ? plain(value) : value));

/** Postgres quotes the row that did not fit. On a hosted install that is a customer's data, and an error ends up in a log. */
function withoutRow(error: unknown): never {
  if (hosted() && error instanceof Error) { delete (error as pg.DatabaseError).detail; delete (error as pg.DatabaseError).where; }
  throw error;
}

/** Tells the database to stop. It takes a connection of its own, since those of the pool can all be busy with what is to end. */
async function stop(client: pg.PoolClient): Promise<void> {
  const helper = (holder.__frondsightStop ??= askFirst(new pg.Pool({ ...way(), max: 1, idleTimeoutMillis: 5_000, allowExitOnIdle: true }).on("error", () => {})));
  await helper.query("select pg_cancel_backend($1)", [(client as unknown as { processID: number }).processID]).catch(() => {});
}
/** A question for as long as somebody waits for the answer. A pooler gives no way to stop one, so there it runs out. */
async function until<T>(signal: AbortSignal, text: string, values: unknown[]): Promise<T[]> {
  const client = await pool().connect();
  if (signal.aborted) { client.release(); throw signal.reason; }
  let broken: Error | undefined, told: Promise<void> | undefined, again: NodeJS.Timeout | undefined, over = false;
  // The database passes over a word that reaches it before the question does. So it is told until the question is over.
  const lost = (error: Error) => { broken ??= error; }, end = () => { told = stop(client).then(() => { if (!over) again = setTimeout(end, 100); }); };
  client.on("error", lost); signal.addEventListener("abort", end, { once: true });
  try { return (await client.query(text, plain(values))).rows as T[]; }
  catch (error) {
    // A question that was stopped leaves the connection as it was. After anything else nobody knows, such as when no answer came in time.
    if ((error as { code?: string }).code !== "57014") lost(error as Error);
    if (signal.aborted) throw signal.reason;
    return withoutRow(error);
  }
  finally {
    over = true; signal.removeEventListener("abort", end); clearTimeout(again);
    // Until the database has heard of it, the next question on this connection would be the one that is stopped.
    await told; client.release(broken);
    if (!broken) client.off("error", lost);
  }
}

/** `signal` ends when nobody waits for the answer any more. */
export async function sql<T = Row>(text: string, values: unknown[] = [], signal?: AbortSignal | null): Promise<T[]> {
  await ready();
  signal?.throwIfAborted();
  if (signal && !holder.__frondsightPooler) return until<T>(signal, text, values);
  if (holder.__frondsightPooler) return (await tx(db => db.query(text, values))).rows as T[];
  return (await pool().query(text, plain(values)).catch(withoutRow)).rows as T[];
}

export async function one<T = Row>(text: string, values: unknown[] = []): Promise<T | undefined> {
  return (await sql<T>(text, values))[0];
}

const RETRY = new Set(["40P01", "40001"]);
/** For a transaction that finds something changed which it had looked up before. It begins anew, as after a deadlock. */
export const anew = () => Object.assign(new Error("Something changed in this very moment."), { code: "40001" });
/** When two transactions wait for each other, Postgres stops one of them. That one is simply run again. */
async function again<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await run(); }
    catch (error) { if (attempt >= 3 || !RETRY.has((error as { code?: string })?.code ?? "")) withoutRow(error); }
    await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt * (1 + Math.random())));
  }
}

/**
 * A connection out of the pool, for a while. When it is lost, whoever waits for an answer is told. Then it says so once more
 * to everybody who listens, and in Node an error that nobody listens to can end the process.
 */
async function lend<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  let broken: Error | undefined;
  const lost = (error: Error) => { broken ??= error; };
  client.on("error", lost);
  try { return await run(client); }
  catch (error) {
    // One that fell silent is not waited for once more.
    await client.query({ text: "rollback", query_timeout: WORD } as pg.QueryConfig).catch(lost);
    throw error;
  } finally {
    // A connection that could not roll back is closed instead of being handed to the next request.
    client.release(broken);
    if (!broken) client.off("error", lost);
  }
}

/** Runs `run` in a transaction, and once more after a deadlock, so `run` must not keep anything from an earlier try. `slow` is for work on a whole table. */
export async function tx<T>(run: (client: Queryable) => Promise<T>, options: { slow?: boolean } = {}): Promise<T> {
  await ready();
  return again(() => lend(async client => {
    await client.query(begin(options.slow));
    const result = await run({ query: (text, values = []) => client.query({ text, values: plain(values), ...(options.slow ? { query_timeout: SLOW_LIMIT + 5_000 } : {}) } as pg.QueryConfig).catch(withoutRow) });
    await client.query("commit");
    return result;
  }));
}

/**
 * The tables of a visit, in the order in which it takes them. Whoever changes several of them takes them all at once and in the
 * same order, or the two wait for each other. No migration makes an index on one of them (indexes.ts).
 */
const VISIT = ["erased", "sessions", "events", "accounts", "sites"];

/**
 * During an update the version from before still takes in visits. The migration waits for them only for a moment at a time, since
 * all that come later stand in line behind it, and then tries again. A report that reads for a minute can hold it up that long.
 */
export async function migrate(): Promise<void> {
  for (const until = Date.now() + 120_000; ;) {
    try { return await lend(change); }
    catch (error) {
      const busy = (error as { code?: string })?.code === "55P03";
      if (!busy && !RETRY.has((error as { code?: string })?.code ?? "") || Date.now() > until) withoutRow(error);
      await new Promise(resolve => setTimeout(resolve, (busy ? 1_000 : 100) * (1 + Math.random() * 2)));
    }
  }
}
const doneOf = async (client: pg.PoolClient) => new Set((await client.query("select id from frondsight.migrations")).rows.map(row => row.id as string));
async function change(client: pg.PoolClient): Promise<void> {
  // Nearly every start finds everything done. It takes no lock then, because a host can put a process to sleep that has it, and all others would stand and wait.
  if ((await client.query("select to_regclass('frondsight.migrations') is not null as there")).rows[0].there) {
    const done = await doneOf(client);
    if (migrations.every(({ id }) => done.has(id))) return;
  }
  await client.query(begin(true));
  // Two containers starting together must not both create the schema.
  await client.query("select pg_advisory_xact_lock(718203991)");
  // A restricted role may own the schema without the right to create one, so look first.
  const exists = await client.query("select 1 from pg_namespace where nspname = 'frondsight'");
  if (!exists.rowCount) await client.query("create schema frondsight");
  await client.query("create table if not exists frondsight.migrations (id text primary key, ran_at timestamptz not null default now())");
  const done = await doneOf(client), missing = migrations.filter(({ id }) => !done.has(id));
  if (missing.length && done.size) {
    const there = new Set((await client.query("select tablename as name from pg_tables where schemaname = 'frondsight' and tablename = any($1)", [VISIT])).rows.map(row => row.name));
    await client.query(`set local lock_timeout = '3s'; lock table ${VISIT.filter(name => there.has(name)).map(name => `frondsight.${name}`).join(", ")} in access exclusive mode; set local lock_timeout = 0`);
  }
  for (const migration of missing) {
    await client.query({ text: migration.sql, query_timeout: SLOW_LIMIT } as pg.QueryConfig);
    await client.query("insert into frondsight.migrations (id) values ($1)", [migration.id]);
  }
  await client.query("commit");
}

/** Collects bind values so a query can be assembled from parts without ever putting a value in its text. */
export class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
}

/** An id out of an address is checked first, because Postgres refuses the whole query over a wrong one. */
export const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
