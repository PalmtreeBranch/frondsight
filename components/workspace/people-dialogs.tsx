"use client";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { changeMember, giveOwnership, removeMember } from "@/app/actions/people";
import type { Result } from "@/app/actions/run";
import { useAct } from "@/components/app/act";
import { ConfirmDialog, useWayBack } from "@/components/app/confirm";
import { useService, useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { PasswordField } from "@/components/arc/password-field/password-field";
import type { Listed, Roster } from "@/lib/accounts/roster.ts";
import type { Role } from "@/lib/auth/roles.ts";
import { asksAbout, everywhere, lessOf, named, reaches, sitesNext, type Left, type Reach } from "@/lib/workspace/beyond.ts";
import { PlaceFields, sitesOf, type Place } from "./people-place";
import styles from "./people-place.module.css";

/** What an admin does with the place of somebody else. Each says before what it means for what that person made. */

type Workspace = { id: string; name: string };
/** What the server says is over: invitations that they sent, and things that they made while the question stood open. */
export interface Over { withdrawn: string[]; ended: string[] }
interface Asked { workspace: Workspace; person: Listed; roster: Roster; open: boolean; onOpenChange: (open: boolean) => void; over: (what: Over) => void }

/** What of theirs goes on, each with a tick for ending it. It keeps in mind what was unticked, also while the list changes with the role above it. */
function useLeft() {
  const [kept, setKept] = useState<string[]>([]);
  const list = (left: Left[], title: string) => left.length > 0 && <fieldset className={styles.choice}><legend>{title}</legend>
    <div className={cx(ui.group, styles.left)}>{left.map(({ id, name, about }) => <Checkbox key={id} label={name} description={about} checked={!kept.includes(id)} onCheckedChange={on => setKept(on === true ? kept.filter(one => one !== id) : [...kept, id])} />)}</div>
    <p className={cx(ui.hint, styles.below)}>What you leave unticked goes on in your name.</p>
  </fieldset>;
  return { list, keep: (left: Left[]) => left.filter(({ id }) => kept.includes(id)).map(({ id }) => id) };
}
/** What of the answer the question did not say. */
const news = (result: { withdrawn: string[]; ended: { id: string; name: string }[] }, listed: Left[]): Over => ({ withdrawn: result.withdrawn, ended: result.ended.filter(({ id }) => !listed.some(one => one.id === id)).map(({ name }) => name) });
/** What is said about somebody whose place was changed. Without a role they were taken out while the question stood open, and there is no place to change any more. */
export const saidOf = (role: Role | null, email: string): [title: string, description?: string] => (role ? ["Saved"] : ["Nothing was saved", `${email} no longer has access.`]);
const nameIn = ({ sites }: Roster) => (id: string) => sites.find(site => site.id === id)?.name;

/** The end of a form in a dialog. It stays in sight, however long the form is, and why nothing was saved stands in it: above a long list nobody would see that. */
export function Foot({ submit, busy, error }: { submit: string; busy: boolean; error?: string }) {
  return <div className={styles.foot}>{error && <Alert tone="danger" title={error} />}<div className={ui.row}><Button type="submit" loading={busy}>{submit}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div></div>;
}

/** A dialog with a form, for what can be changed again. */
function FormDialog({ title, text, submit, action, open, onOpenChange, children }: { title: string; text?: string; submit: string; action: () => Promise<Result>; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  const { busy, error, setError, act } = useAct(), { way } = useWayBack(), form = useRef<HTMLFormElement>(null);
  // The cursor begins with what there is to choose or to type, and not with the cross that closes it.
  const begin = (event: Event) => { way.onOpenAutoFocus(); const first = form.current?.querySelector<HTMLElement>("input:checked") ?? form.current?.querySelector<HTMLElement>("input"); if (first) { event.preventDefault(); first.focus(); } };
  return <Dialog open={open} onOpenChange={next => { onOpenChange(next); setError(undefined); }}><DialogContent title={title} description={text} {...way} onOpenAutoFocus={begin}>
    <form ref={form} className={ui.form} onSubmit={event => { event.preventDefault(); act(action, () => onOpenChange(false)); }}>
      {children}<Foot submit={submit} busy={busy} error={error} />
    </form>
  </DialogContent></Dialog>;
}

export function ChangeDialog({ workspace, person, roster, over, ...dialog }: Asked) {
  const ids = roster.sites.map(({ id }) => id), [place, setPlace] = useState<Place>({ role: person.role, all: !person.sites, ticked: (person.sites ?? []).filter(id => ids.includes(id)) }), left = useLeft(), toast = useToast(), name = nameIn(roster);
  const chosen = sitesOf(place), next: Reach = { role: place.role, sites: sitesNext(person.sites, chosen, ids) }, ready = !chosen || chosen.length > 0;
  // With nothing ticked they would lose everything, and that cannot be saved.
  const past = ready ? asksAbout(person.left, person, next) : [], less = ready ? lessOf(person.left, person, next, name) : [], lost = ready ? ids.filter(id => reaches(person, id) && !reaches(next, id)) : [], terms = person.terms.filter(id => lost.includes(id)), lower = everywhere(person.role) && !everywhere(place.role);
  return <FormDialog {...dialog} title={`Change ${person.email}`} submit="Save" action={async () => {
    const result = await changeMember(workspace.id, person.id, { role: place.role, sites: chosen }, left.keep(past));
    if (result.ok) { over(news(result, past)); toast(...saidOf(result.role, person.email)); }
    return result;
  }}>
    <PlaceFields place={place} onChange={setPlace} sites={roster.sites} />
    {left.list(past, "Also revoke what goes further than that")}
    {(less.length > 0 || lost.length > 0 || lower) && <ul className={ui.bullets}>
      {lost.length > 0 && <li>Alerts and summaries of {named(lost.map(id => name(id)!))} stop coming to them.</li>}
      {less.map(line => <li key={line}>{line}</li>)}
      {terms.length > 0 && <li>{TERMS(terms.map(id => name(id)!))}</li>}
      {person.apps.length > 0 && <li>Their connected apps stay, and read no more than they may: {person.apps.join(", ")}.</li>}
      {lower && <li>Invitations that they sent end.</li>}
    </ul>}
  </FormDialog>;
}
const TERMS = (names: string[]) => `The search terms of ${named(names)} come with their Google account, so that connection ends.`;

export function RemoveDialog({ workspace, person, roster, over, ...dialog }: Asked) {
  const left = useLeft(), { hosted } = useService(), all = asksAbout(person.left, person, null), name = nameIn(roster), slack = roster.slack.filter(id => reaches(person, id));
  return <ConfirmDialog {...dialog} title={hosted ? `Remove ${person.email} from ${workspace.name}?` : `Remove ${person.email}?`} text={`They lose every site ${hosted ? `of ${workspace.name}` : "here"} at once. Notes and funnels that they wrote stay.`} confirm="Remove" done="Access removed" action={async () => {
    const result = await removeMember(workspace.id, person.id, left.keep(all));
    if (result.ok) over(news(result, all));
    return result;
  }}>
    {left.list(all, "Also revoke what they made")}
    <ul className={ui.bullets}>
      {person.apps.length > 0 && <li>Their connected apps are disconnected: {person.apps.join(", ")}.</li>}
      <li>Alerts and summaries stop coming to them.</li>
      {person.terms.length > 0 && <li>{TERMS(person.terms.map(id => name(id)!))}</li>}
      {everywhere(person.role) && hosted && <li>Invitations that they sent end.</li>}
      {slack.length > 0 && <li>Messages to Slack go on. Look whether they can still read the channel of {slack.map((id, i) => <span key={id}>{i > 0 && (i === slack.length - 1 ? " and " : ", ")}<Link className={ui.link} href={`/${id}/settings?tab=notifications`}>{name(id)}</Link></span>)}.</li>}
    </ul>
  </ConfirmDialog>;
}

export function OwnerDialog({ workspace, person, open, onOpenChange }: Omit<Asked, "over" | "roster">) {
  const { hosted } = useService(), toast = useToast(), [password, setPassword] = useState(""), what = hosted ? workspace.name : "this install";
  return <FormDialog open={open} onOpenChange={onOpenChange} title={`Make ${person.email} the owner of ${what}?`} text="You stay an admin, and the new owner can remove you." submit="Make owner" action={async () => {
    const result = await giveOwnership(workspace.id, person.id, password);
    if (result.ok) toast("Handed over", `${result.email} owns ${what} now.`);
    return result;
  }}><PasswordField label="Your password" name="current" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></FormDialog>;
}
