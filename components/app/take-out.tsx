"use client";
import type { ReactNode } from "react";
import { takeOutPayment } from "@/app/actions/remove-payments";
import { money } from "@/lib/format.ts";
import { sentBy, type Step } from "@/lib/way.ts";
import { ConfirmDialog } from "./confirm";

/** One payment that should not count. What becomes of it depends on who tells of it, so the words say that. */
export function TakeOutPayment({ siteId, step: { id, source, amount, currency, trial }, ask, open, onOpenChange }: { siteId: string; step: Pick<Step, "id" | "source" | "amount" | "currency" | "trial">; ask?: ReactNode; open: boolean; onOpenChange: (open: boolean) => void }) {
  const sum = amount !== null && currency ? money(amount, currency) : "", back = (amount ?? 0) < 0, what = trial ? "trial" : back ? "refund" : "payment", from = source === "sync" ? "your database" : sentBy(source);
  return source === "server"
    ? <ConfirmDialog title={`Delete this ${what}?`} text={`${trial ? "It" : `${sum} from your server`} goes from every number${back || trial ? "" : ", with its refunds"}. Send it again with the same id, and it counts again.`} confirm={`Delete the ${what}`} done={`The ${what} is deleted`} ask={ask} action={() => takeOutPayment(siteId, String(id))} open={open} onOpenChange={onOpenChange} />
    : <ConfirmDialog title="Stop counting this payment?" text={`${sum} goes from every number, with its refunds, also when ${from} is read again. Nothing changes at ${from}. Under Settings, Payments it can count again.`} confirm="Stop counting it" done="It does not count any more" ask={ask} action={() => takeOutPayment(siteId, String(id))} open={open} onOpenChange={onOpenChange} />;
}
