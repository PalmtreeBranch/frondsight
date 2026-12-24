import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admin } from "./helpers.ts";
import { pool, poolSize, ready, sql, tx } from "../lib/core/db.ts";
import { migrations } from "../lib/core/migrations.ts";
import { throughPooler } from "../lib/core/pooler.ts";
import { isLost } from "../lib/ingest/lines.ts";

interface Way { address: string; /** Who comes through now gets no answer any more, and is not told. Whoever comes later does. */ fallSilent(): void; close(): void }
/**
 * What stands between FrondSight and its database: a connection pooler as far as FrondSight can tell, or with "kept" only the
 * network. It reads the first message, which carries the settings, and passes on the rest.
 */
async function way(settings: "refused" | "dropped" | "kept"): Promise<Way> {
  const real = new URL(direct), open = new Map<Socket, Socket | undefined>();
  const server = createServer(client => {
    open.set(client, undefined);
    client.on("error", () => {}).on("close", () => open.delete(client)).once("data", data => {
      const first = Buffer.from(data as Buffer), words = first.subarray(8).toString().split("\0"), pairs: string[][] = [];
      for (let i = 0; words[i]; i += 2) pairs.push([words[i], words[i + 1]]);
      const foreign = pairs.find(([name]) => name === "statement_timeout" || name === "options");
      if (foreign && settings === "refused") {
        const text = Buffer.from(`SFATAL\0C08P01\0Munsupported startup parameter: ${foreign[0]}\0\0`), head = Buffer.from("E\0\0\0\0");
        head.writeInt32BE(text.length + 4, 1);
        return client.end(Buffer.concat([head, text]));
      }
      const passed = settings === "kept" ? pairs : pairs.filter(([name]) => name !== "statement_timeout" && name !== "options");
      const kept = Buffer.from(`${passed.map(pair => `${pair.join("\0")}\0`).join("")}\0`), start = Buffer.alloc(8);
      start.writeInt32BE(kept.length + 8, 0); start.writeInt32BE(first.readInt32BE(4), 4);
      const database = connect(Number(real.port || 5432), real.hostname).on("error", () => client.destroy());
      open.set(client, database);
      database.write(Buffer.concat([start, kept]));
      client.pipe(database).pipe(client);
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = new URL(direct); address.hostname = "127.0.0.1"; address.port = String((server.address() as AddressInfo).port);
  return {
    address: address.href,
    fallSilent() { for (const [client, database] of open) { client.unpipe(); database?.unpipe(); database?.destroy(); client.resume(); } },
    close() { server.close(); for (const client of open.keys()) client.destroy(); },
  };
}

const ASK = "select current_setting('jit') as jit, current_setting('random_page_cost') as page, current_setting('statement_timeout') as limit, current_setting('idle_in_transaction_session_timeout') as idle";
const world = globalThis as unknown as Record<string, unknown>, direct = process.env.TEST_DATABASE_URL!, pause = (ms: number) => new Promise<"nothing">(resolve => setTimeout(resolve, ms, "nothing"));
let opened: Way[] = [];
const through = async (settings: Parameters<typeof way>[0]) => { const one = await way(settings); opened.push(one); process.env.DATABASE_URL = one.address; return one; };
beforeEach(() => { process.env.DATABASE_URL = direct; });
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); delete process.env.VERCEL;
  for (const one of opened) one.close();
  opened = []; process.env.DATABASE_URL = direct;
  await pool().end(); for (const name of Object.keys(world)) if (name.startsWith("__frondsight")) delete world[name];
});
afterAll(() => { process.env.DATABASE_URL = direct; });

it("gives every connection its limits when nothing stands between", async () => {
  expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "0" }]);
  expect((await pool().query(ASK)).rows).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "0" }]);
  // Whoever dies in the middle of a transaction, or is put to sleep there, does not hold for ever what others need.
  expect((await tx(db => db.query(ASK))).rows).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "1min" }]);
});

describe.each(["refused", "dropped"] as const)("behind a pooler where settings are %s", settings => {
  it("gives every transaction its limits, and leaves none behind", async () => {
    const plain = (await admin(ASK)).rows; await through(settings);
    await ready();
    expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "1min" }]);
    expect((await tx(db => db.query(ASK))).rows).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "1min" }]);
    expect((await tx(db => db.query(ASK), { slow: true })).rows).toEqual([{ jit: "off", page: "1.5", limit: "15min", idle: "1min" }]);
    await expect(sql("select 1 / $1::int", [0])).rejects.toThrow(/division by zero/);
    expect(await sql("select $1::text as text", ["still\0here"])).toEqual([{ text: "stillhere" }]);
    // The next one on this connection may be your own app.
    expect((await pool().query(ASK)).rows).toEqual(plain);
  });
});

