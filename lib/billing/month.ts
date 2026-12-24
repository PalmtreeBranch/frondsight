import { count, date } from "../format.ts";
import { EVENT_BYTES, type Usage } from "../usage/meter.ts";
import { ceilingIn, launchRoom, type BillingRow, type Standing, type WorkspaceRow } from "../workspace/standing.ts";
import { planById, plans } from "./plans.ts";

const megabytes = (size: number) => `${count(size / 1_000_000)} MB`;
/** "the plan with 500,000 events". What was bought counts, so a size that is no longer sold goes by its own number. */
export const thePlan = (events: number | null | undefined) => (events ? `the plan with ${count(events)} events` : "the plan");
/** How many events a month were bought, in the plan that runs or in the last one. */
export const boughtEvents = (row: Pick<BillingRow, "plan" | "events">) => row.events ?? planById(row.plan)?.events ?? null;

export interface Month {
  events: number; /** Events a month in the plan. */ limit: number | null;
  /** How much of the plan is used, from 0 to 1. It goes by the number of events, or by the room that they take up when that is more. */ share: number | null;
  /** More than the plan holds. */ over: boolean;
  /** Visits are turned away, and everything else that browsers send. */ full: boolean; /** What comes with a key or from a database is turned away. */ stopped: boolean; text: string;
}

/** "What came in this month takes up 1,200 MB, and the plan has room for 1,000 MB.", for a plan with so many events. Null when it fits. */
export const tooLarge = (bytes: number, name: string, events: number) => (bytes > events * EVENT_BYTES ? `What came in this month takes up ${megabytes(bytes)}, and ${name} has room for ${megabytes(events * EVENT_BYTES)}.` : null);
/** How full a month is, in events of the size that each of them may have. What comes with a key or from a database is measured by itself, so that whoever floods the script cannot push it out. */
export const filled = ({ events, browser, bytes, browserBytes }: Usage) => ({ all: Math.max(events, bytes / EVENT_BYTES), servers: Math.max(events - browser, (bytes - browserBytes) / EVENT_BYTES) });

/**
 * How the running month stands against what it may hold. Null where nothing is taken in. `waits` is for a month that is as full
 * as it may be, when the next page view makes room for a launch.
 */
export function monthOf(now: Standing, row: Pick<WorkspaceRow, "trial_ends_at">, usage: Usage, waits = false): Month | null {
  if (!now.collects) return null;
  const { limit } = now, { month, events, bytes } = usage, others = ceilingIn(now, row, month), name = now.state === "trial" ? "the trial" : "the plan";
  if (limit === null || others === null) return { events, limit: null, share: null, over: false, full: false, stopped: false, text: `${count(events)} events this month.` };
  // Next to nothing takes up next to nothing, so the room is only spoken of from a tenth on.
  const { all, servers } = filled(usage), large = bytes > Math.max(events, limit / 10) * EVENT_BYTES, used = large ? all : events, room = (size: number) => (large ? megabytes(size * EVENT_BYTES) : `${count(size)} events`);
  const most = waits ? launchRoom(limit) : ceilingIn(now, row, month, true)!, over = used > limit, full = used >= most, stopped = servers >= others;
  const [year, number] = month.split("-").map(Number), next = date(new Date(Date.UTC(year, number, 1)), "UTC"), last = date(new Date(Date.UTC(year, number, 0)), "UTC");
  const much = (large && tooLarge(bytes, name, limit)) || `${count(events)} events this month, and ${name} holds ${count(limit)}.`;
  return {
    events, limit, over, full, stopped, share: Math.min(1, used / limit),
    text: full ? `${much} ${stopped ? "Nothing more is taken in" : "Visits are turned away"} until ${next}.`
      : stopped ? `${much} What your servers send and what is read from your databases is turned away until ${next}. Visits are still counted, up to ${room(most)}.`
      : over && used >= others ? `This month went far beyond the plan, so we made room: up to ${room(most)} until ${last}. That happens by itself once a year.${limit < plans.at(-1)!.events ? " For more, choose a larger plan." : ""}`
      : over ? `${much} Up to ${large ? room(most) : count(most)} are taken in, and nothing costs extra.`
      : `${count(events)} of ${count(limit)} events this month${large ? `, and ${megabytes(bytes)} of ${megabytes(limit * EVENT_BYTES)}` : ""}.`,
  };
}
