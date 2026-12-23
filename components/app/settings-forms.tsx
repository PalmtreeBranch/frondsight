"use client";
import { useRef, useState, type ReactNode } from "react";
import { addMember, changePassword, createKey, deleteKey, deleteSite, removeMember, resetPassword, saveDelivery, saveSite, saveStripe, sendTest, setRole } from "@/app/actions/site";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { AIMS, aimEvent } from "@/lib/aim.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { useAct } from "./act";
import { ConfirmButton, ConfirmDialog } from "./confirm";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

/** A form that saves in place: a toast when it worked, the reason next to the button when it did not. */
function SaveForm({ action, done, submit = "Save changes", variant = "primary", reset, children, extra, onDirty }: { action: (form: FormData) => Promise<Result<any>>; done: string; submit?: string; variant?: "primary" | "secondary"; reset?: boolean; children: ReactNode; extra?: ReactNode; onDirty?: (dirty: boolean) => void }) {
  const { busy, error, act } = useAct(), toast = useToast(), form = useRef<HTMLFormElement>(null);
  return <form ref={form} className={cx(ui.card, ui.form)} onChange={() => onDirty?.(true)} onSubmit={event => {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    act(() => action(data), () => { toast(done); onDirty?.(false); if (reset) form.current?.reset(); });
  }}>
    {children}{error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" variant={variant} loading={busy}>{submit}</Button>{extra}</div>
  </form>;
}

export interface SiteValues { id: string; name: string; hostnames: string[]; timezone: string; currency: string; account_noun: string; signup_event: string; account_label_prop: string | null; account_link_template: string | null; privacy_guard: boolean; retention_months: number | null; short_days: number; aim: string | null }
const EARLY = [[0, "Counts as lost"], [1, "Does not count within a day"], [3, "Does not count within 3 days"], [7, "Does not count within a week"], [14, "Does not count within 14 days"], [30, "Does not count within 30 days"]] as const;
const KEEP = [[0, "For good"], [3, "3 months"], [6, "6 months"], [12, "1 year"], [24, "2 years"], [36, "3 years"], [60, "5 years"]] as const;
export function SiteForm({ site, nouns, events }: { site: SiteValues; nouns: string; events: string[] }) {
  const own = [...new Set([...events, ...(aimEvent(site.aim) ? [aimEvent(site.aim)!] : [])])];
  return <SaveForm action={form => saveSite(site.id, form)} done="Site saved">
    <div className={ui.fields}>
      <Input label="Name" name="name" defaultValue={site.name} maxLength={60} required /><Input label="Domains" name="hostnames" defaultValue={site.hostnames.join(", ")} description="Separate several with a comma. Subdomains are included. Visits from other domains are ignored, and an empty field accepts any." autoCapitalize="none" />
      <Input label="Time zone" name="timezone" defaultValue={site.timezone} required /><Input label="Currency" name="currency" defaultValue={site.currency} maxLength={3} required />
      <Input label="What is a customer called?" name="account_noun" defaultValue={site.account_noun} maxLength={24} required /><Input label="Signup event" name="signup_event" defaultValue={site.signup_event} list="events" description="Links a new customer to the visit it came from." autoCapitalize="none" required />
      <Input label="Property shown with the id" name="account_label_prop" defaultValue={site.account_label_prop ?? ""} placeholder="plan" description="Such as the plan or the country. Not a name." autoCapitalize="none" />
      <Input label="Link to a customer in your app" name="account_link_template" type="url" defaultValue={site.account_link_template ?? ""} placeholder="https://admin.acme.com/orgs/{id}" />
    </div>
    <Select label="Main figure of the overview" name="aim" defaultValue={site.aim ?? "auto"} options={[{ value: "auto", label: "The one closest to money" }, ...Object.entries(AIMS).map(([value, label]) => ({ value, label: value === "signups" ? `New ${nouns}` : label })), ...own.map(name => ({ value: `event:${name}`, label: humanEvent(name) }))]} description="What your visitors are held against, in the chart and in every list. The others are one click away." />
    <Select label="Keep visits and events" name="retention_months" defaultValue={String(site.retention_months ?? 0)} options={(KEEP.some(([months]) => months === (site.retention_months ?? 0)) ? KEEP : [...KEEP, [site.retention_months!, `${site.retention_months} months`] as const]).map(([months, label]) => ({ value: String(months), label }))} description="Older ones are deleted every few minutes. Payments and customers stay." />
    <Select label="A subscription that ends soon after it began" name="short_days" defaultValue={String(site.short_days)} options={(EARLY.some(([days]) => days === site.short_days) ? EARLY : [...EARLY, [site.short_days, `Does not count within ${site.short_days} days`] as const]).map(([days, label]) => ({ value: String(days), label }))} description="Tests and mistakes look like customers who left. Leave them out if yours end within days." />
    <datalist id="events">{events.map(name => <option key={name} value={name} />)}</datalist>
    <Switch name="privacy_guard" label="Drop values that look personal" defaultChecked={site.privacy_guard} />
    <p className={ui.hint}>Email addresses, phone numbers and long free text are removed before anything is stored. Keep this on unless you have a reason not to.</p>
  </SaveForm>;
}

export function DeleteSite({ siteId, name }: { siteId: string; name: string }) {
  const [typed, setTyped] = useState(""), { busy, error, act } = useAct();
  return <Dialog><DialogTrigger asChild><Button variant="danger" size="sm">Delete site</Button></DialogTrigger><DialogContent title={`Delete ${name}?`} description="Every event, funnel, alert and key of this site is removed for good.">
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => deleteSite(siteId, typed)); }}>
      <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" />{error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete this site</Button></div>
    </form></DialogContent></Dialog>;
}

