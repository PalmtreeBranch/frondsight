"use client";
import { useState } from "react";
import { askProvider, linkProvider, saveProviderSecret, unlinkProvider } from "@/app/actions/payments";
import { useAct } from "@/components/app/act";
import { ConfirmDialog } from "@/components/app/confirm";
import { LinkButton } from "@/components/app/link-button";
import { useKey } from "@/components/app/other-account";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { useRefresh } from "@/components/app/use-refresh";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Select } from "@/components/arc/select/select";

export interface Guide { id: string; name: string; fields: { name: string; label: string; example: string; secret: boolean }[]; steps: string[]; /** Where the key is made over there. */ page: string | null }
export interface ProviderRow extends Guide {
  test: boolean; shop: string | null; said: string; reading: boolean; stopped: boolean; error: string | null; without: string[]; /** That the key ends, when the day is near. */ until: string | null; alone: string | null; /** That Stripe tells of some of them as well. */ once: string | null; /** Why a payment takes longer than one would think. */ slow: string | null; /** Where the checkout can say whose payment it is. */ place: string;
  hook: { state: "made" | "set" | "broken" | "none"; said: string; steps: string[]; events: string[]; secret: string | null; ours: boolean; reachable: boolean };
}

function KeyForm({ siteId, guide, again, onDone }: { siteId: string; guide: Guide; again?: boolean; onDone?: () => void }) {
  const toast = useToast(), { busy, error, send, question } = useKey(guide.name, data => linkProvider(siteId, guide.id, data), () => { toast(`${guide.name} is connected`, "Reading what happened so far."); onDone?.(); });
  return <>{question}<form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); send(new FormData(event.currentTarget)); }}>
    <ol className={ui.numbered}>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
    {guide.page && <div className={ui.row}><LinkButton href={guide.page} external variant="secondary" size="md">Open {guide.name}</LinkButton></div>}
    {guide.fields.map(({ name, label, example, secret }) => (secret ? <PasswordField key={name} name={name} label={label} placeholder={example} autoComplete="off" description="It is stored encrypted, and not shown again." required /> : <Input key={name} name={name} label={label} placeholder={example} autoComplete="off" required />))}
    {!again && <p className={ui.hint}>{`We have not tried this with a real ${guide.name} account yet. Compare the totals once everything is read, and write to us if they differ.`}</p>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>{again ? "Use this key" : `Connect ${guide.name}`}</Button>{again && <Button variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>}</div>
  </form></>;
}

export function AddProvider({ siteId, guides }: { siteId: string; guides: Guide[] }) {
  const [id, setId] = useState(""), guide = guides.find(item => item.id === id);
  return <div className={ui.stack}>
    <Select label="Connect another one" placeholder="Choose where you sell" value={id} onValueChange={setId} options={guides.map(({ id, name }) => ({ value: id, label: name }))} />
    {guide && <KeyForm key={guide.id} siteId={siteId} guide={guide} />}
  </div>;
}

function Hook({ siteId, row: { id, name, hook } }: { siteId: string; row: ProviderRow }) {
  const { busy, error, act } = useAct(), toast = useToast(), set = hook.state !== "none";
  if (hook.state === "made") return <p className={ui.hint}>{name} says at once when somebody pays. {hook.said}</p>;
  return <details><summary className={ui.link}>{set && !hook.ours ? "How the webhook is set up" : "To know at once when somebody pays"}</summary><div className={ui.stack}>
    {!hook.reachable && <Alert tone="info" title={`${name} cannot reach this address`}>It has to be on the internet and start with https. Payments are read without it as well, only later.</Alert>}
    {hook.state === "broken" && <Alert tone="danger" title="The saved secret cannot be read any more">Paste it again. Until then the messages are turned away.</Alert>}
    {hook.state === "set" && <p className={ui.hint}>{hook.said}</p>}
    <div className={cx(ui.card, ui.form)}><ol className={ui.numbered}>{hook.steps.map(step => <li key={step}>{step}</li>)}</ol></div>
    <CodeBlock language="text" filename="Events" code={hook.events.join("\n")} />
    {hook.ours ? hook.secret && <CodeBlock language="text" filename="Secret" code={hook.secret} />
      : <form className={ui.form} onSubmit={event => { event.preventDefault(); const form = event.currentTarget, data = new FormData(form); act(() => saveProviderSecret(siteId, id, data), () => { toast("Saved"); form.reset(); }); }}>
        <PasswordField label="Signing secret" name="secret" autoComplete="off" description={set ? "One is saved. A new one takes its place." : "It is stored encrypted, and not shown again."} required />
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" variant="secondary" loading={busy}>Save secret</Button></div>
      </form>}
  </div></details>;
}

/** How one connection is doing, and what can be done with it. */
export function ProviderCard({ siteId, row, locked }: { siteId: string; row: ProviderRow; /** The workspace is closed for now, so nothing but disconnecting is left. */ locked: boolean }) {
  const { busy, act } = useAct(), toast = useToast(), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState(false), { name } = row;
  useRefresh(row.reading && !row.stopped ? 5_000 : row.error && !locked ? 30_000 : null);
  return <div className={ui.stack}>
    <div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{name}{row.test && " sandbox"}{row.shop && `, ${row.shop}`}</strong><span className={ui.hint}>{row.said}</span></div>
      <div className={ui.itemActions}>{row.stopped ? <Badge tone="warning">Waiting</Badge> : row.error ? <Badge tone="danger">Failing</Badge> : <Badge tone="success">On</Badge>}
        {!locked && <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => askProvider(siteId, row.id), () => toast(`${name} is asked in a moment`))}>Ask now</Button>}
        <DropdownMenu label="Manage" name={`Manage ${name}`} items={[...(locked ? [] : [{ label: "Use another key", disabled: changing, onSelect: () => setChanging(true) }]), { label: "Disconnect", destructive: true, separatorBefore: !locked, onSelect: () => setLeaving(true) }]} /></div></div></div>
    {row.error && <Alert tone={row.stopped ? "warning" : "danger"} title={row.stopped ? `Nothing is read from ${name} right now` : `${name} could not be read`}>{row.error}</Alert>}
    {row.until && !row.error && <Alert tone="warning" title={row.until}>Make a new one, and paste it under Manage, Use another key.</Alert>}
    {row.without.map(text => <Alert key={text} tone="info" title={text} />)}
    {row.alone && <Alert tone="info" title={row.alone}>They count as revenue, but nobody can tell what led to them. {row.place}</Alert>}
    {changing && <KeyForm siteId={siteId} guide={row} again onDone={() => setChanging(false)} />}
    {row.once && <p className={ui.hint}>{row.once}</p>}
    {!locked && row.slow && <p className={ui.hint}>{row.slow}</p>}
    {!locked && <Hook siteId={siteId} row={row} />}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={`Disconnect ${name}?`} confirm="Disconnect" done={`${name} disconnected`} action={() => unlinkProvider(siteId, row.id)}
      text={row.test ? "The key is removed, and so are the payments and subscriptions from the sandbox." : "The key is removed. Payments and refunds that were read stay. Subscriptions leave, because nobody would say when one ends. Connecting again brings them back."} />
  </div>;
}
