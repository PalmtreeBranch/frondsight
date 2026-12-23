"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { invite, removeMember, resendInvitation, setRole, withdrawInvitation } from "@/app/actions/people";
import { AboutAddress } from "@/components/account/help";
import { LeaveButton } from "@/components/account/leave";
import { useAct } from "@/components/app/act";
import { ConfirmButton, ConfirmDialog } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import type { Role } from "@/lib/auth/rights.ts";
import { several } from "@/lib/format.ts";

type Workspace = { id: string; name: string };
interface Person { id: string; email: string; role: Role; /** The day they came in. */ since: string; /** The keys they made, and the page where each can be revoked. */ keys: Made[]; /** The chats and programs that get messages because of them. */ addresses: Made[] }
interface Made { id: string; name: string; site: string; href: string }

export function PeopleList({ workspace, me, people, slack }: { workspace: Workspace; me: string; people: Person[]; /** The sites that write to Slack. */ slack: { id: string; name: string }[] }) {
  const { busy, error, act } = useAct(), toast = useToast(), [asking, setAsking] = useState<{ what: "remove" | "viewer"; person: Person }>(), [open, setOpen] = useState(false), [ended, setEnded] = useState<string[]>();
  const ask = (what: "remove" | "viewer", person: Person) => { setAsking({ what, person }); setOpen(true); }, alone = people.filter(person => person.role === "admin").length < 2;
  const change = async (call: ReturnType<typeof removeMember>) => { const result = await call; if (result.ok) setEnded(result.withdrawn); return result; };
  return <div className={ui.stack}>
    <div className={ui.group}>{people.map(person => <div key={person.id} className={ui.item}>
      <div className={ui.itemText}><strong>{person.email}</strong><span className={ui.hint}>{person.role === "admin" ? "Admin" : "Viewer"}{person.id === me && ", you"}. Here since {person.since}.{person.id === me && alone && " To leave, make somebody else an admin first."}</span></div>
      {person.id !== me ? <DropdownMenu label="Manage" name={`Manage ${person.email}`} items={[
        person.role === "admin" ? { label: "Make a viewer", onSelect: () => ask("viewer", person) } : { label: "Make an admin", disabled: busy, onSelect: () => act(() => setRole(workspace.id, person.id, "admin"), () => toast("Now an admin", `${person.email} can change everything in this workspace.`)) },
        { label: "Remove", destructive: true, separatorBefore: true, onSelect: () => ask("remove", person) },
      ]} /> : !alone && <LeaveButton {...workspace} />}
    </div>)}</div>
    {error && <Alert tone="danger" title={error} />}
    {ended && <Alert tone="info" title={ended.length === 1 ? "An invitation that they sent has ended" : `${several(ended.length, "invitation")} that they sent have ended`}>{ended.join(", ")}. Invite them again if they should still come.</Alert>}
    {asking && (asking.what === "remove"
      ? <ConfirmDialog open={open} onOpenChange={setOpen} title={`Remove ${asking.person.email}?`} text={`They can no longer see this workspace, and its alerts and summaries stop coming to them. Their account stays.${asking.person.role === "admin" ? " Invitations that they sent end." : ""}`} confirm="Remove" done="Access removed" action={() => change(removeMember(workspace.id, asking.person.id))}><GoesOn person={asking.person} slack={slack} /></ConfirmDialog>
      : <ConfirmDialog open={open} onOpenChange={setOpen} title={`Make ${asking.person.email} a viewer?`} text="They can still read every report, and no longer change anything. Invitations that they sent end." confirm="Make a viewer" done="Now a viewer" action={() => change(setRole(workspace.id, asking.person.id, "viewer"))}><GoesOn person={asking.person} /></ConfirmDialog>)}
  </div>;
}

const MOST = 6;
/** What goes on working without somebody, and where to end it. A key does because servers use it, and Slack because it asks nobody who reads. */
function GoesOn({ person: { keys, addresses }, slack = [] }: { person: Person; slack?: { id: string; name: string }[] }) {
  const list = <T extends { id: string }>(items: T[], line: (item: T) => ReactNode) => <ul className={ui.bullets}>{items.slice(0, MOST).map(item => <li key={item.id}>{line(item)}</li>)}{items.length > MOST && <li>{items.length - MOST} more</li>}</ul>;
  return <>
    {keys.length > 0 && <div><p>Keys that they made go on working. Revoke those that nobody else needs.</p>{list(keys, key => <><Link className={ui.link} href={key.href}>{key.name}</Link> of {key.site}</>)}</div>}
    {addresses.length > 0 && <div><p>Messages go on to these addresses, which they added. Remove those that are their own.</p>{list(addresses, one => <><Link className={ui.link} href={one.href}>{one.name}</Link> of {one.site}</>)}</div>}
    {slack.length > 0 && <div><p>Messages to Slack go on too. Look whether they can still read the channel.</p>{list(slack, site => <Link className={ui.link} href={`/${site.id}/settings?tab=notifications`}>{site.name}</Link>)}</div>}
  </>;
}

export function InviteForm({ workspace }: { workspace: Workspace }) {
  const { busy, error, act } = useAct(), toast = useToast(), [role, chooseRole] = useState("viewer");
  return <form className={cx(ui.card, ui.form)} onSubmit={event => {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form); data.set("role", role);
    // Back to the smaller role, so that nobody becomes an admin because the one before was meant to.
    act(() => invite(workspace.id, data), ({ email }) => { toast("Invitation sent", `We have written to ${email}.`); form.reset(); chooseRole("viewer"); });
  }}>
    <div className={ui.fields}><Input label="Email" name="email" type="email" autoComplete="off" required /><Select label="Role" value={role} onValueChange={chooseRole} options={[{ value: "viewer", label: "Viewer, can read reports" }, { value: "admin", label: "Admin, can change everything" }]} /></div>
    <p className={ui.hint}>They see every site of {workspace.name}.</p>
    {error && <Alert tone="danger" title={error} />}
    <div><Button type="submit" loading={busy}>Send invitation</Button></div>
    <AboutAddress whose="their" />
  </form>;
}

export function OpenInvitations({ workspace, again, invitations }: { workspace: Workspace; /** Not while the workspace is locked. */ again: boolean; invitations: { id: string; email: string; role: Role; by: string; until: string }[] }) {
  const { busy, error, act } = useAct(), toast = useToast(), [chosen, choose] = useState<string>();
  return <div className={ui.stack}>
    <div className={ui.group}>{invitations.map(({ id, email, role, by, until }) => <div key={id} className={ui.item}>
      <div className={ui.itemText}><strong>{email}</strong><span className={ui.hint}>{role === "admin" ? "As an admin" : "As a viewer"}, invited by {by}. Works until {until}.</span></div>
      <div className={ui.itemActions}>
        {again && <Button size="sm" variant="secondary" aria-label={`Send the invitation to ${email} again`} loading={busy && chosen === id} disabled={busy && chosen !== id} onClick={() => { choose(id); act(() => resendInvitation(workspace.id, id), () => toast("Invitation sent again", "The link in the mail before no longer works.")); }}>Send again</Button>}
        <ConfirmButton label={`Withdraw the invitation to ${email}`} title="Withdraw this invitation?" text={`The link that ${email} got stops working.`} confirm="Withdraw" done="Invitation withdrawn" action={() => withdrawInvitation(workspace.id, id)}>Withdraw</ConfirmButton>
      </div>
    </div>)}</div>
    {error && <Alert tone="danger" title={error} />}
  </div>;
}