export function DeliveryForm({ siteId, emails, weekly, slack, unreadable, emailReady }: { siteId: string; emails: string[]; weekly: boolean; slack: boolean; /** A webhook was saved with another APP_SECRET. */ unreadable: boolean; emailReady: boolean }) {
  const { busy, act } = useAct(), [test, setTest] = useState<{ ok: boolean; text: string }>(), [dirty, setDirty] = useState(false);
  const send = () => dirty ? setTest({ ok: false, text: "Save your changes first. The message goes to the addresses that are saved." }) : act(() => sendTest(siteId), result => setTest({ ok: true, text: `Sent to ${result.sent.join(" and ")}` }), text => setTest({ ok: false, text }));
  return <SaveForm action={form => saveDelivery(siteId, form)} done="Notifications saved" onDirty={next => { setDirty(next); setTest(undefined); }} extra={<Button variant="secondary" loading={busy} onClick={send}>Send the weekly summary now</Button>}>
    {unreadable && <Alert tone="danger" title="The saved Slack webhook cannot be read any more">APP_SECRET on the server is not the one it was saved with. Paste the webhook again.</Alert>}
    <Input label="Slack webhook" name="slack" type="url" placeholder={slack ? "Saved. Paste a new one to replace it" : "https://hooks.slack.com/services/..."} description="Made in Slack under Incoming Webhooks. It is stored encrypted." autoComplete="off" />
    {slack && <Switch name="slack_remove" label="Remove the saved webhook" />}
    <Input label="Email addresses" name="emails" defaultValue={emails.join(", ")} placeholder="you@acme.com, team@acme.com" description={emailReady ? "Separate several with a comma." : "Email needs SMTP_URL and MAIL_FROM on the server first."} />
    <Switch name="weekly_summary" label="Weekly summary, on Monday morning" defaultChecked={weekly} />
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
  </SaveForm>;
}

export function StripeForm({ siteId, saved }: { siteId: string; saved: boolean }) {
  return <SaveForm action={form => saveStripe(siteId, form)} done={saved ? "New secret saved" : "Webhook connected"} submit={saved ? "Replace secret" : "Save secret"} variant="secondary" reset
    extra={saved && <ConfirmButton size="md" title="Disconnect the webhook?" text="It no longer brings payments and refunds. What has been recorded stays. Remove the endpoint in Stripe too, so it stops trying." confirm="Disconnect" done="Webhook disconnected" action={() => saveStripe(siteId, new FormData())}>Disconnect</ConfirmButton>}>
    <PasswordField label={saved ? "New signing secret" : "Signing secret"} name="secret" placeholder="whsec_..." autoComplete="off" description="Shown by Stripe when you open the webhook. It is stored encrypted." required />
  </SaveForm>;
}

