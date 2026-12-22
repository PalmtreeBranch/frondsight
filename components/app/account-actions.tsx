"use client";
import { useState, useTransition } from "react";
import { eraseAccount, setExcluded } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { useToast } from "./providers";
import { ui } from "./ui";

export function AccountActions({ siteId, accountId, noun, excluded }: { siteId: string; accountId: string; noun: string; excluded: boolean }) {
  const [open, setOpen] = useState(false), [error, setError] = useState<string>(), [, start] = useTransition(), toast = useToast();
  return <>
    <DropdownMenu label="Actions" items={[
      { label: excluded ? "Count in reports" : "Leave out of reports", onSelect: () => start(async () => { const result = await setExcluded(siteId, accountId, !excluded); toast(result.ok ? (excluded ? "Counted in reports again" : "Left out of every report") : result.error); }) },
      { label: "Erase all data", destructive: true, separatorBefore: true, onSelect: () => setOpen(true) },
    ]} />
    <Dialog open={open} onOpenChange={setOpen}><DialogContent title={`Erase this ${noun}?`} description={`Its events, users and properties are removed for good. If your database still has the ${noun}, a later sync can bring it back.`}>
      <div className={ui.stack}>{error && <Alert tone="danger" title={error} />}<div><HoldToConfirm label="Hold to erase" confirmedLabel="Erasing" tone="danger" onConfirm={() => start(async () => { const result = await eraseAccount(siteId, accountId); if (result && !result.ok) setError(result.error); })} /></div></div>
    </DialogContent></Dialog>
  </>;
}
