/** Asks Stripe in the background what is new, for the sites of a hosted install whose turn has come. The pages only ask for a turn. */
import { COLLECT_DAYS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { standing } from "../workspace/standing.ts";
import { hide } from "./client.ts";
import { readStripe, stripeMinutes } from "./run.ts";

/** So many at once, and so many of them that have a long way to go, so that a large account never holds up what is new for everybody else. */
const MOST = 4, LONG = 2;
/** The scheduler calls again when this is over, whether something still runs or not. */
const ROUND = 5_000;

interface Due { site_id: string; workspace: string; long: boolean }
/**
 * Whatever has waited longest, and one at a time for a workspace. Whoever asks for a turn by hand waits from the last time it
 * worked, so nobody gets ahead by asking often. After failures it takes twice as long each time, up to a day. The rest of
 * the answer whether a workspace takes anything in is in `standing`.
 */
const NEXT = `select c.site_id, w.id as workspace, c.stage is not null or c.counts ? 'more' as long
  from frondsight.stripe_connections c join frondsight.sites t on t.id = c.site_id join frondsight.workspaces w on w.id = t.workspace_id
  where t.closed_at is null and w.closed_at is null and w.suspended_at is null and (w.ended_at is null or w.ended_at > $1::timestamptz - interval '${COLLECT_DAYS} days')
    and w.id <> all($2::uuid[]) and c.site_id <> all($3::text[]) and ($4 or not (c.stage is not null or c.counts ? 'more'))
    and (c.asked_at is null or (c.error is null and (c.stage is not null or c.counts ? 'more' or c.again_at <= $1::timestamptz))
      or c.asked_at <= $1::timestamptz - greatest($5::int, least(1440, $5::int * power(2, least(coalesce((c.counts ->> 'failed')::int, 1), 12) - 1))) * interval '1 minute')
  order by coalesce(c.asked_at, c.ok_at) nulls first, c.site_id limit 1`;

// The reads go on between two calls, and in whichever copy of this file they began.
interface Running { workspace: string; long: boolean; done: Promise<void> }
const holder = globalThis as unknown as { __frondsightStripe?: Map<string, Running> };
const running = (holder.__frondsightStripe ??= new Map());

/** Begins with what is due and goes on for some seconds, so that a place that becomes free is used at once. What still runs then ends by itself, after half a minute at most. */
export async function readDueStripe(now: Date, read: (siteId: string) => Promise<unknown> = siteId => readStripe(siteId)): Promise<void> {
  if (!hosted()) return;
  const began = performance.now(), tried: string[] = [];
  for (;;) {
    while (running.size < MOST) {
      const all = [...running.values()], next = await one<Due>(NEXT, [new Date(now.getTime() + performance.now() - began), all.map(turn => turn.workspace), tried, all.filter(turn => turn.long).length < LONG, stripeMinutes()]);
      if (!next) break;
      // Once in a call is enough, also for one that ends at once because somebody else reads it.
      tried.push(next.site_id);
      if (!(await standing(next.workspace)).collects) continue;
      const { site_id: id, workspace, long } = next;
      running.set(id, { workspace, long, done: read(id).then(() => {}, error => {
        // What Stripe refuses stands on the connection. This is about our own database.
        console.error("[frondsight] Stripe could not be read:", hide(error instanceof Error ? error.message : String(error)));
      }).finally(() => { running.delete(id); }) });
    }
    const left = began + ROUND - performance.now();
    if (!running.size || left <= 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([...[...running.values()].map(turn => turn.done), new Promise<void>(resolve => { timer = setTimeout(resolve, left); })]);
    clearTimeout(timer);
  }
}
