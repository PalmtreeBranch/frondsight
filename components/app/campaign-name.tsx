"use client";
import { useState } from "react";
import { nameCampaign } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { useAct } from "./act";
import { useToast } from "./providers";
import { ui } from "./ui";

/** For a campaign that an ad platform knows by a number. */
export function CampaignName({ siteId, id, label, name }: { siteId: string; id: string; label: string; name: string | null }) {
  const [open, setOpen] = useState(false), { busy, error, setError, act } = useAct(), toast = useToast();
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}>
    <DialogTrigger asChild><Button variant="ghost" size="sm" aria-label={`${name ? "Rename" : "Name"} ${label}`}>{name ? "Rename" : "Name it"}</Button></DialogTrigger>
    <DialogContent title={`What is ${label} called?`} description="Its visits, customers and costs go by this name from now on, the earlier ones too. With the name of a campaign you tag yourself, the two become one.">
      <form className={ui.form} onSubmit={event => { event.preventDefault(); const given = String(new FormData(event.currentTarget).get("name") ?? ""); act(() => nameCampaign(siteId, id, given), () => { toast("Name saved"); setOpen(false); }); }}>
        <Input label="Name" name="name" defaultValue={name ?? ""} maxLength={120} required={!name} placeholder="spring-launch" description={name ? "Leave it empty to go back to what it was called before." : undefined} autoCapitalize="none" autoComplete="off" />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Save</Button></div>
      </form>
    </DialogContent>
  </Dialog>;
}
