import type { Interval, PlanId } from "./plans.ts";

/** Plans of a hosted install, paid through the operator's own Stripe account. Stub: billing writes all of it. Until then nothing can be bought, so there is nothing to end, to ask for or to repair. */
const notYet = async (): Promise<never> => { throw new Error("Plans cannot be bought here yet."); };

/** What a change of plan costs, in cents. */
export interface Change { /** The price at Stripe that was seen. */ price: string; /** Charged now. Below zero it becomes credit. */ due: number; /** From the next period on. */ then: number; from: Date | null; prorationDate: number }

/** The address to go to. */
export const startCheckout: (workspaceId: string, plan: PlanId, interval: Interval, email: string) => Promise<string> = notYet;
export const openPortal: (workspaceId: string) => Promise<string> = notYet;
export const previewChange: (workspaceId: string, plan: PlanId, interval: Interval) => Promise<Change> = notYet;
/** An address when the bank wants a confirmation. */
export const changePlan: (workspaceId: string, plan: PlanId, interval: Interval, seen: Pick<Change, "price" | "prorationDate">) => Promise<string | undefined> = notYet;
/** Takes a cancellation back. */
export const keepPlan: (workspaceId: string) => Promise<void> = notYet;

/** At the end of the period that is paid. Fine without a plan. */
export async function cancelPlan(_workspaceId: string): Promise<void> {}
/** At once, every subscription of this customer. Fine without one, and with one that is over or that Stripe does not know. */
export async function endSubscription(_workspaceId: string): Promise<void> {}
/** Ends a checkout that is still open. */
export async function closeCheckout(_workspaceId: string): Promise<void> {}
/** Asks Stripe and stores the answer. */
export async function refreshSubscription(_workspaceId: string): Promise<void> {}
/** For the page of a workspace, before it says how the plan stands: asks Stripe when a purchase was begun, or when somebody comes back from there, with "stripe" under `from` in the address. It never throws, and does not wait for long. */
export async function refreshForPage(_workspaceId: string, _from?: unknown): Promise<void> {}
/** Every round of the background work, for the ones that were not asked about for a day. */
export async function repairSubscriptions(_now: Date): Promise<void> {}
