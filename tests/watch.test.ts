import { mkdtempSync, rmSync } from "node:fs";
import { stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, reset, sql, stop } from "./helpers.ts";
import { one } from "../lib/core/db.ts";
import { watchServer } from "../lib/watch.ts";

vi.mock("node:fs/promises", async original => { const real = await original<typeof import("node:fs/promises")>(); return { ...real, stat: vi.fn(real.stat), statfs: vi.fn(real.statfs) }; });
vi.mock("../lib/core/db.ts", async original => { const real = await original<typeof import("../lib/core/db.ts")>(); return { ...real, one: vi.fn(real.one) }; });

const here = mkdtempSync(join(tmpdir(), "watch-")), warn = vi.spyOn(console, "warn").mockImplementation(() => {}), wrong = vi.spyOn(console, "error").mockImplementation(() => {});
const real = { stat: vi.mocked(stat).getMockImplementation()!, statfs: vi.mocked(statfs).getMockImplementation()!, one: vi.mocked(one).getMockImplementation()! };
let off = () => {};
beforeEach(async () => { await reset(); off = hostedOn({ DATA_DIR: here }); await backedUp(1); disks({ [here]: [10] }); archiver({}); });
afterEach(() => { off(); vi.clearAllMocks(); vi.mocked(stat).mockImplementation(real.stat); vi.mocked(statfs).mockImplementation(real.statfs); vi.mocked(one).mockImplementation(real.one); });
afterAll(async () => { rmSync(here, { recursive: true }); await stop(); });

const hours = (n: number) => inDays(-n / 24);
const backedUp = (ago: number) => sql("insert into frondsight.leases (name, holder, until) values ('backup', 'test', $1) on conflict (name) do update set until = excluded.until", [hours(ago)]);
/** How full each place is in percent, and on which disk it lies. A disk of 100 blocks more, which only root may fill. */
function disks(places: Record<string, [full: number, disk?: number]>) {
  const missing = () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" })), of = (place: unknown) => places[String(place)];
  vi.mocked(stat).mockImplementation((async (place: unknown) => (of(place) ? { dev: of(place)[1] ?? 1 } : missing())) as never);
  vi.mocked(statfs).mockImplementation((async (place: unknown) => (of(place) ? { bsize: 1_048_576, blocks: 102_400, bfree: 102_400 - of(place)[0] * 1_000, bavail: 100_000 - of(place)[0] * 1_000 } : missing())) as never);
}
/** What Postgres says about its archiver. The database of the tests keeps no archive. */
function archiver(row: { failed?: number; archived?: number; reset?: number }) {
  const at = (ago?: number) => (ago === undefined ? "null::timestamptz" : `now() - ${ago} * interval '1 minute'`);
  vi.mocked(one).mockImplementation(((text: string, values?: unknown[]) => real.one(text.replace(/pg_stat_archiver$/, `(select ${at(row.failed)} as last_failed_time, ${at(row.archived)} as last_archived_time, ${at(row.reset ?? 60)} as stats_reset) x`), values)) as never);
}
const notes = async () => (await sql("select key, text from frondsight.operator_notes order by key")).map(note => `${note.key}: ${note.text}`.replaceAll(here, "HERE"));
const mailed = () => sql("update frondsight.operator_notes set sent_at = now()");
const told = () => warn.mock.calls.length;

