import { CEILING, COLLECT_DAYS, HISTORY_MONTHS, KEEP_DAYS, LAUNCH_EVENTS, LIFTED, PAST_DUE_DAYS, planById, TRIAL_EVENTS, UNKNOWN_EVENTS, type Interval, type PlanId } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { billingReady, supportEmail } from "../operator.ts";
import type { Workspace } from "./workspaces.ts";

export type State = "open" | "trial" | "active" | "past_due" | "ended" | "new" | "suspended" | "closed";

/** What a workspace may do right now, worked out from its trial, its subscription, its gift and a suspension. */
export interface Standing {
  state: State;
  /** What it has, or had last. Empty during a trial. */
  plan: PlanId | null; gift: boolean;
  /** Events a month in the plan. Empty without a limit. */
  limit: number | null;
  /** Where collecting stops in a month. Empty without a limit, and where nothing is collected anyway. */
  ceiling: number | null;
  /** The month, such as "2026-12" in UTC, in which more than that is taken in from browsers, because a launch went well. */
  launch: string | null;
  /** How many events from before the workspace was made are taken in, altogether. */
  past: number | null;
  /** May the reports be read. */
  reports: boolean;
  /** Are events taken in at all, apart from the ceiling. */
  collects: boolean;
  /** The end of the trial, of the gift or of the paid period. In `past_due` the last day to pay, because the period at Stripe has moved on already. */
  until: Date | null;
  /** The plan ends at `until` instead of renewing. */
  cancels: boolean;
  /** When the trial or plan was over, for `ended` and `new`, also under a suspension. The other two follow from it. */
  endedAt: Date | null; stopsAt: Date | null; deletesAt: Date | null;
}

/** A row of frondsight.billing. */
export interface BillingRow {
  workspace_id: string; customer_id: string | null; subscription_id: string | null; checkout_id: string | null;
  plan: string | null; interval: Interval | null; events: number | null; /** "none" as long as nothing was bought, otherwise Stripe's own word. */ status: string;
  period_end: Date | null; cancel_at: Date | null; past_due_since: Date | null; checked_at: Date;
}

const OPEN: Standing = Object.freeze({ state: "open", plan: null, gift: false, limit: null, ceiling: null, launch: null, past: null, reports: true, collects: true, until: null, cancels: false, endedAt: null, stopsAt: null, deletesAt: null });
const later = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
/** Such as "2026-12". Months are those of UTC, as everywhere where something is counted. */
export const monthOfDay = (at: Date) => at.toISOString().slice(0, 7);

/** The first case that fits counts, from the top down. `billing` is whether there are plans at all. */
export function standingOf(workspace: Workspace | undefined, subscription: BillingRow | undefined, billing: boolean, now = new Date()): Standing {
  if (!workspace || workspace.closed_at) return { ...OPEN, state: "closed", reports: false, collects: false };
  if (workspace.suspended_at) return { ...standingOf({ ...workspace, suspended_at: null }, subscription, billing, now), state: "suspended", reports: false, collects: false };
  if (!billing) return OPEN;

  const lifted = !!workspace.lifted_until && workspace.lifted_until > now;
  const launch = workspace.self_lifted_at ? monthOfDay(workspace.self_lifted_at) : null;
  const plan = (id: PlanId | null, limit: number, gift: boolean) => ({ plan: id, gift, limit, ceiling: limit * (lifted ? LIFTED : CEILING), launch, past: limit * HISTORY_MONTHS });
  const trial = { plan: null, gift: false, limit: TRIAL_EVENTS, ceiling: TRIAL_EVENTS * (lifted ? LIFTED : 1), past: TRIAL_EVENTS };
  // What was bought counts, not today's list of plans. A number that is missing must never turn into "no limit".
  const status = subscription && !["none", "incomplete", "incomplete_expired"].includes(subscription.status) ? subscription.status : null, known = planById(subscription?.plan);
  const bought = status ? plan(known?.id ?? null, subscription!.events ?? known?.events ?? UNKNOWN_EVENTS, false) : null;
  const given = planById(workspace.gift_plan), gift = given ? plan(given.id, given.events, true) : null;
  const larger = (first: typeof bought, second: typeof bought) => (first && second ? (second.limit > first.limit ? second : first) : first ?? second);

  const running = larger(status === "active" || status === "trialing" ? bought : null, !workspace.gift_until || workspace.gift_until > now ? gift : null);
  if (running) return { ...OPEN, ...running, state: "active", ...(running.gift ? { until: workspace.gift_until, cancels: !!workspace.gift_until } : { until: subscription!.cancel_at ?? subscription!.period_end, cancels: !!subscription!.cancel_at }) };

  const payBy = later(subscription?.past_due_since ?? now, PAST_DUE_DAYS);
  if (bought && ["past_due", "unpaid", "paused"].includes(status!) && now <= payBy) return { ...OPEN, ...bought, state: "past_due", until: payBy };

  if (!workspace.trial_ends_at) return OPEN;
  if (now < workspace.trial_ends_at) return { ...OPEN, ...trial, state: "trial", until: workspace.trial_ends_at };

  // Until the background work has written the end down, it is now. So every end gets its full time, whatever date Stripe or a trial names.
  const endedAt = workspace.ended_at ?? now, over = { reports: false, endedAt, deletesAt: later(endedAt, KEEP_DAYS) }, had = larger(bought, gift);
  if (!had && workspace.trial_ends_at <= workspace.created_at) return { ...OPEN, ...over, state: "new", collects: false };
  const stopsAt = later(endedAt, COLLECT_DAYS);
  return { ...OPEN, ...(had ?? trial), ...over, state: "ended", collects: now < stopsAt, stopsAt };
}

