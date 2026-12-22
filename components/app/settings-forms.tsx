"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { addMember, changePassword, createKey, deleteKey, deleteSite, deleteSource, removeMember, saveDelivery, saveSite, saveSource, saveStripe, sendTest, syncNow, testSource, toggleSource } from "@/app/actions/site";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import { Textarea } from "@/components/arc/textarea/textarea";
import type { SourceCheck } from "@/lib/sync/run.ts";
import { count } from "@/lib/format.ts";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

/** A form that saves in place: a toast when it worked, the reason next to the button when it did not. */
function SaveForm({ action, done, submit = "Save changes", variant = "primary", reset, children, extra }: { action: (form: FormData) => Promise<Result<any>>; done: string; submit?: string; variant?: "primary" | "secondary"; reset?: boolean; children: ReactNode; extra?: ReactNode }) {
  const [busy, start] = useTransition(), [error, setError] = useState<string>(), toast = useToast(), form = useRef<HTMLFormElement>(null);
  return <form ref={form} className={cx(ui.card, ui.form)} onSubmit={event => {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    start(async () => { setError(undefined); const result = await action(data); if (!result.ok) return setError(result.error); toast(done); if (reset) form.current?.reset(); });
  }}>
    {children}{error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" variant={variant} loading={busy}>{submit}</Button>{extra}</div>
  </form>;
}

export interface SiteValues { id: string; name: string; hostnames: string[]; timezone: string; currency: string; account_noun: string; signup_event: string; account_label_prop: string | null; account_link_template: string | null; privacy_guard: boolean }
export function SiteForm({ site, events }: { site: SiteValues; events: string[] }) {
  return <SaveForm action={form => saveSite(site.id, form)} done="Site saved">
    <div className={ui.fields}>
      <Input label="Name" name="name" defaultValue={site.name} maxLength={60} required /><Input label="Domains" name="hostnames" defaultValue={site.hostnames.join(", ")} description="Visits from other domains are ignored. Empty accepts any." autoCapitalize="none" />
      <Input label="Time zone" name="timezone" defaultValue={site.timezone} required /><Input label="Currency" name="currency" defaultValue={site.currency} maxLength={3} required />
      <Input label="What is a customer called?" name="account_noun" defaultValue={site.account_noun} maxLength={24} required /><Input label="Signup event" name="signup_event" defaultValue={site.signup_event} list="events" description="Links a new customer to the visit it came from." autoCapitalize="none" required />
      <Input label="Property shown with the id" name="account_label_prop" defaultValue={site.account_label_prop ?? ""} placeholder="plan" description="Such as the plan or the country. Not a name." autoCapitalize="none" />
      <Input label="Link to a customer in your app" name="account_link_template" type="url" defaultValue={site.account_link_template ?? ""} placeholder="https://admin.acme.com/orgs/{id}" />
    </div>
    <datalist id="events">{events.map(name => <option key={name} value={name} />)}</datalist>
    <Switch name="privacy_guard" label="Drop values that look personal" defaultChecked={site.privacy_guard} />
    <p className={ui.hint}>Email addresses, phone numbers and long free text are removed before anything is stored. Keep this on unless you have a reason not to.</p>
  </SaveForm>;
}

export function DeleteSite({ siteId, name }: { siteId: string; name: string }) {
  const [typed, setTyped] = useState(""), [busy, start] = useTransition(), [error, setError] = useState<string>();
  return <Dialog><DialogTrigger asChild><Button variant="danger" size="sm">Delete site</Button></DialogTrigger><DialogContent title={`Delete ${name}?`} description="Every event, funnel, alert and key of this site is removed for good.">
    <form className={ui.form} onSubmit={event => { event.preventDefault(); start(async () => { const result = await deleteSite(siteId, typed); if (result && !result.ok) setError(result.error); }); }}>
      <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" />{error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete this site</Button></div>
    </form></DialogContent></Dialog>;
}

export function DeliveryForm({ siteId, emails, weekly, slack, emailReady }: { siteId: string; emails: string[]; weekly: boolean; slack: boolean; emailReady: boolean }) {
  const [busy, start] = useTransition(), [test, setTest] = useState<{ ok: boolean; text: string }>();
  return <SaveForm action={form => saveDelivery(siteId, form)} done="Notifications saved" extra={<Button variant="secondary" loading={busy} onClick={() => start(async () => { setTest(undefined); const result = await sendTest(siteId); setTest(result.ok ? { ok: true, text: `Sent to ${result.sent.join(" and ")}` } : { ok: false, text: result.error }); })}>Send the weekly summary now</Button>}>
    <Input label="Slack webhook" name="slack" type="url" placeholder={slack ? "Saved. Paste a new one to replace it" : "https://hooks.slack.com/services/..."} description="Made in Slack under Incoming Webhooks. It is stored encrypted." autoComplete="off" />
    {slack && <Switch name="slack_remove" label="Remove the saved webhook" />}
    <Input label="Email addresses" name="emails" defaultValue={emails.join(", ")} placeholder="you@acme.com, team@acme.com" description={emailReady ? "Separate several with a comma." : "Email needs SMTP_URL and MAIL_FROM on the server first."} />
    <Switch name="weekly_summary" label="Weekly summary, on Monday morning" defaultChecked={weekly} />
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
  </SaveForm>;
}

export const StripeForm = ({ siteId, saved }: { siteId: string; saved: boolean }) => <SaveForm action={form => saveStripe(siteId, form)} done="Stripe saved" submit={saved ? "Replace secret" : "Save secret"} reset>
  <PasswordField label="Signing secret" name="secret" placeholder="whsec_..." autoComplete="off" description={saved ? "A secret is saved. Leave empty and save to disconnect Stripe." : "Shown by Stripe when you open the webhook."} required={!saved} />
</SaveForm>;

export interface KeyRow { id: string; name: string; kind: "read" | "write"; prefix: string; used: string }
export function Keys({ siteId, keys, kind, origin, editable }: { siteId: string; keys: KeyRow[]; kind: "read" | "write"; origin: string; editable: boolean }) {
  const [name, setName] = useState(""), [made, setMade] = useState<string>(), [error, setError] = useState<string>(), [busy, start] = useTransition(), toast = useToast();
  return <div className={ui.stack}>
    {keys.length > 0 && <div className={ui.group}>{keys.map(key => <div key={key.id} className={ui.item}><div className={ui.itemText}><strong>{key.name}</strong><span className={ui.hint}><span className={ui.code}>{key.prefix}…</span> Last used: {key.used}</span></div>
      {editable && <Button variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => { const result = await deleteKey(siteId, key.id); toast(result.ok ? "Key revoked" : result.error); })}>Revoke</Button>}</div>)}</div>}
    {made && <div className={ui.stack}><Alert tone="success" title="Copy the key now">It is not shown again.</Alert><CodeBlock language="bash" filename={kind === "read" ? "Connect Claude Code" : ".env"} code={kind === "read" ? `claude mcp add --transport http frondsight ${origin}/api/mcp --header "Authorization: Bearer ${made}"` : `FRONDSIGHT_URL=${origin}\nFRONDSIGHT_WRITE_KEY=${made}`} /></div>}
    {editable && <form className={ui.row} style={{ alignItems: "end" }} onSubmit={event => { event.preventDefault(); start(async () => { setError(undefined); const result = await createKey(siteId, name, kind); if (result.ok) { setMade(result.key); setName(""); } else setError(result.error); }); }}>
      <div className={ui.grow}><Input label="Name of the new key" value={name} onChange={event => setName(event.target.value)} placeholder={kind === "read" ? "Claude" : "Production server"} maxLength={60} required /></div><Button type="submit" loading={busy}>Create key</Button></form>}
    {error && <Alert tone="danger" title={error} />}
  </div>;
}