export interface KeyRow { id: string; name: string; kind: "read" | "write"; prefix: string; used: string }
export function Keys({ siteId, keys, kind, origin, editable }: { siteId: string; keys: KeyRow[]; kind: "read" | "write"; origin: string; editable: boolean }) {
  const [name, setName] = useState(""), [made, setMade] = useState<string>(), { busy, error, act } = useAct();
  return <div className={ui.stack}>
    {keys.length > 0 && <div className={ui.group}>{keys.map(key => <div key={key.id} className={ui.item}><div className={ui.itemText}><strong>{key.name}</strong><span className={ui.hint}><span className={ui.code}>{key.prefix}…</span> Last used: {key.used}</span></div>
      {editable && <ConfirmButton label={`Revoke ${key.name}`} title={`Revoke ${key.name}?`} text={kind === "read" ? "Whatever uses this key can no longer read the reports." : "Whatever uses this key can no longer send events."} confirm="Revoke key" done="Key revoked" action={() => deleteKey(siteId, key.id)}>Revoke</ConfirmButton>}</div>)}</div>}
    {made && <div className={ui.stack}><Alert tone="success" title="Copy the key now">It is not shown again.</Alert><CodeBlock language="bash" filename={kind === "read" ? "Connect Claude Code" : ".env"} code={kind === "read" ? `claude mcp add --transport http frondsight ${origin}/api/mcp --header "Authorization: Bearer ${made}"` : `FRONDSIGHT_URL=${origin}\nFRONDSIGHT_WRITE_KEY=${made}`} /></div>}
    {editable && <form className={ui.row} style={{ alignItems: "end" }} onSubmit={event => { event.preventDefault(); act(() => createKey(siteId, name, kind), result => { setMade(result.key); setName(""); }); }}>
      <div className={ui.grow}><Input label="Name of the new key" value={name} onChange={event => setName(event.target.value)} placeholder={kind === "read" ? "Monthly report" : "Production server"} maxLength={60} required /></div><Button type="submit" loading={busy}>Create key</Button></form>}
    {error && <Alert tone="danger" title={error} />}
  </div>;
}

type Person = { id: string; email: string; role: string };
export function Team({ members, me, editable, origin }: { members: Person[]; me: string; editable: boolean; origin: string }) {
  const { busy, error, act } = useAct(), [made, setMade] = useState<{ email: string; password: string }>(), [role, chooseRole] = useState("viewer"), [asking, setAsking] = useState<{ what: "password" | "remove"; person: Person }>(), [open, setOpen] = useState(false), toast = useToast();
  const ask = (what: "password" | "remove", person: Person) => { setAsking({ what, person }); setOpen(true); };
  return <div className={ui.stack}>
    <div className={ui.group}>{members.map(member => <div key={member.id} className={ui.item}><div className={ui.itemText}><strong>{member.email}</strong><span className={ui.hint}>{member.role === "admin" ? "Admin" : "Viewer"}{member.id === me && ", you"}</span></div>
      {editable && member.id !== me && <DropdownMenu label="Manage" name={`Manage ${member.email}`} items={[
        { label: member.role === "admin" ? "Make a viewer" : "Make an admin", disabled: busy, onSelect: () => act(() => setRole(member.id, member.role === "admin" ? "viewer" : "admin"), () => toast(member.role === "admin" ? "Now a viewer" : "Now an admin"), toast) },
        { label: "Give a new password", onSelect: () => ask("password", member) }, { label: "Remove access", destructive: true, separatorBefore: true, onSelect: () => ask("remove", member) },
      ]} />}</div>)}</div>
    {asking && (asking.what === "remove"
      ? <ConfirmDialog open={open} onOpenChange={setOpen} title={`Remove ${asking.person.email}?`} text="They are signed out and can no longer see any site here." confirm="Remove access" done="Access removed" action={() => removeMember(asking.person.id)} />
      : <ConfirmDialog open={open} onOpenChange={setOpen} title={`New password for ${asking.person.email}?`} text="Their old password stops working, they are signed out everywhere, and the apps they connected have to connect again." confirm="Make a new password" action={async () => { const result = await resetPassword(asking.person.id); if (result.ok) setMade({ email: result.email, password: result.password }); return result; }} />)}
    {made && <div className={ui.stack}><Alert tone="success" title="Send this to them safely">The password is not shown again. They can change it after signing in.</Alert><CodeBlock language="text" filename="Sign-in" code={`${origin}\nEmail: ${made.email}\nPassword: ${made.password}`} /></div>}
    {editable && <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const form = event.currentTarget, data = new FormData(form); data.set("role", role); act(() => addMember(data), result => { setMade({ email: result.email, password: result.password }); form.reset(); }); }}>
      <div className={ui.fields}><Input label="Email" name="email" type="email" autoComplete="off" required /><Select label="Role" value={role} onValueChange={chooseRole} options={[{ value: "viewer", label: "Viewer, can read reports" }, { value: "admin", label: "Admin, can change everything" }]} /></div>
      {error && <Alert tone="danger" title={error} />}<div><Button type="submit" loading={busy}>Give access</Button></div></form>}
  </div>;
}

export const PasswordForm = () => <SaveForm action={changePassword} done="Password changed" submit="Change password" variant="secondary" reset>
  <div className={ui.fields}><PasswordField label="Current password" name="current" autoComplete="current-password" required /><PasswordField label="New password" name="next" autoComplete="new-password" minLength={10} description="At least 10 characters. Your other devices are signed out, and the apps you connected have to connect again." required /></div>
</SaveForm>;