/** A workspace and what was bought for it in one row, which is both arguments of `standingOf`. The names of the columns do not overlap. */
export const WORKSPACE = "select b.*, w.* from frondsight.workspaces w left join frondsight.billing b on b.workspace_id = w.id";
export type WorkspaceRow = Workspace & BillingRow;

// Shared by the two copies of this file, like the sites in lib/core/sites.ts.
const holder = globalThis as unknown as { __frondsightStandings?: Map<string, { standing: Standing; until: number }> };
const cache = (holder.__frondsightStandings ??= new Map());

/** Remembered for ten seconds, because everything that stores something asks first. A self-hosted install is always open, and nothing is looked up. */
export async function standing(workspaceId: string, fresh = false): Promise<Standing> {
  if (!hosted()) return OPEN;
  const hit = cache.get(workspaceId);
  if (!fresh && hit && hit.until > Date.now()) return hit.standing;
  const row = await one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspaceId]), found = standingOf(row, row, billingReady());
  cache.delete(workspaceId); cache.set(workspaceId, { standing: found, until: Date.now() + 10_000 });
  if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
  return found;
}
/** After every change of a workspace or its plan. */
export const forgetStanding = (workspaceId: string) => { cache.delete(workspaceId); };

/** How far a launch may go with a plan of so many events a month. The largest plans have as much without one. */
export const launchRoom = (limit: number) => Math.max(limit * CEILING, Math.min(limit * LIFTED, LAUNCH_EVENTS));
/**
 * The ceiling of one month, such as "2026-12" in UTC. The month in which the trial ended, and those before it, keep at least
 * that of the trial, or a first purchase would shut out what the trial let in. `browser` asks for what browsers send: only
 * that has more room in the month of a launch.
 */
export function ceilingIn(standing: Standing, workspace: Pick<Workspace, "trial_ends_at">, month: string, browser = false): number | null {
  const { ceiling, limit, launch } = standing;
  if (ceiling === null) return null;
  return Math.max(ceiling, workspace.trial_ends_at && month <= monthOfDay(workspace.trial_ends_at) ? TRIAL_EVENTS : 0, browser && launch === month && limit !== null ? launchRoom(limit) : 0);
}

/** Why the reports of a workspace cannot be read, and the way out. */
export function lockedText(standing: Standing): string {
  const support = supportEmail();
  if (standing.state === "closed") return "This workspace no longer exists.";
  if (standing.state === "suspended") return `This workspace is suspended.${support ? ` Write to ${support} to sort it out.` : ""}`;
  return `${standing.state === "new" ? "This workspace has no plan yet." : `The ${standing.plan ? "plan" : "trial"} of this workspace has ended.`} Its reports open as soon as an admin chooses a plan.`;
}
