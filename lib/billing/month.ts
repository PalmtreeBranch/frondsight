import { count, date } from "../format.ts";
import type { Usage } from "../usage/meter.ts";
import { ceilingIn, type Standing, type WorkspaceRow } from "../workspace/standing.ts";
import { planById } from "./plans.ts";

/** The room that a month has for each event of its plan. `refusal` in `lib/usage/meter.ts` closes a month by the same number. */
const EVENT_BYTES = 2_000;
const megabytes = (size: number) => `${count(size / 1_000_000)} MB`;
/** "the plan Growth". One that is no longer sold keeps its numbers and has no name. */
export const thePlan = (id: string | null) => { const plan = planById(id); return plan ? `the plan ${plan.name}` : "the plan"; };

export interface Month {
  events: number; /** Events a month in the plan. */ limit: number | null;
  /** How much of the plan is used, from 0 to 1. It goes by the number of events, or by the room that they take up when that is more. */ share: number | null;
  /** More than the plan holds. */ over: boolean; /** Visits are turned away, and in the end everything. */ full: boolean; text: string;
}

/** "What came in this month takes up 1,200 MB, and the plan Growth has room for 1,000 MB.", for a plan with so many events. Null when it fits. */
export const tooLarge = (bytes: number, name: string, events: number) => (bytes > events * EVENT_BYTES ? `What came in this month takes up ${megabytes(bytes)}, and ${name} has room for ${megabytes(events * EVENT_BYTES)}.` : null);

/** How the running month stands against what it may hold. Null where nothing is taken in. */
export function monthOf(now: Standing, row: Pick<WorkspaceRow, "trial_ends_at">, { month, events, browser, bytes, browserBytes }: Usage): Month | null {
  if (!now.collects) return null;
  const { limit } = now, ceiling = ceilingIn(now, row, month), name = now.state === "trial" ? "the trial" : thePlan(now.plan);
  if (limit === null || ceiling === null) return { events, limit: null, share: null, over: false, full: false, text: `${count(events)} events this month.` };
  // Next to nothing takes up next to nothing, so the room is only spoken of from a tenth on.
  const large = bytes > Math.max(events, limit / 10) * EVENT_BYTES, used = large ? bytes / EVENT_BYTES : events, over = used > limit, full = used >= ceiling;
  // What comes with a key or from a database goes on until it is that much by itself.
  const all = Math.max(events - browser, (bytes - browserBytes) / EVENT_BYTES) >= ceiling, [year, number] = month.split("-").map(Number), next = date(new Date(Date.UTC(year, number, 1)), "UTC");
  const much = (large && tooLarge(bytes, name, limit)) || `${count(events)} events this month, and ${name} holds ${count(limit)}.`;
  return {
    events, limit, over, full, share: Math.min(1, used / limit),
    text: full ? `${much} ${all ? "Nothing more is taken in" : "Visits are turned away"} until ${next}.`
      : over ? `${much} Up to ${large ? megabytes(ceiling * EVENT_BYTES) : count(ceiling)} are taken in, and nothing costs extra.`
      : `${count(events)} of ${count(limit)} events this month${large ? `, and ${megabytes(bytes)} of ${megabytes(limit * EVENT_BYTES)}` : ""}.`,
  };
}
