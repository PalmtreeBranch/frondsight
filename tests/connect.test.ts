import { describe, expect, it } from "vitest";
import { isNear, waysTo } from "../lib/core/connect.ts";
import { explainDatabaseError } from "../lib/core/pg-errors.ts";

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
    expect(said("XX000", "Tenant or user not found", "postgres://reader:x@aws-0-eu.pooler.supabase.com:6543/postgres")).toMatch(/frondsight_reader\.yourproject/);
  });
});
