"use client";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { leaveWorkspace } from "@/app/actions/people";
import { ConfirmDialog } from "@/components/app/confirm";
import { ui } from "@/components/app/ui";
import { Button } from "@/components/arc/button/button";
import { DialogTrigger } from "@/components/arc/dialog/dialog";
import type { Parting } from "@/lib/accounts/people.ts";

const MOST = 8;
/** What ends with somebody who goes, and what goes on without them. With several workspaces each key says which one it is of. */
export function GoesWith({ from }: { from: { name: string; parting: Parting }[] }) {
  const many = from.length > 1, keys = from.flatMap(({ name, parting }) => parting.keys.map(key => ({ ...key, about: many ? `${key.about}, in ${name}` : key.about }))), passed = from.filter(({ parting }) => parting.rest && parting.heir), owned = from.filter(({ parting }) => parting.heir?.next);
  return <>
    {keys.length > 0 && <div><p>These keys end with you:</p><ul className={ui.bullets}>{keys.slice(0, MOST).map(({ id, name, about }) => <li key={id}>{name}, {about}</li>)}{keys.length > MOST && <li>{keys.length - MOST} more</li>}</ul></div>}
    {passed.map(({ name, parting: { rest, heir } }) => <p key={name}>{rest === 1 ? "A link or an address" : `${rest} links and addresses`} that you added {many && `in ${name} `}{rest === 1 ? "goes" : "go"} on in the name of {heir!.email}.</p>)}
    {owned.map(({ name, parting: { heir } }) => <p key={name}>You own {name}. {heir!.email} owns it after you.</p>)}
  </>;
}

/** The way out of a workspace, for everybody but its only admin. */
export function LeaveButton({ id, name, parting }: { id: string; name: string; parting: Parting }) {
  const router = useRouter(), here = usePathname(), [open, setOpen] = useState(false);
  // The page of the workspace is gone for them, so its place is taken by the one that shows where they still are.
  const leave = async () => { const result = await leaveWorkspace(id); if (result.ok) { if (here === "/account") router.refresh(); else router.replace("/account"); } return result; };
  return <ConfirmDialog open={open} onOpenChange={setOpen} title={`Leave ${name}?`} text="You lose its sites at once, and its alerts and summaries stop coming to you. Apps that you connected there are disconnected, and invitations that you sent for it end." confirm="Leave" done={`You have left ${name}`} action={leave}
    trigger={<DialogTrigger asChild><Button variant="ghost" size="sm" aria-label={`Leave ${name}`}>Leave</Button></DialogTrigger>}><GoesWith from={[{ name, parting }]} /></ConfirmDialog>;
}
