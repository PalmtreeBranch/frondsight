"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { acceptInvitation, declineInvitation } from "@/app/actions/account";
import { useAct } from "@/components/app/act";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { DeclineButton } from "./decline";
import { asA, type Invited } from "./words.ts";

/** The workspaces that somebody who is signed in was asked into. */
export function Invitations({ invitations }: { invitations: Invited[] }) {
  const { busy, error, act } = useAct(), router = useRouter(), [chosen, choose] = useState<string>();
  return <div className={ui.stack}>
    <div className={ui.group}>{invitations.map(({ id, workspace, role, by, until }) => <div key={id} className={ui.item}>
      <div className={ui.itemText}><strong>{workspace}</strong><span className={ui.hint}>{asA(role)}, invited by {by}. Works until {until}.</span></div>
      <div className={ui.itemActions}><DeclineButton workspace={workspace} action={() => declineInvitation({ id })} />
        <Button size="sm" aria-label={`Join ${workspace}`} loading={busy && chosen === id} disabled={busy && chosen !== id} onClick={() => { choose(id); act(() => acceptInvitation({ id }), ({ to }) => router.push(to)); }}>Join</Button></div>
    </div>)}</div>
    {error && <Alert tone="danger" title={error} />}
  </div>;
}