type Check = { check: SourceCheck; grants: string; tables: { table: string; columns: string[] }[] };
export interface SourceRow { id: string; name: string; url_env: string; mapping: string; enabled: boolean; state: string; reading: boolean; error: string | null; warnings: string[]; streams: { stream: string; rows: number }[] }
export function SourceForm({ siteId, source, example, variables }: { siteId: string; source?: SourceRow; example: string; variables: string[] }) {
  const [values, setValues] = useState({ name: source?.name ?? "Production database", url_env: source?.url_env ?? variables[0] ?? "SOURCE_DATABASE_URL", mapping: source?.mapping ?? example });
  const [busy, start] = useTransition(), [error, setError] = useState<string>(), [result, setResult] = useState<Check>(), toast = useToast();
  const set = (change: Partial<typeof values>) => { setValues({ ...values, ...change }); setResult(undefined); };
  const act = (work: () => Promise<void>) => start(async () => { setError(undefined); await work(); });
  return <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); act(async () => { const saved = await saveSource(siteId, source?.id ?? null, values); if (!saved.ok) setError(saved.error); else toast("Database saved", "Reading it now, and every few minutes from here on."); }); }}>
    <div className={ui.fields}><Input label="Name" value={values.name} onChange={event => set({ name: event.target.value })} maxLength={60} required /><Input label="Variable that holds the address" value={values.url_env} onChange={event => set({ url_env: event.target.value })} description="The connection string stays on the server, never here." autoCapitalize="none" required /></div>
    <Textarea label="Mapping" value={values.mapping} onChange={event => set({ mapping: event.target.value })} rows={18} spellCheck={false} description="Which tables and columns to read, as JSON. Only the columns named here ever leave your database." style={{ fontFamily: "var(--font-code)", fontSize: 13 }} required />
    {error && <Alert tone="danger" title={error} />}
    {result && <div className={ui.stack}>
      {result.check.ok ? <Alert tone="success" title="Everything in the mapping can be read">{result.check.counts.map(row => `${row.stream}: ${count(row.rows)} rows`).join(", ")}</Alert> : <Alert tone="danger" title="The mapping does not work yet"><ul className={ui.list}>{result.check.problems.map(problem => <li key={problem}>{problem}</li>)}</ul></Alert>}
      {result.check.warnings.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{result.check.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
      <p className={ui.hint}>Run this in your database to make a role that can read these columns and nothing else:</p><CodeBlock language="sql" filename="frondsight_reader.sql" maxLines={12} code={result.grants} />
    </div>}
    <div className={cx(ui.row, ui.between)}><div className={ui.row}><Button type="submit" loading={busy}>{source ? "Save changes" : "Connect database"}</Button><Button variant="secondary" disabled={busy} onClick={() => act(async () => { const next = await testSource(siteId, values); if (next.ok) setResult(next); else { setResult(undefined); setError(next.error); } })}>Check mapping</Button></div>
      {source && <Button variant="ghost" disabled={busy} onClick={() => act(async () => { const gone = await deleteSource(siteId, source.id); toast(gone.ok ? "Database disconnected" : gone.error); })}>Disconnect</Button>}</div>
  </form>;
}

export function SourceState({ siteId, source, editable }: { siteId: string; source: SourceRow; editable: boolean }) {
  const [busy, start] = useTransition(), toast = useToast(), router = useRouter();
  // The first read of a large database takes minutes, so the row counts move while it runs.
  useEffect(() => { if (!source.reading) return; const timer = setInterval(() => router.refresh(), 2000); return () => clearInterval(timer); }, [source.reading, router]);
  return <div className={ui.stack}><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{source.name}</strong><span className={ui.hint}>{source.state}{source.streams.length > 0 && `. ${source.streams.map(row => `${row.stream}: ${count(row.rows)} rows`).join(", ")}`}</span></div>
    <div className={ui.itemActions}>{source.error ? <Badge tone="danger">Failing</Badge> : source.enabled ? <Badge tone="success">On</Badge> : <Badge>Paused</Badge>}
      {editable && <><Button variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => { const result = await toggleSource(siteId, source.id, !source.enabled); toast(result.ok ? (source.enabled ? "Paused" : "Reading again") : result.error); })}>{source.enabled ? "Pause" : "Resume"}</Button><Button variant="secondary" size="sm" loading={busy} onClick={() => start(async () => { const result = await syncNow(siteId, source.id); toast(result.ok ? (result.skipped ? "A sync is already running" : result.rows === 1 ? "Read 1 row" : `Read ${count(result.rows)} rows`) : "The sync failed"); })}>Sync now</Button></>}</div></div></div>
    {source.error && <Alert tone="danger" title="The last sync failed">{source.error}</Alert>}
    {source.warnings.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{source.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
  </div>;
}

export function Team({ members, me, editable }: { members: { id: string; email: string; role: string }[]; me: string; editable: boolean }) {
  const [busy, start] = useTransition(), [made, setMade] = useState<{ email: string; password: string }>(), [error, setError] = useState<string>(), [role, setRole] = useState("viewer"), toast = useToast();
  return <div className={ui.stack}>
    <div className={ui.group}>{members.map(member => <div key={member.id} className={ui.item}><div className={ui.itemText}><strong>{member.email}</strong><span className={ui.hint}>{member.role === "admin" ? "Admin" : "Viewer"}{member.id === me && ", you"}</span></div>
      {editable && member.id !== me && <Button variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => { const result = await removeMember(member.id); toast(result.ok ? "Access removed" : result.error); })}>Remove</Button>}</div>)}</div>
    {made && <div className={ui.stack}><Alert tone="success" title={`${made.email} can sign in with this password`}>Send it to them safely. It is not shown again, and they can change it after signing in.</Alert><CodeBlock language="text" filename="Password" code={made.password} /></div>}
    {editable && <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); const form = event.currentTarget, data = new FormData(form); data.set("role", role); start(async () => { setError(undefined); const result = await addMember(data); if (result.ok) { setMade({ email: result.email, password: result.password }); form.reset(); } else setError(result.error); }); }}>
      <div className={ui.fields}><Input label="Email" name="email" type="email" autoComplete="off" required /><Select label="Role" value={role} onValueChange={setRole} options={[{ value: "viewer", label: "Viewer, can read reports" }, { value: "admin", label: "Admin, can change everything" }]} /></div>
      {error && <Alert tone="danger" title={error} />}<div><Button type="submit" loading={busy}>Give access</Button></div></form>}
  </div>;
}

export const PasswordForm = () => <SaveForm action={changePassword} done="Password changed" submit="Change password" variant="secondary" reset>
  <div className={ui.fields}><PasswordField label="Current password" name="current" autoComplete="current-password" required /><PasswordField label="New password" name="next" autoComplete="new-password" minLength={10} description="At least 10 characters. Your other devices are signed out." required /></div>
</SaveForm>;
