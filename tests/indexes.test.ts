import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pg from "pg";
import { afterAll, beforeEach, expect, it } from "vitest";
import { adsChores } from "../lib/chores/ads.ts";
import { migrate, pool } from "../lib/core/db.ts";
import { INDEXES, makeIndexes } from "../lib/core/indexes.ts";
import { migrations } from "../lib/core/migrations.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { fromProvider } from "../lib/payments/names.ts";
import { OWN_PAID } from "../lib/payments/twice.ts";
import { admin, at, from, makeSite, reset, sql, stop } from "./helpers.ts";

const NAMES = INDEXES.map(item => item.name), OLD = INDEXES.flatMap(item => item.instead ?? []);
const there = async () => Object.fromEntries((await sql("select c.relname as name, i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = any($1) order by 1", [[...NAMES, ...OLD]])).map(row => [row.name, row.valid]));
const all = Object.fromEntries([...NAMES].sort().map(name => [name, true]));
beforeEach(reset);
afterAll(stop);

it("makes what is missing, replaces what was cut off, and then has nothing to do", async () => {
  expect([await there(), await makeIndexes()]).toEqual([all, false]);
  // As an update finds it: the old ones are there, and one of the new ones was cut off by a restart.
  await sql("drop index frondsight.events_paid_customer, frondsight.events_paid_account");
  await sql("create index events_stripe_customer on frondsight.events (site_id, (props ->> 'customer')) where source = 'stripe'");
  await sql("create index events_paid_customer on frondsight.events (site_id)");
  await admin("update pg_index set indisvalid = false where indexrelid = 'frondsight.events_paid_customer'::regclass");
  expect(await there()).toEqual({ events_paid_charge: true, events_paid_customer: false, events_paid_invoice: true, events_paid_own: true, events_paid_payment: true, events_stripe_customer: true, sessions_clicks: true });
  expect(await makeIndexes()).toBe(true);
  expect(await there()).toEqual(all);
  expect((await sql("select indexdef as text from pg_indexes where indexname = 'events_paid_customer'"))[0].text).toContain("customer");
  expect(await makeIndexes()).toBe(false);
  // Limits of others are as they were.
  expect((await sql("show statement_timeout"))[0].statement_timeout).toBe("55s");
  expect(await sql("select 1 from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())")).toEqual([]);
});

it.each([false, true])("lets one of several do it, and the others go on (behind a pooler: %s)", async pooler => {
  const world = globalThis as { __frondsightPooler?: boolean }, before = world.__frondsightPooler; await sql("drop index frondsight.events_paid_account"); world.__frondsightPooler = pooler;
  try { expect((await Promise.all([makeIndexes(), makeIndexes(), makeIndexes()])).filter(Boolean)).toHaveLength(1); expect(await there()).toEqual(all); expect(await sql("select 1 from frondsight.leases")).toEqual([]); }
  finally { world.__frondsightPooler = before; }
});

it.each([false, true])("leaves one alone that Postgres is still making, although nobody waits for it any more (behind a pooler: %s)", async pooler => {
  await sql("drop index frondsight.events_paid_account"); await makeSite("a");
  const visit = new pg.Client({ connectionString: process.env.DATABASE_URL }), other = new pg.Client({ connectionString: process.env.DATABASE_URL }), world = globalThis as { __frondsightPooler?: boolean }, before = world.__frondsightPooler;
  await visit.connect(); await other.connect();
  try {
    // It waits for whoever writes into the table, so it stays half done for as long as the test wants.
    await visit.query("begin; insert into frondsight.events (site_id, ts, name, source) values ('a', now(), 'x', 'server')");
    const { on } = INDEXES.find(item => item.name === "events_paid_account")!, made = other.query(`create index concurrently events_paid_account on frondsight.events ${on}`);
    for (const end = Date.now() + 10_000; (await there()).events_paid_account !== false; ) { if (Date.now() > end) throw new Error("It never began."); await new Promise(resolve => setTimeout(resolve, 5)); }
    world.__frondsightPooler = pooler;
    expect(await Promise.race([makeIndexes(), new Promise(resolve => setTimeout(resolve, 5_000, "it waits"))])).toBe(false);
    world.__frondsightPooler = before;
    await visit.query("commit"); await made; expect(await there()).toEqual(all); expect(await makeIndexes()).toBe(false);
  } finally { world.__frondsightPooler = before; await visit.end(); await other.end(); await makeIndexes(); }
}, 20_000);

