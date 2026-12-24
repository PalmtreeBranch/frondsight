"use client";
import { useEffect, useRef, useState } from "react";
import { invite, resendInvitation, withdrawInvitation } from "@/app/actions/people";
import { AboutAddress } from "@/components/account/help";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import type { Roster } from "@/lib/accounts/roster.ts";
import { ROLES, type Role } from "@/lib/auth/roles.ts";
import { PlaceFields, SiteNames, sitesOf, type Place } from "./people-place";
import styles from "./people-place.module.css";

/** The form that asks somebody in. `first` is the site that a link to this page named, and `opens` the page of it where they land. */
export function InviteForm({ workspace, sites, first, opens }: { workspace: { id: string }; sites: Roster["sites"]; first?: string; opens?: string }) {
  const begin: Place = { role: "viewer", all: !first, ticked: first ? [first] : [] };
  const { busy, error, act } = useAct(), toast = useToast(), [place, setPlace] = useState(begin), [lands, setLands] = useState(opens), box = useRef<HTMLFormElement>(null);
  // A link that names a site is about this form, which stands below everybody who is here already. The frame begins at the top, so this comes after it.
  useEffect(() => { if (!first) return; const next = requestAnimationFrame(() => { box.current?.scrollIntoView({ block: "start" }); box.current?.querySelector("input")?.focus({ preventScroll: true }); }); return () => cancelAnimationFrame(next); }, [first]);
  return <form ref={box} className={cx(ui.card, ui.form, styles.invite)} onSubmit={event => {
    event.preventDefault(); const form = event.currentTarget, email = String(new FormData(form).get("email"));
    // Back to the smallest role, so that nobody becomes an admin because the one before was meant to.
    act(() => invite(workspace.id, { email, role: place.role, sites: sitesOf(place), opens: lands ?? null }), asked => { toast("Invitation sent", `We have written to ${asked.email}.`); form.reset(); setPlace(begin); });
  }}>
    <Input label="Email" name="email" type="email" autoComplete="off" required />
    <div className={ui.fields}><PlaceFields place={place} onChange={setPlace} sites={sites} /></div>
    {lands && <div className={ui.row}><p className={ui.hint}>They land on <span className={ui.code}>{lands}</span>.</p><Button size="sm" variant="secondary" onClick={() => setLands(undefined)}>Begin with the overview instead</Button></div>}
    {error && <Alert tone="danger" title={error} />}
    <div><Button type="submit" loading={busy}>Send invitation</Button></div>
    <AboutAddress whose="their" />
  </form>;
}

export interface Waiting { id: string; email: string; role: Role; /** Names, null for every site. */ sites: string[] | null; opens: string | null; by: string; until: string }
export function OpenInvitations({ workspace, again, invitations }: { workspace: { id: string }; /** Not while the workspace is locked. */ again: boolean; invitations: Waiting[] }) {
  const { busy, error, act } = useAct(), toast = useToast(), [chosen, choose] = useState<string>();
  return <div className={ui.stack}>
    <div className={ui.group}>{invitations.map(({ id, email, role, sites, opens, by, until }) => <div key={id} className={ui.item}>
      <div className={ui.itemText}><strong>{email}</strong><span className={ui.hint}>{ROLES[role].label}. <SiteNames sites={sites} />. Invited by {by}. Works until {until}.</span>{opens && <span className={ui.hint}>Lands on <span className={ui.code}>{opens}</span></span>}</div>
      <div className={ui.itemActions}>
        {again && <Button size="sm" variant="secondary" aria-label={`Send the invitation to ${email} again`} loading={busy && chosen === id} disabled={busy && chosen !== id} onClick={() => { choose(id); act(() => resendInvitation(workspace.id, id), () => toast("Invitation sent again", "The link in the mail before no longer works.")); }}>Send again</Button>}
        <ConfirmButton label={`Withdraw the invitation to ${email}`} title="Withdraw this invitation?" text={`The link that ${email} got stops working.`} confirm="Withdraw" done="Invitation withdrawn" action={() => withdrawInvitation(workspace.id, id)}>Withdraw</ConfirmButton>
      </div>
    </div>)}</div>
    {error && <Alert tone="danger" title={error} />}
  </div>;
}
