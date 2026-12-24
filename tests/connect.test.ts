import { afterEach, describe, expect, it, vi } from "vitest";
import { close, connect, isNear, waysTo } from "../lib/core/connect.ts";
import { explainDatabaseError } from "../lib/core/pg-errors.ts";
import { openSource } from "../lib/sync/connection.ts";
import { columns, done, failure, leave, listen, questions, READY, row, WELCOME } from "./strangers.ts";

const modes = (address: string) => waysTo(address).map(way => new URL(way).searchParams.get("sslmode"));

it("encrypts a connection that leaves the network, also when nobody asked for it", () => {
  expect(modes("postgres://a:b@db.example.com:5432/x")).toEqual(["verify-full", "no-verify", "disable"]);
  expect(modes("postgres://a:b@8.8.8.8/x")).toEqual(["verify-full", "no-verify", "disable"]);
  for (const near of ["localhost", "db", "127.0.0.1", "10.1.2.3", "172.20.0.4", "192.168.1.9", "[::1]", "postgres.railway.internal", "host.docker.internal"]) expect(modes(`postgres://a:b@${near}:5432/x`), near).toEqual(["disable", "no-verify"]);
  expect(isNear("172.32.0.1")).toBe(false);
  expect(modes("postgres:///x?host=/var/run/postgresql")).toEqual(["disable", "no-verify"]);
});

it("reads sslmode the way psql does, and never weakens what was asked for", () => {
  expect(modes("postgres://a:b@db.example.com/x?sslmode=require")).toEqual(["verify-full", "no-verify"]);
  for (const strict of ["sslmode=verify-full", "sslmode=verify-ca", "sslmode=require&sslrootcert=/data/ca.crt", "sslmode=disable", "sslmode=no-verify", "ssl=true"]) { const address = `postgres://a:b@db.example.com/x?${strict}`; expect(waysTo(address)).toEqual([address]); }
  // A password with symbols that nobody encoded is left to the driver, which says what is wrong with it.
  expect(waysTo("postgres://a:p#ss/w@db.example.com:5432/x")).toHaveLength(1);
});

describe("a server that never hangs up", () => {
  afterEach(async () => { await leave(); vi.unstubAllEnvs(); });
  /** In the clear, as inside a network of your own. It answers `select 1` and nothing else, and it never closes a line. */
  const deaf = (welcome = WELCOME) => listen(socket => { socket.allowHalfOpen = true; questions(socket as never, question => {
    if (question === "startup") socket.write(welcome);
    else if (/^Q(begin|commit|rollback)/.test(question)) socket.write(Buffer.concat([done("BEGIN"), ...(question.includes(";") ? [done("SET")] : []), READY]));
    else if (question === "Qselect 1") socket.write(Buffer.concat([columns("a"), row("1"), done(), READY]));
  }); });
  const took = async (work: Promise<unknown>) => { const from = performance.now(); await work.catch(() => {}); return performance.now() - from; };
  it("holds nobody up for longer than two seconds", async () => {
    const { client } = await connect(`postgres://a:b@127.0.0.1:${await deaf()}/x`);
    expect(await took(close(client))).toBeLessThan(2_900);
    const refused = `postgres://a:b@127.0.0.1:${await deaf(failure("28P01", "no"))}/x?sslmode=disable`;
    expect(await took(connect(refused))).toBeLessThan(2_900);
    await expect(connect(refused)).rejects.toThrow("no");
  });
  it("does not have to answer a second time when it left a question open", async () => {
    vi.stubEnv("SOURCE_DEAF_URL", `postgres://a:b@127.0.0.1:${await deaf()}/x`);
    const reader = await openSource("SOURCE_DEAF_URL", -4_500);
    expect(await reader.read("select 1")).toEqual([{ a: "1" }]);
    // Half a second for the question, and none for taking it back.
    const from = performance.now();
    await expect(reader.read("select 2")).rejects.toThrow("Query read timeout");
    await expect(reader.read("select 1")).rejects.toThrow("Query read timeout");
    await reader.end();
    expect(performance.now() - from).toBeLessThan(1_500);
  });
});

describe("what to do about an error", () => {
  const said = (code: string, message: string, address: string) => { process.env.SOURCE_ERROR_URL = address; try { return explainDatabaseError(Object.assign(new Error(message), { code }), "SOURCE_ERROR_URL"); } finally { delete process.env.SOURCE_ERROR_URL; } };
  it("names the setting, and never the address in it", () => {
    for (const [code, message, clue] of [["ENOTFOUND", "getaddrinfo ENOTFOUND db.secret.example", /host was not found/], ["ECONNREFUSED", "connect ECONNREFUSED 10.0.0.9:5432", /Nothing answers/], ["3D000", 'database "secret" does not exist', /does not exist/], ["28P01", 'password authentication failed for user "secret"', /user name or password in SOURCE_ERROR_URL is wrong\.$/]] as const) {
      const text = said(code, message, "postgres://secret:secret@db.secret.example:5432/secret");
      expect(text).toMatch(clue); expect(text).not.toMatch(/secret|10\.0\.0\.9/);
    }
  });
  it("knows that a pooler can be the one who does not know the user", () => {
    for (const address of ["postgres://reader:x@aws-0-eu.pooler.supabase.com:5432/postgres", "postgres://reader:x@ep-cool-pooler.eu.aws.neon.tech/db", "postgres://reader:x@10.0.0.4:6432/db"]) expect(said("28P01", "password authentication failed", address)).toMatch(/pooler does not know this user yet.*direct address/);
    for (const message of ["Tenant or user not found", "(ENOTFOUND) tenant/user reader.secret not found"]) { const text = said("XX000", message, "postgres://reader:x@aws-0-eu.pooler.supabase.com:6543/postgres"); expect(text).toMatch(/frondsight_reader\.yourproject/); expect(text).not.toContain("secret"); }
  });
  it("says that a pooler is full, and not only a database", () => {
    for (const message of ["sorry, too many clients already", "no more connections allowed (max_client_conn)", "query_wait_timeout", "(EMAXCONN) max client connections reached, limit: 200", "max clients reached in session mode - max clients are limited to pool_size: 15"])
      expect(said("08P01", message, "postgres://reader:x@10.0.0.4:6432/db"), message).toBe("The database has no free connections right now.");
  });
});