it("are made by the command that brings the tables up to date, before the new version begins", async () => {
  await sql("drop index frondsight.events_paid_account");
  const { stdout } = await promisify(execFile)(process.execPath, ["scripts/frondsight.ts", "migrate"], { env: { ...process.env, HOSTED: "", APP_SECRET: "x".repeat(40) } });
  expect(stdout).toContain("The database is up to date.");
  expect(await there()).toEqual(all);
}, 30_000);

it("is used for whatever a provider sent, and to see whether ids of clicks are too old", async () => {
  const plan = async (text: string) => { const client = await pool().connect(); try { await client.query("set enable_seqscan = off; set enable_bitmapscan = off"); return (await client.query(`explain ${text}`)).rows.map(row => row["QUERY PLAN"]).join("\n"); } finally { await client.query("reset all"); client.release(); } };
  expect(await plan(`select 1 from frondsight.events e where site_id = 'a' and props ->> 'payment' = 'x' and source = 'stripe'`)).toContain("events_paid_payment");
  expect(await plan(`select 1 from frondsight.events e where site_id = 'a' and props ->> 'customer' = 'x' and ${fromProvider("e")}`)).toContain("events_paid_customer");
  expect(await plan(`select 1 from frondsight.events e where site_id = 'a' and source = 'stripe' and revenue is not null and props ->> 'invoice' = 'x' and name = 'payment_received'`)).toContain("events_paid_invoice");
  expect(await plan(`select sum(revenue) from frondsight.events e where site_id = 'a' and account_id = 'x' and revenue is not null`)).toContain("events_paid_account");
  expect(await plan(`select 1 from frondsight.events e where site_id = 'a' and ${OWN_PAID} order by e.ts desc, e.id desc limit 9`)).toMatch(/^Limit.*\n.*Backward using events_paid_own/);
  expect(await plan(adsChores.find(chore => chore.id === "ads")!.sites!)).toContain("sessions_clicks");
});

it("changes the tables of a visit while visits come in, and none is lost", async () => {
  const site = await makeSite(), next = { id: "999_test", sql: "alter table frondsight.sites add column zz integer; alter table frondsight.sessions add column zz integer; alter table frondsight.events add column zz integer; alter table frondsight.accounts add column zz integer" };
  let going = true, stored = 0;
  const visits = Array.from({ length: 6 }, async (_, who) => { for (let n = 0; going; n++) { await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", vid: `p${who}-${n}` }, from(), at("2026-12-01T10:00:00Z")); stored++; } });
  migrations.push(next);
  try {
    // A report that takes a while. All visits would have to stand in line behind a migration that waits for it.
    const report = new pg.Client({ connectionString: process.env.DATABASE_URL }); await report.connect();
    await report.query("begin; select count(*) from frondsight.sessions");
    const done = migrate(), slow = new Promise(resolve => setTimeout(resolve, 4_000));
    await slow;
    const meanwhile = stored;
    expect(meanwhile).toBeGreaterThan(0);
    await report.query("commit"); await report.end();
    await done;
    expect(await sql("select count(*)::int as n from information_schema.columns where table_schema = 'frondsight' and column_name = 'zz'")).toEqual([{ n: 4 }]);
    going = false; await Promise.all(visits);
    expect(await sql("select count(*)::int as n from frondsight.events")).toEqual([{ n: stored }]);
  } finally {
    going = false; migrations.pop();
    await Promise.allSettled(visits);
    for (const table of ["sites", "sessions", "events", "accounts"]) await sql(`alter table frondsight.${table} drop column if exists zz`);
    await sql("delete from frondsight.migrations where id = $1", [next.id]);
  }
}, 60_000);
