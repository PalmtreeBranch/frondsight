"use client";
import Link from "next/link";
import { useState } from "react";
import { saveDelivery, sendTest } from "@/app/actions/delivery";
import { useAct } from "@/components/app/act";
import { useService } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Input } from "@/components/arc/input/input";
import { Switch } from "@/components/arc/switch/switch";
import type { Reader } from "@/lib/alerts/notify.ts";
import styles from "./notifications-form.module.css";
import { SaveForm } from "./save-form";

export function DeliveryForm({ siteId, emails, weekly, slack, unreadable, emailReady, people, workspace, silent }: { siteId: string; emails: string[]; weekly: boolean; slack: boolean; /** A webhook was saved with another APP_SECRET. */ unreadable: boolean; emailReady: boolean; /** On a service: who can be chosen, in which workspace, and why nothing goes out as it is saved now. */ people?: Reader[]; workspace?: string; silent?: string }) {
  const { busy, act } = useAct(), { hosted } = useService(), [test, setTest] = useState<{ ok: boolean; text: string }>(), [dirty, setDirty] = useState(false);
  const send = () => dirty ? setTest({ ok: false, text: `Save your changes first. The message goes to ${people ? "whoever is saved" : "the addresses that are saved"}.` }) : act(() => sendTest(siteId), result => setTest({ ok: true, text: `Sent to ${new Intl.ListFormat("en").format(result.sent)}` }), text => setTest({ ok: false, text }));
  return <SaveForm action={form => saveDelivery(siteId, form)} done="Notifications saved" onDirty={next => { setDirty(next); setTest(undefined); }} extra={<Button variant="secondary" loading={busy} onClick={send}>Send the weekly summary now</Button>}>
    {silent && <Alert tone="info" title={silent} />}
    {unreadable && <Alert tone="danger" title="The saved Slack webhook cannot be read any more">{!hosted && "APP_SECRET on the server is not the one it was saved with. "}Paste the webhook again.</Alert>}
    <Input label="Slack webhook" name="slack" type="url" placeholder={slack ? "Saved. Paste a new one to replace it" : "https://hooks.slack.com/services/..."} description="Made in Slack under Incoming Webhooks. It is stored encrypted." autoComplete="off" />
    {slack && <Switch name="slack_remove" label="Remove the saved webhook" />}
    {people ? <fieldset className={styles.readers}><legend>By mail to</legend>
      <div>{people.map(({ id, email, on }) => <Checkbox key={id} name="reader" value={id} label={email} defaultChecked={on} />)}</div>
      <p className={ui.hint}>Only people of your workspace can get them. <Link className={ui.link} href={`/workspace/${workspace}?tab=people`}>Invite somebody</Link></p>
    </fieldset> : <Input label="Email addresses" name="emails" defaultValue={emails.join(", ")} placeholder="you@acme.com, team@acme.com" description={emailReady ? "Separate several with a comma." : "Email needs SMTP_URL and MAIL_FROM on the server first."} />}
    <Switch name="weekly_summary" label="Weekly summary, on Monday morning" defaultChecked={weekly} />
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
  </SaveForm>;
}
