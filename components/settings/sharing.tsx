"use client";
import { useState } from "react";
import { endSharing, shareSite } from "@/app/actions/shares";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { LinkButton } from "@/components/app/link-button";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";

export interface ShareItem { id: string; name: string; money: boolean; ended: boolean; /** What else there is to say about it. */ text: string }
const EMPTY = { name: "", money: false, password: "", ends: "30" };

/** Links to the numbers of this site for people without an account. */
export function Sharing({ siteId, origin, links, ends }: { siteId: string; origin: string; links: ShareItem[]; ends: { value: string; label: string }[] }) {
  const [form, setForm] = useState(EMPTY), [made, setMade] = useState<string>(), { busy, error, act } = useAct(), change = (part: Partial<typeof EMPTY>) => setForm({ ...form, ...part }), address = (id: string) => `${origin}/share/${id}`;
  return <>
    <Section title="Share by a link" hint="Whoever has the link sees the overview of this site, without an account and without changing anything.">
      <form className={`${ui.card} ${ui.form}`} onSubmit={event => { event.preventDefault(); act(() => shareSite(siteId, form), result => { setMade(result.id); setForm(EMPTY); }); }}>
        <div className={ui.pair}>
          <Input label="Name" value={form.name} onChange={event => change({ name: event.target.value })} placeholder="Investors" description="Only your team sees it." maxLength={60} required />
          <Select label="How long it works" value={form.ends} onValueChange={ends => change({ ends })} options={ends} description="After that, its page is gone." />
        </div>
        <Switch label="Show amounts of money and paying customers" checked={form.money} onCheckedChange={money => change({ money })} />
        <PasswordField label="Password, if you want one" value={form.password} onChange={event => change({ password: event.target.value })} description="8 characters or more. Send it apart from the link." autoComplete="new-password" />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Make the link</Button></div>
      </form>
      {made && <Alert tone="success" title="The link is ready"><span className={ui.address}><span>{address(made)}</span><CopyButton value={address(made)} label="Copy the link" /></span></Alert>}
    </Section>
    <Section title="Links" hint="It shows visitors, page views, what came of them, and lists of ten. Never single visits, accounts or people.">
      {links.length ? <div className={ui.group}>{links.map(link => <div key={link.id} className={ui.item}>
        <div className={ui.itemText}><strong>{link.name} {link.ended && <Badge>Ended</Badge>}{link.money && <Badge>With money</Badge>}</strong>{!link.ended && <span className={ui.address}><span>{address(link.id)}</span><CopyButton iconOnly variant="plain" value={address(link.id)} label={`Copy the link ${link.name}`} /></span>}<span className={ui.hint}>{link.text}</span></div>
        <div className={ui.itemActions}>{!link.ended && <LinkButton href={address(link.id)} external variant="secondary">Open</LinkButton>}
          <ConfirmButton label={`${link.ended ? "Remove" : "End"} ${link.name}`} title={link.ended ? `Remove ${link.name}?` : `End ${link.name}?`} text={link.ended ? "It no longer works anyway." : "Whoever has the link sees nothing from now on. It cannot be brought back, but you can make another one."} confirm={link.ended ? "Remove" : "End the link"} done={link.ended ? "Removed" : "The link has ended"} action={() => endSharing(siteId, link.id)}>{link.ended ? "Remove" : "End"}</ConfirmButton></div>
      </div>)}</div> : <p className={ui.hint}>There is no link yet.</p>}
    </Section>
  </>;
}
