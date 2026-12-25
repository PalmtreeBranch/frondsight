import { stat, statfs } from "node:fs/promises";
import { failingChores } from "./chores/soon.ts";
import { one, sql } from "./core/db.ts";
import { bytes, clock, date, several } from "./format.ts";
import { tellOperator } from "./operator-notes.ts";

/** The files of the app. The second one is where deploy/hosted shows the disk of the database, which can be another one. */
const places = () => [process.env.DATA_DIR || ".data", "/disk"];
/** In percent. The second one is the last call. */
const FULL = [70, 85];
/** A backup is made every day, and may begin a little later than the day before. */
const LATE = 26;
/** In minutes. The database tries again by itself, so a storage that was away for a moment is nobody's business. */
const PATIENCE = 15;

/** Forgets what is fine again, so that it is told the next time. What was not sent yet still goes out, because it did happen. */
const fine = (key: string) => sql("delete from frondsight.operator_notes where key = $1 and sent_at is not null", [key]);
/** The same text is told once. The number of days makes it another one every day, for as long as nobody has done anything. */
const since = (at: Date, hours: number) => `${date(at, "UTC")}, ${clock(at, "UTC")} UTC${hours < 24 ? "" : `, ${several(Math.floor(hours / 24), "day")} ago`}`;

async function disks() {
  const seen = new Set<number>();
  for (const place of places()) {
    const [folder, disk] = await Promise.all([stat(/*turbopackIgnore: true*/ place), statfs(/*turbopackIgnore: true*/ place)]).catch(() => []);
    if (!folder || !disk || seen.has(folder.dev)) continue;
    seen.add(folder.dev);
    // As df counts: what is kept for root is no room for the database.
    const used = disk.blocks - disk.bfree, share = used / (used + disk.bavail) * 100;
    for (const limit of FULL) {
      const key = `disk ${place} ${limit}`;
      if (share >= limit) await tellOperator(key, `A disk of this server is more than ${limit}% full. It has ${bytes(disk.blocks * disk.bsize)} in all, and holds ${place === "/disk" ? "the database" : "the files of the app, and most likely the database"}. When it is full, the database stops and page views are lost. docs/service.md says how to make room.`);
      // Around the limit it would be told again and again.
      else if (share < limit - 5) await fine(key);
    }
  }
}

/** Whoever makes a backup notes it with one line of SQL, which stands in docs/service.md. deploy/hosted does it by itself. */
async function backups() {
  const last = await one<{ at: Date | null; first: Date; hours: number }>("select at, first, extract(epoch from now() - coalesce(at, first))::float8 / 3600 as hours from (select (select until from frondsight.leases where name = 'backup') as at, (select min(ran_at) from frondsight.migrations) as first) x");
  if (!last || last.hours <= LATE) return void (await fine("backup"));
  await tellOperator("backup", last.at ? `The last backup is from ${since(last.at, last.hours)}. docs/service.md says how to find out why.` : `There is no backup yet. The service began on ${since(last.first, last.hours)}.`);
}

async function archive() {
  const log = await one<{ failing: boolean; at: Date | null; hours: number }>(
    `select last_failed_time > coalesce(last_archived_time, '-infinity') and coalesce(last_archived_time, stats_reset, '-infinity') < now() - interval '${PATIENCE} minutes' as failing, last_archived_time as at, extract(epoch from now() - last_archived_time)::float8 / 3600 as hours from pg_stat_archiver`);
  if (!log?.failing) return void (await fine("archive"));
  await tellOperator("archive", `What the database writes down no longer reaches the storage for the backups${log.at ? `. The last part arrived on ${since(log.at, log.hours)}` : ", and has never done so"}. A restore cannot go further than that, and what waits fills the disk. docs/service.md says how to find out why.`);
}

/** Small work for the whole install that goes wrong again and again. What goes wrong for one site stands on a page of that site. */
async function chores() {
  const failing = await failingChores();
  await sql("delete from frondsight.operator_notes where key like 'chore %' and key <> all($1) and sent_at is not null", [failing.map(({ id }) => `chore ${id}`)]);
  for (const { id, error, okAt } of failing) await tellOperator(`chore ${id}`, `Work in the background goes wrong again and again. Its name is "${id}", and it says: ${error} ${okAt ? `It last went well on ${date(okAt, "UTC")}, ${clock(okAt, "UTC")} UTC` : "It never went well"}. It is tried again by itself, and docs/service.md says what it does.`);
}

/** Tells the operator before the disk is full, when a restore would no longer bring back what it should, and when some work never succeeds. Care asks once an hour. */
export async function watchServer(): Promise<void> {
  const managed = process.env.MANAGED_DB?.trim().toLowerCase() === "on";
  const checks = managed ? [chores] : [disks, backups, archive, chores];
  for (const look of checks) await look().catch(error => console.error("[frondsight] could not look after the server:", error instanceof Error ? error.message : error));
}
