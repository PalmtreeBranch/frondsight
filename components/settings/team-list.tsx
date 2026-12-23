"use client";
import { useState } from "react";
import { addMember, removeMember, resetPassword, setRole } from "@/app/actions/people";
import { useAct } from "@/components/app/act";
import { ConfirmDialog } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";

type Person = { id: string; email: string; role: string };
export function Team({ workspaceId, members, me, editable, origin }: { workspaceId: string; members: Person[]; me: string; editable: boolean; origin: string }) {
  const { busy, error, act } = useAct(), [made, setMade] = useState<{ email: string; password: string }>(), [role, chooseRole] = useState("viewer"), [asking, setAsking] = useState<{ what: "password" | "remove"; person: Person }>(), [open, setOpen] = useState(false), toast = useToast();
  const ask = (what: "password" | "remove", person: Person) => { setAsking({ what, person }); setOpen(true); };
  return <div className={ui.stack}>
    <div className={ui.group}>{members.map(member => <div key={member.id} className={ui.item}><div className={ui.itemText}><strong>{member.email}</strong><span className={ui.hint}>{member.role === "admin" ? "Admin" : "Viewer"}{member.id === me && ", you"}</span></div>
      {editable && member.id !== me && <DropdownMenu label="Manage" name={`Manage ${member.email}`} items={[
        { label: member.role === "admin" ? "Make a viewer" : "Make an admin", disabled: busy, onSelect: () => act(() => setRole(workspaceId, member.id, member.role === "admin" ? "viewer" : "admin"), () => toast(member.role === "admin" ? "Now a viewer" : "Now an admin"), toast) },
        { label: "Give a new password", onSelect: () => ask("password", member) }, { label: "Remove access", destructive: true, separatorBefore: true, onSelect: () => ask("remove", member) },
      ]} />}</div>)}</div>
    {asking && (asking.what === "remove"
      ? <ConfirmDialog open={open} onOpenChange={setOpen} title={`Remove ${asking.person.email}?`} text="They are signed out and can no longer see any site here." confirm="Remove access" done="Access removed" action={() => removeMember(workspaceId, asking.person.id)} />
      : <ConfirmDialog open={open} onOpenChange={setOpen} title={`New password for ${asking.person.email}?`} text="Their old password stops working, they are signed out everywhere, and the apps they connected have to connect again." confirm="Make a new password" action={async () => { const result = await resetPassword(asking.person.id); if (result.ok) setMade({ email: result.email, password: result.password }); return result; }} />)}
    {made && <div className={ui.stack}><Alert tone="success" title="Send this to them safely">The password is not shown again. They can change it after signing in.</Alert><CodeBlock language="text" filename="Sign-in" code={`${origin}\nEmail: ${made.email}\nPassword: ${made.password}`} /></div>}
    {editable && <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const form = event.currentTarget, data = new FormData(form); data.set("role", role); act(() => addMember(data), result => { setMade({ email: result.email, password: result.password }); form.reset(); }); }}>
      <div className={ui.fields}><Input label="Email" name="email" type="email" autoComplete="off" required /><Select label="Role" value={role} onValueChange={chooseRole} options={[{ value: "viewer", label: "Viewer, can read reports" }, { value: "admin", label: "Admin, can change everything" }]} /></div>
      {error && <Alert tone="danger" title={error} />}<div><Button type="submit" loading={busy}>Give access</Button></div></form>}
  </div>;
}