describe("a pooler that nobody named", () => {
  it("is noticed also where the database has compiling switched off by itself, as Supabase has", async () => {
    const mine = `alter database "${new URL(direct).pathname.slice(1)}"`; await admin(`${mine} set jit = off`);
    try { await through("dropped"); expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "1min" }]); }
    finally { await admin(`${mine} reset jit`); }
  });
  it("is known by its host, its port, or what the address says about it", async () => {
    for (const address of ["postgres://postgres.abcd:p@aws-0-eu-central-1.pooler.example.com:5432/postgres", "postgres://u:p@ep-cool-name-pooler.eu.example.com/app?sslmode=require", "postgres://u:p@db.example.com:6543/app", "postgres://u:p@db.example.com:6432/app", "postgres://u:p@db.example.com/app?pgbouncer=true"]) expect(throughPooler(address), address).toBe(true);
    for (const address of ["postgres://pooler:pooler@db.example.com:5432/pooler", "postgres://u:p@localhost/app", "postgres://u:p@db.example.com/app?pgbouncer=false", "no address", ""]) expect(throughPooler(address), address).toBe(false);
    // It hands the settings on, so nothing else would show that it is one.
    process.env.DATABASE_URL = `${(await through("kept")).address}?pgbouncer=true`;
    expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s", idle: "1min" }]); expect(world.__frondsightPooler).toBe(true);
  });
});

describe("a connection that has rested", () => {
  /** Lets so much time pass by the clock of the day, as a sleep does. */
  const sleep = (ms: number) => { const real = Date.now, more = ms; vi.spyOn(Date, "now").mockImplementation(() => real() + more); };
  const words = () => { const asked = vi.spyOn(pg.Client.prototype, "query"); return () => { const texts = asked.mock.calls.map(([text]) => String((text as { text?: string }).text ?? text)); asked.mockClear(); return texts; }; };

  it.each(["kept", "dropped"] as const)("is given up after a moment when it was lost meanwhile, and the others with it (settings %s)", async settings => {
    const to = await through(settings); await ready();
    await Promise.all(Array.from({ length: 6 }, () => sql("select pg_sleep(.2)"))); expect(pool().idleCount).toBe(6);
    to.fallSilent(); sleep(10_000);
    const began = performance.now();
    expect(await sql("select 1 as n")).toEqual([{ n: 1 }]);
    expect((await tx(db => db.query("select 2 as n"))).rows).toEqual([{ n: 2 }]);
    expect(await Promise.all(Array.from({ length: 6 }, (_, n) => sql("select $1::int as n", [n])))).toEqual(Array.from({ length: 6 }, (_, n) => [{ n }]));
    expect(performance.now() - began).toBeLessThan(6_000);
  }, 20_000);
  it("costs one short wait also when many need one at the same moment", async () => {
    const to = await through("kept"); await ready(); await Promise.all(Array.from({ length: poolSize() }, () => sql("select pg_sleep(.2)"))); expect(pool().idleCount).toBe(10);
    to.fallSilent(); sleep(3_600_000); const began = performance.now(), lost = vi.spyOn(console, "error");
    expect(await Promise.all(Array.from({ length: 30 }, (_, n) => (n % 2 ? sql("select $1::int as n", [n]) : tx(async db => (await db.query("select $1::int as n", [n])).rows))))).toEqual(Array.from({ length: 30 }, (_, n) => [{ n }]));
    expect(performance.now() - began).toBeLessThan(6_000); expect(lost).not.toHaveBeenCalled(); expect(pool().waitingCount).toBe(0); expect(pool().idleCount).toBe(pool().totalCount);
  }, 20_000);
  it("is asked once, and one that was used just now is not", async () => {
    await ready(); await sql("select 1"); const said = words();
    await sql("select 2"); await tx(db => db.query("select 3")); expect(said()).toEqual(["select 2", expect.stringMatching(/^begin/), "select 3", "commit"]);
    sleep(4_000); await sql("select 4"); expect(said()).toEqual(["select 4"]);
    vi.mocked(Date.now).mockRestore(); sleep(10_000); await sql("select 5"); await sql("select 6"); expect(said()).toEqual(["select 1", "select 5", "select 6"]);
    // The clock was set back meanwhile.
    vi.mocked(Date.now).mockRestore(); await sql("select 7"); expect(said()).toEqual(["select 1", "select 7"]); expect(pool().totalCount).toBe(1);
  });
  it("comes back into the pool or leaves it also when the question itself fails at once", async () => {
    await ready(); await sql("select 1"); sleep(10_000); const real = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) { if ((args[0] as { text?: string }).text === "select 1") throw new Error("Nobody can be asked."); return real.apply(this, args); } as never);
    expect(await sql("select 2 as n")).toEqual([{ n: 2 }]); expect([pool().totalCount, pool().idleCount]).toEqual([1, 1]);
  });
  it("says what is wrong when the database is not there at all any more", async () => {
    const to = await through("kept"); await ready(); await sql("select 1"); to.close(); sleep(10_000);
    const began = performance.now(); await expect(sql("select 2")).rejects.toThrow(/ECONNREFUSED/); await expect(tx(db => db.query("select 3"))).rejects.toThrow(/ECONNREFUSED/); expect(performance.now() - began).toBeLessThan(4_000);
  });
  it("is not waited for twice when it falls silent in the middle of a transaction", async () => {
    const to = await through("kept"); await ready(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); let answer = "";
    const work = tx(async db => { to.fallSilent(); await db.query("select 1"); }).catch((error: Error) => { answer = error.message; });
    await vi.waitFor(() => expect(pool().totalCount - pool().idleCount).toBe(1)); for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(59_000); expect(answer).toBe("");
    await vi.advanceTimersByTimeAsync(5_000); expect(answer).toBe("Query read timeout"); await work; expect(pool().totalCount).toBe(0);
  });
});

