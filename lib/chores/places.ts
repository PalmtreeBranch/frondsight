import { randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { hosted } from "../core/env.ts";
import { callOut, OutsideProblem } from "../core/outside.ts";
import { lookAgain, monthsIn, openPlaces, partFile, partIn, placesFile, placesFolder, placesSetting, settingsProblem, type Part } from "../places/file.ts";
import { openMmdb } from "../places/mmdb.ts";
import type { Chore } from "./types.ts";

/**
 * Fetches DB-IP City Lite once a month: 60 MB, 125 MB on the disk. It comes in pieces, because one run has twenty seconds and a
 * slow line needs longer, and what is there is not fetched again after a restart. Nothing of it stays in memory. The old file
 * goes on until the new one is whole, was tried and has its name. While this month's file is there, nobody is asked for anything.
 */
const HOST = "download.db-ip.com", PIECE = 2_000_000, LARGEST = 400_000_000, HOUR = 3_600_000;
/** How long a run goes on asking for pieces, and how long one may take. Both together stay below the twenty seconds. */
const ASKING = 8_000, WAIT = 10_000;
/** What Linux calls a disk that is memory. */
const TMPFS = 0x01021994;

const problem = (text: string) => new Error(`The file of places could not be fetched. ${text}`);
const monthOf = (now: Date, back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);

/** `bytes` is what will be written, and some more. */
async function enoughRoom(folder: string, bytes: number) {
  const { type, bavail, bsize } = await statfs(folder);
  if (hosted() && type === TMPFS) throw problem(`The folder ${folder} is memory: the file would take the room of the server itself, and be gone after a restart. Give it a volume of its own.`);
  if (bavail * bsize < bytes) throw problem(`There is not enough room in ${folder}. It takes 250 MB more while a new file is made, and 130 MB in the end.`);
}

/** Fetches what is missing. "absent" when DB-IP has no file for this month, "more" when the time of this run is up. */
async function fetchPieces(folder: string, month: string, signal: AbortSignal): Promise<Part | "absent" | "more"> {
  const start = performance.now();
  let part = partIn(folder, month);
  if (!part) await enoughRoom(folder, 250_000_000);
  for (let first = true; !part || part.size < part.total; first = false) {
    if (!first && performance.now() - start > ASKING) return "more";
    const from = part?.size ?? 0, to = from + PIECE - 1;
    const answer = await callOut(`https://${HOST}/free/${placesFile(month)}.gz`, { ours: true, hosts: [HOST], headers: { range: `bytes=${from}-${to}` }, most: PIECE, timeout: WAIT, signal })
      .catch(error => { throw error instanceof OutsideProblem ? problem(`DB-IP: ${error.message}`) : error; });
    if (answer.status === 404 && !part) return "absent";
    const [, begin, end, total] = (/^bytes (\d+)-(\d+)\/(\d+)$/.exec(answer.headers.get("content-range") ?? "") ?? []).map(Number);
    // Pieces of two files make none. Should they have the same length, unpacking finds out.
    if (part && ([404, 416].includes(answer.status) || (answer.status === 206 && total && total !== part.total))) { await rm(part.path, { force: true }); throw problem("It was replaced at DB-IP in the meantime. The next try begins anew."); }
    if (answer.status !== 206 || begin !== from || !(total > 0 && total < LARGEST) || end !== Math.min(to, total - 1) || answer.body.length !== end - begin + 1) throw problem(`DB-IP did not send the piece that was asked for, but an answer with status ${answer.status}.`);
    part ??= { path: join(folder, partFile(month, total)), month, size: 0, total };
    // At its own place, and nothing is cut off: when two fetch at the same time, both write the same.
    const file = await open(part.path, constants.O_RDWR | constants.O_CREAT);
    try { await file.write(answer.body, 0, answer.body.length, from); } finally { await file.close(); }
    part.size = end + 1;
  }
  // Unpacking wants most of a run for itself.
  return performance.now() - start > ASKING / 2 ? "more" : part;
}

/** Whether a file is there that can be opened and answers. */
function works(path: string): boolean {
  try { const db = openMmdb(path); try { return db.type.startsWith("DBIP-City") && db.get("8.8.8.8")?.record?.country?.iso_code === "US"; } finally { db.close(); } } catch { return false; }
}

/** Unpacks it beside the old file, tries it, and only then gives it its name. */
async function unpack(folder: string, part: Part, signal: AbortSignal) {
  await enoughRoom(folder, 150_000_000);
  const path = join(folder, placesFile(part.month)), fresh = `${path}.${randomUUID()}.new`;
  let size = 0;
  const limit = new Transform({ transform(chunk, _, done) { size += chunk.length; done(size > LARGEST ? new Damaged("it is far larger than it should be") : null, chunk); } });
  try {
    await pipeline(createReadStream(part.path), createGunzip(), limit, createWriteStream(fresh), { signal });
    const file = await open(fresh, "r+");
    try { await file.sync(); } finally { await file.close(); }
    if (!works(fresh)) throw new Damaged("it does not answer as it should");
    await rename(fresh, path);
  } catch (error) {
    // Somebody else was quicker with the same file, and has cleaned up behind them.
    if (works(path)) return;
    if (signal.aborted) throw problem("Unpacking it took too long.");
    if (!(error instanceof Damaged) && !(error as NodeJS.ErrnoException).code?.startsWith("Z_")) throw error;
    // These pieces make no file, so the next try begins anew.
    await rm(part.path, { force: true });
    throw problem(`What came is damaged (${(error as Error).message}). The next try begins anew.`);
  } finally { await rm(fresh, { force: true }); }
}
class Damaged extends Error {}

/** Takes away older months, and what a crash left behind. */
async function tidy(folder: string) {
  const newest = monthsIn(folder)[0];
  for (const name of await readdir(folder)) {
    const path = join(folder, name), month = /^dbip-city-lite-(\d{4}-\d{2})\./.exec(name)?.[1];
    if (!month) continue;
    if (name.endsWith(".new") ? Date.now() - (await stat(path).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs > HOUR : newest && (month < newest || (month === newest && name.endsWith(".part")))) await rm(path, { force: true });
  }
}

interface State {
  /** The types of all files that places were ever read from. Their credit stays for as long as the visits do. */ used?: string[];
  /** Months that DB-IP had no file for, and when it was asked. */ absent?: Record<string, string>;
}

async function fetchPlaces(state: Partial<State>, now: Date, signal: AbortSignal): Promise<{ absent: Record<string, string>; again?: number }> {
  const folder = placesFolder();
  if (!folder) throw new Error(settingsProblem()!);
  await mkdir(folder, { recursive: true });
  const months = [monthOf(now, 0), monthOf(now, 1)], absent = Object.fromEntries(Object.entries(state.absent ?? {}).filter(([month]) => months.includes(month)));
  // One that can no longer be read is fetched again.
  const have = monthsIn(folder).find(month => works(join(folder, placesFile(month))));
  // The new file comes in the morning of the first. Until then, and for a start on that day, there is the one of last month.
  for (const month of months) {
    if (have && have >= month) break;
    if (now.getTime() - Date.parse(absent[month] ?? "1970-01-01") < 24 * HOUR) continue;
    const part = await fetchPieces(folder, month, signal);
    if (part === "absent") { absent[month] = now.toISOString(); continue; }
    if (part === "more") return { absent, again: 0 };
    await unpack(folder, part, signal);
    delete absent[month];
    lookAgain();
    break;
  }
  await tidy(folder);
  if (!monthsIn(folder).length) throw problem("DB-IP has none for this month and none for the last one.");
  return { absent };
}

/** It looks every ten minutes, so that a setting that was just made does something soon. DB-IP is asked at most once a day for a file that is not there yet. */
export const places: Chore<State> = {
  id: "places", everyMinutes: 10, outside: true, sites: null,
  async run(_site, { state, now, signal }) {
    let used = Array.isArray(state.used) ? state.used : [], done: { absent?: Record<string, string>; again?: number } = {};
    if (placesSetting() === "dbip") done = await fetchPlaces(state, now, signal).catch(error => {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      throw code === "ENOSPC" ? problem("The disk of DATA_DIR is full.") : /^(EACCES|EPERM|EROFS|ENOTDIR|EEXIST)$/.test(code) ? problem(`The folder ${placesFolder()} cannot be written.`) : error;
    });
    const type = openPlaces()?.type.slice(0, 100);
    if (type && !used.includes(type)) used = [...used, type].slice(-10);
    return { state: { used, ...(done.absent ? { absent: done.absent } : {}) }, again: done.again };
  },
};
