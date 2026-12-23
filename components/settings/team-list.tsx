"use client";
import { useEffect, useRef, useState } from "react";
import { addMember, resetPassword } from "@/app/actions/people";
import { useAct } from "@/components/app/act";
import { ConfirmDialog } from "@/components/app/confirm";
import { cx, Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import { PeopleList } from "@/components/workspace/people-list";
import { PlaceFields, sitesOf, type Place } from "@/components/workspace/people-place";
import type { Roster } from "@/lib/accounts/roster.ts";

/** Everybody on an install of one's own. Nobody gets a mail here: whoever adds somebody passes a first password on. */
export function Team({ workspaceId, site, roster, me, editable, origin }: { workspaceId: string; /** The one whose settings these are. It is ticked first. */ site: string; roster: Roster; me: string; editable: boolean; origin: string }) {
  const begin: Place = { role: "viewer", all: true, ticked: [site] };
  const { busy, error, act } = useAct(), [made, setMade] = useState<{ email: string; password: string }>(), [place, setPlace] = useState(begin), [asking, setAsking] = useState<string>(), [whom, setWhom] = useState({ id: "", email: "" }), shown = useRef<HTMLDivElement>(null);
  // The password is shown once, and the list above it can be long. So whoever asked for it is taken there.
  useEffect(() => { if (!made) return; const next = requestAnimationFrame(() => { shown.current?.scrollIntoView({ block: "nearest" }); shown.current?.focus({ preventScroll: true }); }); return () => cancelAnimationFrame(next); }, [made]);
  return <>
    <Section title="People" hint="Everybody sees all sites, or only those that an admin chose for them."><PeopleList workspace={{ id: workspaceId, name: "" }} me={me} roster={roster} editable={editable} onPassword={({ id, email }) => { setWhom({ id, email }); setAsking(id); }} /></Section>
    <ConfirmDialog open={!!asking} onOpenChange={open => { if (!open) setAsking(undefined); }} title={`New password for ${whom.email}?`} text="Their old password stops working, they are signed out everywhere, and the apps they connected have to connect again." confirm="Make a new password" action={async () => { const result = await resetPassword(whom.id); if (result.ok) setMade({ email: result.email, password: result.password }); return result; }} />
    {made && <div ref={shown} tabIndex={-1} className={ui.stack}><Alert tone="success" title="Send this to them safely">The password is not shown again. They can change it after signing in.</Alert><CodeBlock language="text" filename="Sign-in" code={`${origin}\nEmail: ${made.email}\nPassword: ${made.password}`} /></div>}
    {editable && <Section title="Add somebody" hint="They get no mail. You see a first password here, and pass it on."><form className={cx(ui.card, ui.form)} aria-label="Add somebody" onSubmit={event => { event.preventDefault(); const form = event.currentTarget, email = String(new FormData(form).get("email")); act(() => addMember({ email, role: place.role, sites: sitesOf(place) }), result => { setMade({ email: result.email, password: result.password }); form.reset(); setPlace(begin); }); }}>
      <Input label="Email" name="email" type="email" autoComplete="off" required />
      <div className={ui.fields}><PlaceFields place={place} onChange={setPlace} sites={roster.sites} /></div>
      {error && <Alert tone="danger" title={error} />}<div><Button type="submit" loading={busy}>Give access</Button></div></form></Section>}
  </>;
}
