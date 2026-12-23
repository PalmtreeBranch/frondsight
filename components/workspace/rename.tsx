"use client";
import { useState } from "react";
import { renameWorkspace } from "@/app/actions/people";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";

export function RenameWorkspace({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false), { busy, error, setError, act } = useAct(), toast = useToast();
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}>
    <DialogTrigger asChild><Button variant="secondary" size="sm">Rename</Button></DialogTrigger>
    <DialogContent title="Rename this workspace" description="The name stands in the menu, and in mails to everybody you invite.">
      <form className={ui.form} onSubmit={event => { event.preventDefault(); const given = String(new FormData(event.currentTarget).get("name") ?? ""); act(() => renameWorkspace(id, given), () => { toast("Name saved"); setOpen(false); }); }}>
        <Input label="Name" name="name" defaultValue={name} maxLength={60} required autoComplete="off" />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Save</Button></div>
      </form>
    </DialogContent>
  </Dialog>;
}
