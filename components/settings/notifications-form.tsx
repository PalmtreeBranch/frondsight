"use client";
import { useState } from "react";
import { saveDelivery, sendTest } from "@/app/actions/delivery";
import { useAct } from "@/components/app/act";
import { useService } from "@/components/app/providers";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Switch } from "@/components/arc/switch/switch";
import { SaveForm } from "./save-form";

export function DeliveryForm({ siteId, emails, weekly, slack, unreadable, emailReady }: { siteId: string; emails: string[]; weekly: boolean; slack: boolean; /** A webhook was saved with another APP_SECRET. */ unreadable: boolean; emailReady: boolean }) {
  const { busy, act } = useAct(), { hosted, support } = useService(), [test, setTest] = useState<{ ok: boolean; text: string }>(), [dirty, setDirty] = useState(false);
  const send = () => dirty ? setTest({ ok: false, text: "Save your changes first. The message goes to the addresses that are saved." }) : act(() => sendTest(siteId), result => setTest({ ok: true, text: `Sent to ${result.sent.join(" and ")}` }), text => setTest({ ok: false, text }));
  return <SaveForm action={form => saveDelivery(siteId, form)} done="Notifications saved" onDirty={next => { setDirty(next); setTest(undefined); }} extra={<Button variant="secondary" loading={busy} onClick={send}>Send the weekly summary now</Button>}>
    {unreadable && <Alert tone="danger" title="The saved Slack webhook cannot be read any more">{!hosted && "APP_SECRET on the server is not the one it was saved with. "}Paste the webhook again.</Alert>}
    <Input label="Slack webhook" name="slack" type="url" placeholder={slack ? "Saved. Paste a new one to replace it" : "https://hooks.slack.com/services/..."} description="Made in Slack under Incoming Webhooks. It is stored encrypted." autoComplete="off" />
    {slack && <Switch name="slack_remove" label="Remove the saved webhook" />}
    <Input label="Email addresses" name="emails" defaultValue={emails.join(", ")} placeholder="you@acme.com, team@acme.com" description={emailReady ? "Separate several with a comma." : hosted ? `Email does not work here right now.${support ? ` Write to ${support}.` : ""}` : "Email needs SMTP_URL and MAIL_FROM on the server first."} />
    <Switch name="weekly_summary" label="Weekly summary, on Monday morning" defaultChecked={weekly} />
    {test && <Alert tone={test.ok ? "success" : "danger"} title={test.text} />}
  </SaveForm>;
}
