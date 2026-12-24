import { stat, statfs } from "node:fs/promises";

/** The files of the app. The second one is where deploy/hosted shows the disk of the database, which can be another one. */
const places = () => [process.env.DATA_DIR || ".data", "/disk"];

export interface Disk { place: string; /** In bytes. */ size: number; /** How much of it is used, in percent. */ share: number }
/** Every disk that this process can see, each of them once. None where the app keeps no files. */
export async function disks(): Promise<Disk[]> {
  const seen = new Set<number>(), found: Disk[] = [];
  for (const place of places()) {
    const [folder, disk] = await Promise.all([stat(/*turbopackIgnore: true*/ place), statfs(/*turbopackIgnore: true*/ place)]).catch(() => []);
    if (!folder || !disk || seen.has(folder.dev)) continue;
    seen.add(folder.dev);
    // As df counts: what is kept for root is no room for the database.
    const used = disk.blocks - disk.bfree;
    found.push({ place, size: disk.blocks * disk.bsize, share: used / (used + disk.bavail) * 100 });
  }
  return found;
}
