"use client";
import Link from "next/link";
import { useState } from "react";
import { saveDelivery, sendTest } from "@/app/actions/delivery";
import { useAct } from "@/components/app/act";
import { TestResult } from "@/components/app/test-result";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Input } from "@/components/arc/input/input";
import { Switch } from "@/components/arc/switch/switch";
import type { Tried } from "@/lib/alerts/due.ts";
import type { Reader } from "@/lib/alerts/notify.ts";
import styles from "./notifications-form.module.css";
import { SaveForm } from "./save-form";

interface Props {
  siteId: string; emails: string[]; weekly: boolean; monthly: boolean; emailReady: boolean;
  /** Since when no summary goes out, because nothing came in. */ ended: string | null;
  /** Who stopped which mails on their own. Nobody can undo that for them. */ stopped: { address: string; text: string }[];
  /** Why nothing goes out as it is saved now. */ silent?: string;
  /** On a service: who can be chosen, and in which workspace. */ people?: Reader[]; workspace?: string;
}
export function DeliveryForm({ siteId, emails, weekly, monthly, emailReady, ended, stopped, silent, people, workspace }: Props) {
  const { busy, act } = useAct(), [sent, setSent] = useState<Tried[]>(), [problem, setProblem] = useState<string>(), [dirty, setDirty] = useState(false);
  const clear = () => { setSent(undefined); setProblem(undefined); }, send = () => { clear(); if (dirty) setProblem("Save your changes first. The summary goes to whoever is saved."); else act(() => sendTest(siteId), result => setSent(result.sent), setProblem); };
  return <SaveForm action={form => saveDelivery(siteId, form)} done="Notifications saved" onDirty={next => { setDirty(next); clear(); }} extra={<Button variant="secondary" loading={busy} onClick={send}>Send last week&apos;s summary now</Button>}>
    {silent && <Alert tone="info" title={silent} />}
    {people ? <fieldset className={styles.part}><legend>By mail to</legend>
      <div className={styles.readers}>{people.map(({ id, email, on }) => <Checkbox key={id} name="reader" value={id} label={email} description={stopped.find(one => one.address === email)?.text} defaultChecked={on} />)}</div>
      <p className={ui.hint}>Only people who may see this site can get them. <Link className={ui.link} href={`/workspace/${workspace}?tab=people`}>Invite somebody as a viewer</Link></p>
    </fieldset> : <div className={styles.part}><Input label="Email addresses" name="emails" defaultValue={emails.join(", ")} placeholder="you@acme.com, team@acme.com" description={emailReady ? "Separate several with a comma." : "Email needs SMTP_URL and MAIL_FROM on the server first."} />
      {stopped.map(({ address, text }) => <p key={address} className={ui.hint}>{address}: {text}</p>)}</div>}
    <fieldset className={styles.part}><legend>Summaries</legend>
      <p className={ui.hint}>How many came, signed up and paid, against the time before, and what brought them. They arrive at 8:00 in the morning, in the time zone of the site.</p>
      <div className={styles.switches}><Switch name="weekly_summary" label="Every Monday" defaultChecked={weekly} /><Switch name="monthly_summary" label="On the first of a month" defaultChecked={monthly} /></div>
      {ended && (weekly || monthly) && <Alert tone="info" title={`No summaries since ${ended}`}>Nothing had come in for four weeks. They start again by themselves with the next visit or event.</Alert>}
    </fieldset>
    {sent && <TestResult sent={sent} none="The summary did not arrive" />}{problem && <Alert tone="danger" title={problem} />}
  </SaveForm>;
}
