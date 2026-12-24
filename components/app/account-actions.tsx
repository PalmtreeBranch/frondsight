"use client";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { eraseAccount, setExcluded } from "@/app/actions/site";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { useToast } from "./providers";

export function AccountActions({ siteId, accountId, noun, excluded, ask, paid = false }: { /** There are payments that could be taken out. */ paid?: boolean; /** Whom to ask, for somebody who may not erase one. Always given, or they press a button that refuses them. */ ask: ReactNode; siteId: string; accountId: string; noun: string; excluded: boolean }) {
  const [open, setOpen] = useState(false), { act } = useAct(), toast = useToast(), router = useRouter();
  return <>
    <DropdownMenu label="Actions" items={[
      { label: excluded ? "Count in reports" : "Leave out of reports", onSelect: () => act(() => setExcluded(siteId, accountId, !excluded), () => toast(excluded ? "Counted in reports again" : "Left out of every report"), toast) },
      ...(paid ? [{ label: "Take payments out", onSelect: () => router.push(`/${encodeURIComponent(siteId)}/settings?tab=payments&account=${encodeURIComponent(accountId)}#take-out`) }] : []),
      { label: "Erase all data", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) },
    ]} />
    <ConfirmDialog title={`Erase this ${noun}?`} text={`Its events, users and properties are removed for good. Nothing new is recorded about it either, also when your database or Stripe sends it again. To only leave it out of the numbers, use "Leave out of reports".`} confirm="Erase for good" ask={ask} action={() => eraseAccount(siteId, accountId)} open={open} onOpenChange={setOpen} />
  </>;
}
