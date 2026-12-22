import { expect, it } from "vitest";
import { isNear, waysTo } from "../lib/core/connect.ts";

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
