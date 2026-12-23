/** Who has seen which version. Kept with the person, so that opening it on one device takes the mark away on all of them. */
import { keepPref } from "../auth/prefs.ts";
import { one } from "../core/db.ts";
import { newer, releases } from "./news.ts";

const NAME = "news", seenBy = (memberId: string) => one<{ seen: string | null; since: Date }>("select prefs->>$2 as seen, created_at as since from frondsight.members where id = $1", [memberId, NAME]);

/** Whether somebody has not opened the newest version yet. Whoever came on its day or later has nothing to catch up on. */
export async function newsFor(memberId: string): Promise<boolean> {
  const [newest] = releases(), row = newest && (await seenBy(memberId));
  return !!row && (row.seen ? newer(newest.version, row.seen) : row.since.toISOString().slice(0, 10) < newest.day);
}
/** While two versions run side by side, the older one takes nothing back. */
export async function sawNews(memberId: string): Promise<void> {
  const [newest] = releases(), row = newest && (await seenBy(memberId));
  if (row && (!row.seen || newer(newest.version, row.seen))) await keepPref(memberId, NAME, newest.version);
}
