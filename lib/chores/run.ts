import { one, sql } from "../core/db.ts";
import { siteById } from "../core/sites.ts";
import { printable } from "../operator-notes.ts";
import { patiently } from "../query/ask.ts";
import { CHORES } from "./list.ts";
import type { Chore } from "./types.ts";

/** Work that only asks our own database, and work that calls somebody. The second mostly waits, so more of it can go on at once. */
export type Lane = "quick" | "outside";
const AT_ONCE: Record<Lane, number> = { quick: 2, outside: 6 };
const SECOND = 1_000, MINUTE = 60 * SECOND;
/** For how long a round begins something new, and how long one chore may take. A little later nobody waits for it any more. */
const TIMES = { round: 45 * SECOND, chore: 20 * SECOND, grace: 2 * SECOND };
/** How long nobody else takes a chore after its process has died. */
const DEAD = "10 minutes";

interface Turn { id: string; site_id: string | null; workspace_id: string | null; state: Record<string, unknown>; failed: number }

/**
 * Makes a row for every site that has something to do, and takes away those of sites that have nothing to do any more. The first
 * time comes at random within the time between two, or the daily work of a thousand sites would be due in the same minute, every
 * day. What stands for the whole install is done at once.
 */
async function enrol(chores: Chore[]) {
  for (const { id, sites, everyMinutes } of chores) {
    if (sites === null) { await sql("insert into frondsight.chores (id) values ($1) on conflict do nothing", [id]); continue; }
    await sql(`with wanted as materialized (select s.id from (${sites}) as q (id) join frondsight.sites s on s.id = q.id where s.closed_at is null group by s.id),
        gone as (delete from frondsight.chores c where c.id = $1 and c.site_id is not null and not exists (select 1 from wanted w where w.id = c.site_id))
      insert into frondsight.chores (id, site_id, next_at) select $1, w.id, now() + random() * $2::int * interval '1 minute' from wanted w
        where not exists (select 1 from frondsight.chores c where c.id = $1 and c.site_id = w.id) on conflict do nothing`, [id, everyMinutes]);
  }
}

/** Takes the one that has waited longest, of a workspace that nothing is being done for. It is put off right away, so one that brings the process down is not the first again after the start. */
const take = (ids: string[], busy: Iterable<string>) => one<Turn>(`with next as (
    select c.ctid, s.workspace_id from frondsight.chores c left join frondsight.sites s on s.id = c.site_id
    where c.id = any($1) and c.next_at <= now() and (s.workspace_id is null or s.workspace_id <> all($2::uuid[])) order by c.next_at, c.id limit 1 for update of c skip locked)
  update frondsight.chores c set last_at = now(), next_at = now() + interval '${DEAD}' from next where c.ctid = next.ctid returning c.id, c.site_id, next.workspace_id, c.state, c.failed`, [ids, [...busy]]);

/** Unless somebody asked for it again in the meantime. Then it comes as soon as they wanted. */
const NEXT = `next_at = case when next_at = last_at + interval '${DEAD}' then now() + $3::float8 * interval '1 minute' else least(next_at, now() + $3::float8 * interval '1 minute') end`;
const MINE = "id = $1 and site_id is not distinct from $2";

/** What stands in the table when it goes wrong. An error of our own database can have data in it, so it is only for whoever runs the install. */
function told(error: unknown, late: boolean): { shown: string; logged: string } {
  if (late) return { shown: "It took too long and was stopped.", logged: "it took too long and was stopped" };
  const text = printable(error instanceof Error ? error.message : String(error)).slice(0, 500) || "It failed without saying why.";
  return { shown: error instanceof Error && "severity" in error ? "Something went wrong here. It is tried again by itself." : text, logged: text };
}

async function once(chore: Chore, turn: Turn, times: typeof TIMES) {
  const site = turn.site_id === null ? null : await siteById(turn.site_id);
  // It was closed or deleted a moment ago.
  if (site === undefined) return void await sql(`delete from frondsight.chores where ${MINE}`, [turn.id, turn.site_id]);
  const end = new AbortController(), over = setTimeout(() => end.abort(new Error("The time is up.")), times.chore);
  let gone: NodeJS.Timeout | undefined;
  try {
    const work = patiently(() => chore.run(site, { state: turn.state, now: new Date(), signal: end.signal }), times.chore);
    const result = await Promise.race([work, new Promise<never>((_, stop) => { gone = setTimeout(() => stop(new Error("The time is up.")), times.chore + times.grace); })]);
    await sql(`update frondsight.chores set ok_at = now(), failed = 0, error = null, state = coalesce($4::jsonb, state), ${NEXT} where ${MINE}`, [turn.id, turn.site_id, result?.again ?? chore.everyMinutes, result?.state ? JSON.stringify(result.state) : null]);
  } catch (error) {
    const { shown, logged } = told(error, end.signal.aborted), failed = turn.failed + 1;
    // The first time says it all. After that only what concerns everybody is worth another line.
    if (!turn.failed || !site) console.error(printable(`[frondsight] ${turn.id}${site ? ` for ${site.id}` : ""}: ${logged}`));
    await sql(`update frondsight.chores set failed = $4, error = $5, ${NEXT} where ${MINE}`, [turn.id, turn.site_id, Math.min(1_440, chore.everyMinutes * 2 ** Math.min(failed, 20)), failed, shown]);
  } finally { clearTimeout(over); clearTimeout(gone); }
}

const enrolled = new Map<Lane, number>();

/** One round of a lane: whoever waited longest first, one at a time for a workspace. What is still due after that comes first in the next round. Returns how many were done. */
export async function runChores(lane: Lane, { chores = CHORES, times = TIMES, fresh = false }: { chores?: Chore[]; times?: typeof TIMES; /** Look for new sites right now, not once a minute. */ fresh?: boolean } = {}): Promise<number> {
  const began = performance.now(), mine = chores.filter(chore => !!chore.outside === (lane === "outside")), byId = new Map(mine.map(chore => [chore.id, chore]));
  if (!mine.length) return 0;
  if (fresh || began - (enrolled.get(lane) ?? -Infinity) > MINUTE) { await enrol(mine); enrolled.set(lane, began); }
  const busy = new Set<string>();
  let done = 0, line: Promise<unknown> = Promise.resolve();
  // One after the other, so that two never take something of the same workspace.
  const next = () => { const turn = line.then(async () => { const found = await take([...byId.keys()], busy); if (found?.workspace_id) busy.add(found.workspace_id); return found; }); line = turn.catch(() => {}); return turn; };
  const ends = await Promise.allSettled(Array.from({ length: AT_ONCE[lane] }, async () => {
    while (performance.now() - began < times.round) {
      const turn = await next();
      if (!turn) return;
      try { await once(byId.get(turn.id)!, turn, times); done++; } finally { if (turn.workspace_id) busy.delete(turn.workspace_id); }
    }
  }));
  // Only our own database can bring it here, and by now nothing is going on any more.
  for (const end of ends) if (end.status === "rejected") throw end.reason;
  return done;
}
