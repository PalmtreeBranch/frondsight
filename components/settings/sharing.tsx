"use client";
import { useState } from "react";
import { changeSharing, endSharing, shareSite } from "@/app/actions/shares";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { FormDialog } from "@/components/app/form-dialog";
import { LinkButton } from "@/components/app/link-button";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { SHOWS, type Shows } from "@/lib/share/shows.ts";
import styles from "./sharing.module.css";

export interface ShareItem { id: string; name: string; shows: Shows[]; password: boolean; ended: boolean; /** What else there is to say about it. */ text: string }
type Ends = { value: string; label: string }[];
interface Form { name: string; shows: Shows[]; password: string; ends: string }
const EMPTY: Form = { name: "", shows: ["web"], password: "", ends: "30" };
/** What is only about the overview can be ticked only with it. */
const BESIDE: Shows[] = ["sources", "money", "filter"];

function Ticks({ shows, onChange }: { shows: Shows[]; onChange: (shows: Shows[]) => void }) {
  return <fieldset className={styles.part}><legend>What it shows</legend>
    {(Object.keys(SHOWS) as Shows[]).map(key => <Checkbox key={key} label={SHOWS[key].label} description={SHOWS[key].hint} checked={shows.includes(key)} disabled={BESIDE.includes(key) && !shows.includes("web")}
      onCheckedChange={on => onChange(on === true ? [...shows, key] : shows.filter(other => other !== key && !(key === "web" && BESIDE.includes(other))))} />)}
  </fieldset>;
}

/** Links to the numbers of this site for people without an account. */
export function Sharing({ siteId, origin, links, ends }: { siteId: string; origin: string; links: ShareItem[]; ends: Ends }) {
  const [form, setForm] = useState(EMPTY), [made, setMade] = useState<string>(), { busy, error, act } = useAct(), change = (part: Partial<Form>) => setForm({ ...form, ...part }), address = (id: string) => `${origin}/share/${id}`;
  return <>
    <Section title="Share by a link" hint="Whoever has the link sees what you tick, without an account and without changing anything.">
      <form className={`${ui.card} ${ui.form}`} onSubmit={event => { event.preventDefault(); act(() => shareSite(siteId, form), result => { setMade(result.id); setForm(EMPTY); }); }}>
        <div className={ui.pair}>
          <Input label="Name" value={form.name} onChange={event => change({ name: event.target.value })} placeholder="Investors" description="Only your team sees it." maxLength={60} required />
          <Select label="How long it works" value={form.ends} onValueChange={ends => change({ ends })} options={ends} description="After that, its page is gone." />
        </div>
        <Ticks shows={form.shows} onChange={shows => change({ shows })} />
        <PasswordField label="Password, if you want one" value={form.password} onChange={event => change({ password: event.target.value })} description="8 characters or more. Send it apart from the link." autoComplete="new-password" />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Make the link</Button></div>
      </form>
      {made && <Alert tone="success" title="The link is ready"><span className={ui.address}><span>{address(made)}</span><CopyButton value={address(made)} label="Copy the link" /></span></Alert>}
    </Section>
    <Section title="Links" hint="They show sums, and never single visits, accounts or people. A link without a password brings a picture along when it is posted in a chat.">
      {links.length ? <div className={ui.group}>{links.map(link => <div key={link.id} className={ui.item}>
        <div className={ui.itemText}><strong>{link.name} {link.ended && <Badge>Ended</Badge>}{link.shows.includes("money") && <Badge>With money</Badge>}</strong>{!link.ended && <span className={ui.address}><span>{address(link.id)}</span><CopyButton iconOnly variant="plain" value={address(link.id)} label={`Copy the link ${link.name}`} /></span>}<span className={ui.hint}>{link.text}</span></div>
        <div className={ui.itemActions}>{!link.ended && <LinkButton href={address(link.id)} external variant="secondary">Open</LinkButton>}<Change siteId={siteId} link={link} ends={ends} />
          <ConfirmButton label={`${link.ended ? "Remove" : "End"} ${link.name}`} title={link.ended ? `Remove ${link.name}?` : `End ${link.name}?`} text={link.ended ? "It no longer works anyway." : "Whoever has the link sees nothing from now on. It cannot be brought back, but you can make another one."} confirm={link.ended ? "Remove" : "End the link"} done={link.ended ? "Removed" : "The link has ended"} action={() => endSharing(siteId, link.id)}>{link.ended ? "Remove" : "End"}</ConfirmButton></div>
      </div>)}</div> : <p className={ui.hint}>There is no link yet.</p>}
    </Section>
  </>;
}

/** Everything about a link but its address, so nobody has to be sent another one. */
function Change({ siteId, link, ends }: { siteId: string; link: ShareItem; ends: Ends }) {
  const [open, setOpen] = useState(false), [shows, setShows] = useState(link.shows), [until, setUntil] = useState("same"), [secret, setSecret] = useState("same");
  const passwords = [{ value: "same", label: link.password ? "Keep the password" : "Without a password" }, { value: "new", label: link.password ? "A new password" : "With a password" }, ...(link.password ? [{ value: "none", label: "No password" }] : [])];
  return <FormDialog title={`Change ${link.name}`} submit="Save" open={open} onOpenChange={next => { setOpen(next); if (next) { setShows(link.shows); setUntil(link.ended ? "30" : "same"); setSecret("same"); } }} trigger={<Button variant="secondary" aria-label={`Change ${link.name}`} onClick={() => { setShows(link.shows); setUntil(link.ended ? "30" : "same"); setSecret("same"); setOpen(true); }}>Change</Button>}
    action={form => changeSharing(siteId, link.id, { name: String(form.get("name")), shows, password: secret === "new" ? String(form.get("password")) : "", newPassword: secret !== "same", ends: until })}>
    <Input label="Name" name="name" defaultValue={link.name} maxLength={60} required />
    <Ticks shows={shows} onChange={setShows} />
    <Select label="How long it works" value={until} onValueChange={setUntil} options={[{ value: "same", label: link.ended ? "It has ended" : "As before" }, ...ends]} description={until === "same" ? undefined : "Counted from now."} />
    <Select label="Password" value={secret} onValueChange={setSecret} options={passwords} />
    {secret === "new" && <PasswordField label="New password" name="password" description="8 characters or more. Whoever gave the old one is asked again." autoComplete="new-password" minLength={8} required />}
  </FormDialog>;
}
