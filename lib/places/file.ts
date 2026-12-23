import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { openMmdb, type Mmdb } from "./mmdb.ts";
import { isPlaceHost, type PlaceHost } from "./place.ts";

/**
 * Which file knows where an address is, and the open one. PLACES is empty, or `dbip` for DB-IP City Lite, which
 * lib/chores/places.ts fetches every month, or the path of an .mmdb file of your own. The folder is on a disk that several
 * processes share: one fetches, and those that count visits read. Whoever replaces a file writes the new one beside it and renames it.
 */
export const placesSetting = (): string => { const said = process.env.PLACES?.trim() ?? ""; return /^(off|none|no|false|0)$/i.test(said) ? "" : /^dbip$/i.test(said) ? "dbip" : said; };
export const placesFolder = (): string | null => { const dir = process.env.DATA_DIR || (process.env.NODE_ENV === "production" ? "" : ".data"); return dir ? join(dir, "places") : null; };
/** The network in front whose headers say where a visitor is. Named by hand, because from anybody else these headers are free text. */
export function placeHeaders(): PlaceHost | null { const name = (process.env.PLACE_HEADERS ?? "").trim().toLowerCase(); return isPlaceHost(name) ? name : null; }

export const placesFile = (month: string) => `dbip-city-lite-${month}.mmdb`;
/** The months whose files are in the folder, the newest first. */
export const monthsIn = (folder: string): string[] => { try { return readdirSync(folder).flatMap(name => /^dbip-city-lite-(\d{4}-\d{2})\.mmdb$/.exec(name)?.[1] ?? []).sort().reverse(); } catch { return []; } };
/** A download that is not finished. Its name says what it will be, so whoever goes on with it needs no other memory. */
export interface Part { path: string; month: string; /** Bytes that are there. */ size: number; /** Bytes of all of it. */ total: number }
export const partFile = (month: string, total: number) => `dbip-city-lite-${month}.${total}.part`;
export function partIn(folder: string, month?: string): Part | null {
  try {
    for (const name of readdirSync(folder)) {
      const [, of, total] = /^dbip-city-lite-(\d{4}-\d{2})\.(\d+)\.part$/.exec(name) ?? [], path = join(folder, name);
      if (of && (!month || of === month)) return { path, month: of, size: statSync(path).size, total: Number(total) };
    }
  } catch { /* nothing there yet, or just finished by somebody else */ }
  return null;
}

/** What is wrong with the two settings, for the log at the start and for Settings. FrondSight goes on without: then only countries are known. */
export function settingsProblem(): string | null {
  const said = process.env.PLACE_HEADERS?.trim();
  if (said && !placeHeaders()) return `PLACE_HEADERS is "${said.slice(0, 40)}". It can be vercel, cloudflare, cloudfront or bunny. Such headers are not read until then.`;
  if (placesSetting() === "dbip" && !placesFolder()) return "PLACES=dbip needs a folder that is still there after a restart. Set DATA_DIR.";
  return null;
}

interface Held { db?: Mmdb; /** The open file: its path, number, size and time. */ file?: string; next: number; /** A lookup went wrong since it was opened. */ failed?: boolean; problem?: string; told?: string }
const holder = globalThis as unknown as { __frondsightPlaces?: Held }, held = (): Held => (holder.__frondsightPlaces ??= { next: 0 });
const LOOK = 60_000;

/** Settings shows it until it is over. The log says it once for every file. */
function trouble(it: Held, file: string, why: string) {
  it.problem = `The file of places cannot be read. ${why}`;
  if (it.told !== file) console.warn(`[frondsight] ${it.problem} Until then, visits are counted ${it.db ? "with the one from before, as far as that goes" : "without a region and a city"}.`);
  it.told = file;
}
function look(it: Held, setting: string) {
  const folder = placesFolder(), month = setting === "dbip" && folder ? monthsIn(folder)[0] : undefined, path = setting !== "dbip" ? setting : month && join(folder!, placesFile(month));
  // Without a new file, the one that is open goes on, even when somebody has taken it away.
  if (!path) return;
  let file = path;
  try {
    const { ino, size, mtimeMs } = statSync(path);
    file = `${path} ${ino} ${size} ${mtimeMs}`;
    if (!it.db || it.file !== file || it.failed) {
      const db = openMmdb(path);
      it.db?.close();
      Object.assign(it, { db, file, failed: false });
    }
    it.problem = undefined;
  } catch (error) { trouble(it, file, (error as NodeJS.ErrnoException).code === "ENOENT" ? `PLACES is "${setting}", and there is no such file. It can be dbip, or the path of an .mmdb file.` : (error as Error).message); }
}

/**
 * The open file, or null while there is none. Once a minute it looks whether there is a newer one, or whether this one changed,
 * and opens it, which takes about a millisecond. 4 MB of it are in memory.
 */
export function openPlaces(): Mmdb | null {
  const setting = placesSetting();
  if (!setting) return null;
  const it = held(), now = performance.now();
  if (now >= it.next) { it.next = now + LOOK; look(it, setting); }
  return it.db ?? null;
}
/** After a new file was put there by this very process. */
export const lookAgain = () => { held().next = 0; };
/** What is wrong with the file that this process reads. */
export const fileProblem = (): string | null => (openPlaces(), held().problem ?? null);
/** A lookup broke off. The file is opened again at the next look. Nothing says for which address it was. */
export function lookupFailed(error: unknown) { const it = held(); it.failed = true; trouble(it, it.file ?? "", error instanceof Error ? error.message : "It broke off."); }
