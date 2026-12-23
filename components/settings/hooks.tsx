"use client";
import { useEffect, useRef, useState } from "react";
import { addAddress, newSecretFor, removeAddress, saveAddress, switchAddress, testAddress } from "@/app/actions/hooks";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import type { Kind } from "@/lib/hooks/send.ts";
import styles from "./notifications-form.module.css";

export interface HookRow {
  id: string; name: string; kind: Kind; host: string; enabled: boolean; /** It took a test. */ works: boolean; /** Hears which account was erased. */ erased: boolean;
  /** Since when nothing arrives there. */ failing?: string; error: string | null; last: string; /** Who put it there, only said on a service. */ by?: string;
  /** Alerts that name it among places of their own. */ alerts: string[];
  /** The webhook of Slack from before there was this list. It can be tested and removed. */ before?: boolean;
}
const WHERE: Record<Kind, string> = { slack: "Slack", discord: "Discord", teams: "Microsoft Teams", own: "Your own program" };
const quoted = (names: string[]) => new Intl.ListFormat("en-GB").format([...names.slice(0, 3).map(name => `"${name}"`), ...(names.length > 3 ? [`${names.length - 3} more`] : [])]);

/** How it stands with an address, in one or two sentences. */
function state({ enabled, works, failing, error, last, before }: HookRow): string {
  if (!enabled) return failing ? `Switched off, because nothing arrived since ${failing}. ${error ?? ""}` : "Switched off. Nothing goes there.";
  if (!works) return error ?? "Nothing goes there until a test has arrived.";
  if (failing || (before && error)) return `${failing ? `Nothing has arrived since ${failing}. ` : ""}${error ?? ""}`;
  return `Last message: ${last}.`;
}

/** One address, with what can be done about it. Its form opens below it. */
function Address({ siteId, hook, busy, onTest, onSecret }: { siteId: string; hook: HookRow; /** Its test is on the way. */ busy: boolean; onTest: () => void; onSecret: (secret: string) => void }) {
  const { id, name, kind, host, enabled, works, failing, error, by, alerts, erased, before } = hook, switching = useAct(), saving = useAct(), [open, setOpen] = useState(false), change = useRef<HTMLButtonElement>(null), left = useRef(false), toast = useToast();
  const close = () => { setOpen(false); saving.setError(undefined); left.current = true; }, others = busy || switching.busy || saving.busy;
  // Whoever closes the form goes on at the button that opened it, once it can be pressed again. Whoever has gone elsewhere meanwhile stays there.
  useEffect(() => { if (left.current && !others) { left.current = false; if (document.activeElement === document.body) change.current?.focus(); } });
  return <div className={styles.address}>
    <div className={styles.line}>
      <div className={ui.itemText}><span className={ui.row}><strong>{name}</strong>{!enabled ? <Badge>Off</Badge> : !works ? <Badge tone="warning">Needs a test</Badge> : failing || (before && error) ? <Badge tone="danger">Nothing arrives</Badge> : null}</span>
        <span className={ui.hint}>{(name !== WHERE[kind] || kind === "own") && `${WHERE[kind]}${kind === "own" && host ? `, ${host}` : ""}. `}{state(hook)}{erased && " Also hears of erased accounts."}{by && ` Added by ${by}.`}</span></div>
      <div className={ui.row}>
        <Button variant="secondary" size="sm" loading={busy} disabled={switching.busy || saving.busy} aria-label={`Send a test to ${name}`} onClick={onTest}>Send a test</Button>
        {!before && <><Button variant="ghost" size="sm" loading={switching.busy} disabled={busy || saving.busy} aria-label={`${enabled ? "Turn off" : "Turn on"} ${name}`} onClick={() => switching.act(() => switchAddress(siteId, id, !enabled))}>{enabled ? "Turn off" : "Turn on"}</Button>
          <Button ref={change} variant="ghost" size="sm" disabled={others} aria-expanded={open} aria-label={`Change ${name}`} onClick={() => (open ? close() : setOpen(true))}>Change</Button></>}
        <ConfirmButton label={`Remove ${name}`} disabled={others} title={`Remove ${name}?`} text={`No more messages go there. To add it again you need the address.${alerts.length ? ` ${alerts.length === 1 ? "The alert" : "The alerts"} ${quoted(alerts)} ${alerts.length === 1 ? "names" : "name"} it as a place of ${alerts.length === 1 ? "its" : "their"} own, and ${alerts.length === 1 ? "loses" : "lose"} it.` : ""}`} confirm="Remove" done="Address removed" action={() => removeAddress(siteId, id)}>Remove</ConfirmButton>
      </div>
    </div>
    {switching.error && <Alert tone="danger" title={switching.error} />}
    {open && <form className={styles.change} aria-label={`Change ${name}`} onSubmit={event => {
      event.preventDefault(); const given = new FormData(event.currentTarget), moved = Boolean(given.get("address"));
      saving.act(() => saveAddress(siteId, id, given), made => { if (made.secret) onSecret(made.secret); close(); toast("Address changed"); if (moved) onTest(); });
    }}>
      <Input label="Name" name="name" defaultValue={name} maxLength={60} autoFocus required />
      <Input label="New address" name="address" type="url" placeholder="Leave it empty to keep the one that is saved" description="A new one gets a test at once, and messages after that." autoComplete="off" />
      {kind === "own" && <div className={styles.tick}><Checkbox name="erased" defaultChecked={erased} label="Also when an account is erased" description="It gets the id of the account, so your program can erase the same. No chat ever does." /></div>}
      {saving.error && <Alert tone="danger" title={saving.error} />}
      <div className={cx(ui.row, ui.between)}><div className={ui.row}><Button type="submit" size="sm" loading={saving.busy}>Save</Button><Button variant="secondary" size="sm" disabled={saving.busy} onClick={close}>Cancel</Button></div>
        {kind === "own" && <ConfirmButton label={`New secret for ${name}`} disabled={saving.busy} title={`Make a new secret for ${name}?`} text="Your program gets the new one now. Until this time tomorrow every message is signed with both, so you can change it over without a gap." confirm="Make a new secret" action={async () => { const made = await newSecretFor(siteId, id); if (made.ok) { onSecret(made.secret); close(); } return made; }}>New secret</ConfirmButton>}</div>
    </form>}
  </div>;
}

