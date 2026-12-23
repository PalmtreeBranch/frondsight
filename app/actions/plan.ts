"use server";
import { refresh } from "next/cache";
import { onlyHosted, openWorkspace } from "@/lib/auth/access.ts";
import { cancelPlan, changePlan, keepPlan, openPortal, previewChange, startCheckout, type Change } from "@/lib/billing/billing.ts";
import { changeInWords } from "@/lib/billing/plan-view.ts";
import type { Interval, PlanId } from "@/lib/billing/plans.ts";
import { idOf, run } from "./run.ts";

/** For an admin, also while the reports are closed, because this is where they open again. The id that counts is the one of the row. After an error the page is often older than the plan, so it is drawn again. */
const about = <T extends object>(workspaceId: string, work: (id: string, email: string) => Promise<T | void>) => run(async () => {
  onlyHosted();
  const { member, workspace } = await openWorkspace(idOf(workspaceId) ?? "", "admin", { locked: "fine" });
  try { return await work(workspace.id, member.email); } catch (error) { refresh(); throw error; }
});

/** `form-action` allows only our own pages, so whoever has to go to Stripe gets the address, and the browser goes there with `location.assign`. */
export const goToCheckout = async (workspaceId: string, plan: PlanId, interval: Interval) => about(workspaceId, async (id, email) => ({ address: await startCheckout(id, plan, interval, email) }));
export const goToPortal = async (workspaceId: string) => about(workspaceId, async id => ({ address: await openPortal(id) }));
/** What a change leads to, in whole sentences. All of `change` goes back to `switchPlan`, so nobody pays an amount that they have not seen. */
export const askChange = async (workspaceId: string, plan: PlanId, interval: Interval) => about(workspaceId, async id => { const change = await previewChange(id, plan, interval); return { change, lines: changeInWords(change, plan, interval) }; });
/** With an address the payment needs something from the customer, and nothing changes before that. */
export const switchPlan = async (workspaceId: string, plan: PlanId, interval: Interval, seen: Change) => about(workspaceId, async id => { const address = await changePlan(id, plan, interval, seen); refresh(); return { address }; });
export const stopPlan = async (workspaceId: string) => about(workspaceId, async id => { await cancelPlan(id); refresh(); });
export const resumePlan = async (workspaceId: string) => about(workspaceId, async id => { await keepPlan(id); refresh(); });
