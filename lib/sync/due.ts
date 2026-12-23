/** Reads the databases of a hosted install in the background, each when its turn has come. The pages only ask for it. */
import { COLLECT_DAYS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { isBusy } from "../core/gate.ts";
import { standing } from "../workspace/standing.ts";
import { inTurn } from "./connection.ts";
import { readSource } from "./run.ts";
import { DUE, UNFINISHED } from "./status.ts";

/** So many at once. That is one fewer than there are places, so somebody who sets a database up finds one. Those that take long never get the last one either: first reads, those that go on, and those that fail. */
const MOST = 3, LONG = 2;
/** The scheduler calls again when this is over, whether something still runs or not. */
const ROUND = 5_000;

interface Due { id: string; site_id: string; workspace: string; long: boolean }
/** Whatever has waited longest. Nobody is asked for a workspace that takes nothing in: the rest of the answer is in `standing`. */
const NEXT = `select * from (select s.id, s.site_id, w.id as workspace, ${UNFINISHED} as long, ${DUE} as due
    from frondsight.sources s join frondsight.sites t on t.id = s.site_id join frondsight.workspaces w on w.id = t.workspace_id
    where s.enabled and t.closed_at is null and w.closed_at is null and w.suspended_at is null and (w.ended_at is null or w.ended_at > $1::timestamptz - interval '${COLLECT_DAYS} days')
      and w.id <> all($2::uuid[]) and s.id <> all($3::uuid[])) t
  where due <= greatest($1::timestamptz, now()) and ($4 or not long) order by due, id limit 1`;

// The reads go on between two calls, and in whichever copy of this file they began.
interface Running { workspace: string; long: boolean; done: Promise<void> }
const holder = globalThis as unknown as { __frondsightReads?: Map<string, Running> };
const running = (holder.__frondsightReads ??= new Map());

function start({ id, site_id, workspace, long }: Due) {
  const done = inTurn({ id: site_id, workspace_id: workspace }, () => readSource(id)).then(() => {}, error => {
    // Its turn comes again. What went wrong with the database itself stands on the source, so this is about our own.
    if (!isBusy(error)) console.error("[frondsight] a connected database could not be read:", error instanceof Error ? error.message : error);
  }).finally(() => { running.delete(id); });
  running.set(id, { workspace, long, done });
}

/** Begins with what is due and goes on for some seconds, so that a place that becomes free is used at once. What still runs then ends by itself. */
export async function readDueSources(now: Date): Promise<void> {
  if (!hosted()) return;
  const began = Date.now(), tried: string[] = [];
  for (;;) {
    while (running.size < MOST) {
      const all = [...running.values()], time = new Date(now.getTime() + Date.now() - began);
      const next = await one<Due>(NEXT, [time, all.map(read => read.workspace), tried, all.filter(read => read.long).length < LONG]);
      if (!next) break;
      // Once in a call is enough, also for one that ends at once because somebody else reads it.
      tried.push(next.id);
      if ((await standing(next.workspace)).collects) start(next);
    }
    const left = began + ROUND - Date.now();
    if (!running.size || left <= 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([...[...running.values()].map(read => read.done), new Promise<void>(resolve => { timer = setTimeout(resolve, left); })]);
    clearTimeout(timer);
  }
}