describe("a start", () => {
  /** Another start that was put to sleep with the lock in its hand. */
  async function asleep(work: (wake: () => Promise<unknown>) => Promise<void>) {
    const other = new pg.Client({ connectionString: direct }); await other.connect(); await other.query("begin; select pg_advisory_xact_lock(718203991)");
    try { await work(() => other.query("rollback")); } finally { await other.end(); }
  }
  it("waits for nobody when there is nothing to do", () => asleep(async () => { expect(await Promise.race([ready().then(() => "ready"), pause(5_000)])).toBe("ready"); }), 20_000);
  it("waits for another one when there is, and does it once", async () => {
    await ready(); const done = async () => (await sql("select id from frondsight.migrations where id = 'test_later'")).length;
    await pool().end(); for (const name of Object.keys(world)) if (name.startsWith("__frondsight")) delete world[name];
    migrations.push({ id: "test_later", sql: "create table frondsight.test_later (n int)" });
    try {
      await asleep(async wake => { const mine = ready().then(() => "ready"); expect(await Promise.race([mine, pause(1_000)])).toBe("nothing"); await wake(); expect(await mine).toBe("ready"); expect(await done()).toBe(1); });
    } finally { migrations.pop(); await admin("drop table if exists frondsight.test_later"); await admin("delete from frondsight.migrations where id = 'test_later'"); }
  }, 20_000);
});

it("takes a pooler without room for a database that is away, and not one that knows nobody of this name", () => {
  const gone = ["query_wait_timeout", "no more connections allowed (max_client_conn)", "server login has been failing, try again later (server_login_retry)", "server conn crashed?", "pgbouncer cannot connect to server", "client_login_timeout (server down)",
    "timeout expired", "(EMAXCONN) max client connections reached, limit: 200", "(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15", "(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 60000ms", "(EDBHANDLEREXITED) connection to database closed", "(ECIRCUITBREAKER) too many authentication failures, new connections are temporarily blocked"];
  for (const message of gone) expect(isLost(Object.assign(new Error(message), { code: "08P01" })), message).toBe(true);
  expect(isLost(Object.assign(new Error("terminating connection due to idle-in-transaction timeout"), { code: "25P03" }))).toBe(true);
  for (const message of ["(ENOTFOUND) tenant/user postgres.abcd not found", "no such user: jo", "no such database: shop", "password authentication failed"]) expect(isLost(Object.assign(new Error(message), { code: "08P01" })), message).toBe(false);
});

it("keeps fewer connections where there can be many of this process", () => {
  expect(poolSize()).toBe(10); process.env.VERCEL = "1"; expect(poolSize()).toBe(5);
  process.env.DATABASE_POOL_SIZE = "3"; try { expect(poolSize()).toBe(3); } finally { delete process.env.DATABASE_POOL_SIZE; }
});