describe("watching the server", () => {
  it("has nothing to say while everything is fine, on a computer as it is", async () => {
    vi.mocked(stat).mockImplementation(real.stat); vi.mocked(statfs).mockImplementation(async place => ({ ...(await real.statfs(place)), blocks: 100, bfree: 50, bavail: 50 }) as never); vi.mocked(one).mockImplementation(real.one);
    await watchServer(); expect(await notes()).toEqual([]); expect(wrong).not.toHaveBeenCalled();
    // The name of the disk is only there in deploy/hosted, and the folder of the app may not be there yet.
    disks({}); await watchServer(); expect(await notes()).toEqual([]); expect(wrong).not.toHaveBeenCalled();
  });

  it("tells of a disk at 70 and at 85 percent, once each, and again when it fills up a second time", async () => {
    const seventy = "disk HERE 70: A disk of this server is more than 70% full. It has 100 GB in all, and holds the files of the app, and most likely the database. When it is full, the database stops and page views are lost. docs/service.md says how to make room.", eighty = seventy.replace("disk HERE 70", "disk HERE 85").replace("70%", "85%");
    disks({ [here]: [69.9] }); await watchServer(); expect(await notes()).toEqual([]);
    disks({ [here]: [70] }); await watchServer(); expect(await notes()).toEqual([seventy]); expect(told()).toBe(1);
    disks({ [here]: [84] }); await watchServer(); await mailed(); await watchServer(); expect(told()).toBe(1);
    disks({ [here]: [86] }); await watchServer(); expect(await notes()).toEqual([seventy, eighty]); expect(told()).toBe(2); await mailed();
    // Up and down around the limit is one story.
    disks({ [here]: [81] }); await watchServer(); disks({ [here]: [86] }); await watchServer(); expect(told()).toBe(2);
    disks({ [here]: [66] }); await watchServer(); expect(await notes()).toEqual([seventy]);
    disks({ [here]: [20] }); await watchServer(); expect(await notes()).toEqual([]);
    disks({ [here]: [90] }); await watchServer(); expect(told()).toBe(4);
    // Nobody has read of it yet, so it stays until the mail has gone out.
    disks({ [here]: [20] }); await watchServer(); expect(await notes()).toHaveLength(2); await mailed(); await watchServer(); expect(await notes()).toEqual([]);
  });

  it("tells of small work that keeps going wrong, with what it said, and is quiet once it works again", async () => {
    await insert("sites", { id: "s1", name: "One", workspace_id: (await insert("workspaces", { name: "W" })).id });
    const chore = (id: string, failed: number, site: string | null = null, ok: Date | null = null) => insert("chores", { id, site_id: site, failed, error: `${id} is broken.`, ok_at: ok, next_at: hours(0) });
    await chore("rates", 2); await chore("places", 9, "s1"); await watchServer(); expect(await notes()).toEqual([]);
    // What goes wrong for one site is said on a page of that site.
    await sql("update frondsight.chores set failed = 3 where id = 'rates'"); await watchServer();
    expect(await notes()).toEqual([`chore rates: Work in the background goes wrong again and again. Its name is "rates", and it says: rates is broken. It never went well. It is tried again by itself, and docs/service.md says what it does.`]);
    await mailed(); await watchServer(); expect(told()).toBe(1);
    await sql("update frondsight.chores set failed = 0, ok_at = '2026-12-01T10:05:00Z' where id = 'rates'"); await watchServer(); expect(await notes()).toEqual([]);
    await sql("update frondsight.chores set failed = 4 where id = 'rates'"); await watchServer(); expect(await notes()).toEqual([expect.stringContaining("It last went well on 1 Dec 2026, 10:05 UTC.")]); expect(told()).toBe(2);
  });

  it("looks at the disk of the database when that is another one, and at the same disk only once", async () => {
    disks({ [here]: [90, 1], "/disk": [90, 1] }); await watchServer(); expect((await notes()).map(note => note.split(":")[0])).toEqual(["disk HERE 70", "disk HERE 85"]);
    await sql("delete from frondsight.operator_notes"); disks({ [here]: [10, 1], "/disk": [75, 2] }); await watchServer();
    expect(await notes()).toEqual(["disk /disk 70: A disk of this server is more than 70% full. It has 100 GB in all, and holds the database. When it is full, the database stops and page views are lost. docs/service.md says how to make room."]);
  });

  it("counts the way df does: what only root may fill is no room", async () => {
    vi.mocked(statfs).mockImplementation((async () => ({ bsize: 4_096, blocks: 1_000, bfree: 350, bavail: 270 })) as never);
    await watchServer(); expect((await notes()).map(note => note.split(":")[0])).toEqual(["disk HERE 70"]);
  });

  it("tells when the last backup is older than 26 hours, every day anew", async () => {
    await backedUp(25.9); await watchServer(); expect(await notes()).toEqual([]);
    await backedUp(26.1); await watchServer(); expect(await notes()).toEqual([expect.stringMatching(/^backup: The last backup is from \d{1,2} \w{3} \d{4}, \d\d:\d\d UTC, 1 day ago\. docs\/service\.md says how to find out why\.$/)]);
    await watchServer(); expect(told()).toBe(1); await mailed(); await watchServer(); expect(told()).toBe(1);
    await backedUp(49); await watchServer(); expect((await notes())[0]).toContain("2 days ago"); expect(told()).toBe(2); expect((await sql("select sent_at from frondsight.operator_notes"))[0].sent_at).toBeNull();
    await mailed(); await backedUp(0); await watchServer(); expect(await notes()).toEqual([]);
  });

  it("gives a new service a day, and then asks for the first backup", async () => {
    await sql("delete from frondsight.leases"); const [{ ran_at: ran }] = await sql("select min(ran_at) as ran_at from frondsight.migrations");
    try {
      await sql("update frondsight.migrations set ran_at = $1", [hours(20)]); await watchServer(); expect(await notes()).toEqual([]);
      await sql("update frondsight.migrations set ran_at = $1", [hours(75)]); await watchServer(); expect(await notes()).toEqual([expect.stringMatching(/^backup: There is no backup yet\. The service began on \d{1,2} \w{3} \d{4}, \d\d:\d\d UTC, 3 days ago\.$/)]);
    } finally { await sql("update frondsight.migrations set ran_at = $1", [ran]); }
  });

  it("tells when the archive falls behind, and not when the storage was away for a moment", async () => {
    archiver({ failed: 1, archived: 10 }); await watchServer(); archiver({ failed: 20, archived: 19 }); await watchServer(); archiver({ failed: 1, reset: 5 }); await watchServer(); archiver({ archived: 5_000 }); await watchServer(); expect(await notes()).toEqual([]);
    archiver({ failed: 1, archived: 20 }); await watchServer(); expect(await notes()).toEqual([expect.stringMatching(/^archive: What the database writes down no longer reaches the storage for the backups\. The last part arrived on \d{1,2} \w{3} \d{4}, \d\d:\d\d UTC\. A restore cannot go further than that, and what waits fills the disk\. docs\/service\.md says how to find out why\.$/)]);
    await mailed(); archiver({ failed: 1, archived: 1_500 }); await watchServer(); expect((await notes())[0]).toContain("UTC, 1 day ago."); expect(told()).toBe(2);
    await mailed(); archiver({ failed: 3, archived: 2 }); await watchServer(); expect(await notes()).toEqual([]);
    archiver({ failed: 1, reset: 60 }); await watchServer(); expect((await notes())[0]).toContain("for the backups, and has never done so. A restore");
  });

  it("goes on with the rest when one look fails, and never fails itself", async () => {
    vi.mocked(one).mockImplementation(((text: string) => (/leases/.test(text) ? Promise.reject(new Error("the database is away")) : real.one(text.replace(/pg_stat_archiver$/, "(select now() as last_failed_time, null::timestamptz as last_archived_time, '-infinity'::timestamptz as stats_reset) x")))) as never);
    await insert("operator_notes", { key: "other", text: "x", sent_at: hours(1) });
    await watchServer(); expect((await notes()).map(note => note.split(":")[0])).toEqual(["archive", "other"]); expect(wrong).toHaveBeenCalledWith("[frondsight] could not look after the server:", "the database is away");
  });

  it("skips local disk, backup-lease, and archiver checks when MANAGED_DB=on", async () => {
    process.env.MANAGED_DB = "on";
    try {
      disks({ [here]: [95] }); await backedUp(100); archiver({ failed: 1, archived: 120 });
      await insert("chores", { id: "rates", site_id: null, failed: 4, error: "timeout", ok_at: null, next_at: hours(0) });
      await watchServer();
      expect((await notes()).map(note => note.split(":")[0])).toEqual(["chore rates"]);
    } finally { delete process.env.MANAGED_DB; }
  });
});
