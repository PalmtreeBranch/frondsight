"use client";
import { useState } from "react";
import { addAddress, newSecretFor, removeAddress, switchAddress, testAddress } from "@/app/actions/hooks";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import type { Kind } from "@/lib/hooks/send.ts";

export interface HookRow { id: string; name: string; kind: Kind; host: string; enabled: boolean; /** It took a test. */ works: boolean; /** Nothing arrives there any more. */ failing: boolean; error: string | null; last: string; /** Who put it there, only said on a service. */ by?: string }
const WHERE: Record<Kind, string> = { slack: "Slack", discord: "Discord", teams: "Microsoft Teams", own: "Your own program" };

/** Chats and programs that get the alerts and summaries of a site. An address is never shown whole again, because whoever knows it can post there. */
export function Hooks({ siteId, hooks }: { siteId: string; hooks: HookRow[] }) {
  const { busy, error, act } = useAct(), [secret, setSecret] = useState<string>(), [test, setTest] = useState<{ ok: boolean; text: string }>(), [doing, setDoing] = useState("");
  const tell = (text: string) => setTest({ ok: false, text }), send = (id: string) => { setDoing(id); setTest(undefined); act(() => testAddress(siteId, id), ({ test }) => setTest(test), tell); };
  return <div className={ui.stack}>
    {hooks.length > 0 && <div className={ui.group}>{hooks.map(({ id, name, kind, host, enabled, works, failing, error, last, by }) => <div key={id} className={ui.item}>
      <div className={ui.itemText}><span className={ui.row}><strong>{name}</strong>{!enabled ? <Badge>Off</Badge> : !works ? <Badge tone="warning">Needs a test</Badge> : failing ? <Badge tone="danger">Nothing arrives</Badge> : null}</span>
        <span className={ui.hint}>{WHERE[kind]}{kind === "own" && host && `, ${host}`}. {error && (failing || !works) ? error : works ? `Last message: ${last}.` : "Nothing goes there until a test has arrived."}{by && ` Added by ${by}.`}</span></div>
      <div className={ui.row}>
        <Button variant="secondary" size="sm" loading={busy && doing === id} onClick={() => send(id)}>Send a test</Button>
        <Button variant="ghost" size="sm" disabled={busy} aria-label={`${enabled ? "Turn off" : "Turn on"} ${name}`} onClick={() => act(() => switchAddress(siteId, id, !enabled))}>{enabled ? "Turn off" : "Turn on"}</Button>
        {kind === "own" && <ConfirmButton label={`New secret for ${name}`} title={`Make a new secret for ${name}?`} text="Your program gets the new one now. Until this time tomorrow every message is signed with both, so you can change it over without a gap." confirm="Make a new secret" action={async () => { const made = await newSecretFor(siteId, id); if (made.ok) setSecret(made.secret); return made; }}>New secret</ConfirmButton>}
        <ConfirmButton label={`Remove ${name}`} title={`Remove ${name}?`} text="No more messages go there. To add it again you need the address." confirm="Remove" done="Address removed" action={() => removeAddress(siteId, id)}>Remove</ConfirmButton>
      </div></div>)}</div>}
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
    {secret && <div className={ui.stack}><Alert tone="success" title="Copy the secret now">Every message is signed with it, so your program can tell that it comes from here. It is not shown again.</Alert><CodeBlock language="bash" filename=".env" code={`FRONDSIGHT_WEBHOOK_SECRET=${secret}`} /></div>}
    <form className={ui.form} onSubmit={event => {
      event.preventDefault(); const form = event.currentTarget, given = new FormData(form); setSecret(undefined); setTest(undefined);
      act(() => addAddress(siteId, given), made => { form.reset(); setSecret(made.secret); send(made.id); });
    }}>
      <Input label="Address" name="address" type="url" placeholder="https://discord.com/api/webhooks/..." description="The webhook of a channel in Slack, Discord or Teams, or an address of your own that takes JSON." autoComplete="off" required />
      <Input label="Name" name="name" placeholder="Team channel" maxLength={60} />
      {error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" variant="secondary" loading={busy && !doing}>Add and send a test</Button></div>
    </form>
  </div>;
}