/** Chats and programs that get the alerts and summaries of a site. An address is never shown whole again, because whoever knows it can post there. */
export function Hooks({ siteId, hooks }: { siteId: string; hooks: HookRow[] }) {
  const { busy, error, act } = useAct(), testing = useAct(), [secret, setSecret] = useState<string>(), [test, setTest] = useState<{ ok: boolean; text: string }>(), [doing, setDoing] = useState("");
  const send = (id: string) => { setDoing(id); setTest(undefined); testing.act(() => testAddress(siteId, id), ({ test }) => setTest(test), text => setTest({ ok: false, text })); };
  return <div className={ui.stack}>
    {hooks.length > 0 && <div className={ui.group}>{hooks.map(hook => <Address key={hook.id} siteId={siteId} hook={hook} busy={testing.busy && doing === hook.id} onTest={() => send(hook.id)} onSecret={setSecret} />)}</div>}
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
    {secret && <div className={ui.stack}><Alert tone="success" title="Copy the secret now">Every message is signed with it, so your program can tell that it comes from here. It is not shown again.</Alert><CodeBlock language="bash" filename=".env" code={`FRONDSIGHT_WEBHOOK_SECRET=${secret}`} /></div>}
    <form className={cx(ui.card, ui.form)} aria-label="Add a chat or a program" onSubmit={event => {
      event.preventDefault(); const form = event.currentTarget, given = new FormData(form); setSecret(undefined); setTest(undefined);
      act(() => addAddress(siteId, given), made => { form.reset(); setSecret(made.secret); send(made.id); });
    }}>
      <h3 className={ui.cardTitle}>Add a chat or a program</h3>
      <Input label="Address" name="address" type="url" placeholder="https://hooks.slack.com/services/..." description="The webhook of a channel in Slack, Discord or Teams, or an address of your own that takes JSON. It is stored encrypted." autoComplete="off" required />
      <Input label="Name" name="name" placeholder="Team channel" description="What it is called in your alerts." maxLength={60} />
      {error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="secondary" loading={busy} disabled={testing.busy}>Add and send a test</Button></div>
    </form>
  </div>;
}
