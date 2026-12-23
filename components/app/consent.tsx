"use client";
import { useState } from "react";
import { allowApp } from "@/app/actions/apps";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Select } from "@/components/arc/select/select";
import type { Reach } from "@/lib/auth/oauth.ts";
import { useAct } from "./act";
import { AuthLayout } from "./auth-layout";
import { LinkButton } from "./link-button";
import { ui } from "./ui";

/** Whether an app may read the reports, asked in the name of the address that gets the answer. With `ask` nothing is chosen beforehand. */
export function Consent({ query, app, host, local, back, email, choices, ask }: { query: Record<string, string>; app: string; host: string; local: boolean; back: string; email: string; choices: { reach: Reach; label: string }[]; ask: boolean }) {
  const [chosen, choose] = useState(ask ? "" : "0"), [sent, setSent] = useState(false), { busy, error, act } = useAct(), who = local ? "an app on your computer" : host;
  if (sent) return <AuthLayout><div role="status"><h1>Connected</h1><p className={ui.lead}>{local ? "Go back to the app. You can close this page." : `Taking you back to ${host}.`} To end it, open Settings, Claude in FrondSight.</p></div></AuthLayout>;
  return <AuthLayout>
    <div><h1>Let {who} read your reports?</h1><p className={ui.lead}>{app && <>It calls itself “{app}”. </>}It could read visits, events, funnels, revenue and the ids of your accounts. It could not change anything, and it does not get your password.</p></div>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => allowApp(query, choices[Number(chosen)].reach), ({ address }) => { setSent(true); location.assign(address); }); }}>
      {choices.length > 1 && <Select label="What it may read" placeholder="Choose" value={chosen} onValueChange={choose} options={choices.map(({ label }, index) => ({ value: String(index), label }))} />}
      <Alert tone="info" title="Only if you started this yourself">{local ? "Go on if you just asked a program on this computer, such as Claude Code, to connect." : `Go on if you just pressed Connect on ${host}.`} If somebody sent you this link, press Cancel.</Alert>
      {error && <Alert tone="danger" title={error} />}
      <div className={ui.row}><Button type="submit" loading={busy} disabled={!chosen}>Allow</Button><LinkButton href={back} variant="secondary" size="md" plain>Cancel</LinkButton></div>
    </form>
    <p className={ui.hint}>You are signed in as {email}. You can end the connection at any time under Settings, Claude.</p>
  </AuthLayout>;
}
