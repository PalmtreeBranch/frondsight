import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin } from "./helpers.ts";

const script = readFileSync(join(import.meta.dirname, "../deploy/hosted/postgres/backup.sh"), "utf8"), part = (name: string) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, "m").exec(script)![0];
const HOUR = 3600_000, hourOf = (at: number) => new Date(at).getUTCHours();
let folder = "", life = 0, started = 0;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "frondsight-backup-")); writeFileSync(join(folder, "pgbackrest"), `#!/bin/sh\ncat "${folder}/info"\n`); chmodSync(join(folder, "pgbackrest"), 0o755);
  [{ life, started }] = (await admin("select ('x' || left(pg_walfile_name(pg_current_wal_lsn()), 8))::bit(32)::int as life, (extract(epoch from pg_postmaster_start_time()) * 1000)::float8 as started")).rows;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

interface Made { type?: "full" | "incr"; began: number; life?: number }
const listed = ({ type = "full", began, life: own = life }: Made) => ({ type, error: false, timestamp: { start: Math.floor(began / 1000), stop: Math.floor(began / 1000) + 5 }, archive: { stop: `${own.toString(16).padStart(8, "0")}0000000000000002` } });
/** What backup.sh wants to make now, with these backups in the storage, when the nights begin at this hour. */
function dueAt(hour: number, ...made: Made[]): string {
  writeFileSync(join(folder, "info"), JSON.stringify(made.length ? [{ name: "main", backup: made.map(listed) }] : []));
  const { hostname, port, username, password, pathname } = new URL(process.env.TEST_DATABASE_URL!);
  return execFileSync("bash", ["-c", `set -euo pipefail\n${part("ask")}\n${part("due")}\ndue`], { encoding: "utf8", env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, BACKUP_HOUR: String(hour), PGHOST: hostname, PGPORT: port || "5432", PGUSER: username, PGPASSWORD: password, PGDATABASE: pathname.slice(1) } }).trim();
}
const due = (...made: Made[]) => dueAt(hourOf(Date.now()), ...made);

describe.skipIf(spawnSync("psql", ["--version"]).status !== 0)("which backup is due", () => {
  it("is a whole one as long as there is none, and once a week, and nothing right after one", () => {
    const now = Date.now();
    expect(due()).toBe("full"); expect(due({ began: now })).toBe(""); expect(due({ began: now - 26 * HOUR }, { type: "incr", began: now })).toBe("");
    expect(due({ began: now - 25 * HOUR })).toBe("incr"); expect(due({ began: now - 8 * 24 * HOUR }, { type: "incr", began: now - 25 * HOUR })).toBe("full");
  });
  it("is one at once after a restore, because the database began a new life", () => { expect(due({ began: Date.now(), life: life + 1 })).toBe("incr"); });
  it("is one at once when the database was started since the last one, because what was written before can lie in another storage", () => {
    // Of the same night, as far as the clock goes.
    const night = hourOf(started - 2000), before = { began: started - 2000 };
    expect(dueAt(night, before)).toBe("incr"); expect(dueAt(night, before, { type: "incr", began: Date.now() })).toBe("");
  });
});
