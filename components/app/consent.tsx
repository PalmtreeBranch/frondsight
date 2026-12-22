"use client";
import { useState } from "react";
import { allowApp } from "@/app/actions/apps";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Select } from "@/components/arc/select/select";
import { useAct } from "./act";
import { AuthLayout } from "./auth-layout";
import { LinkButton } from "./link-button";
import { ui } from "./ui";

const EVERY = "*";
/** Whether an app may read the reports, asked in the name of the address that gets the answer. */
export function Consent({ query, app, host, local, back, email, sites }: { query: Record<string, string>; app: string; host: string; local: boolean; back: string; email: string; sites: { id: string; name: string }[] }) {
  const [site, setSite] = useState(sites.length === 1 ? sites[0].id : EVERY), [sent, setSent] = useState(false), { busy, error, act } = useAct(), who = local ? "an app on your computer" : host;
  if (sent) return <AuthLayout><div role="status"><h1>Connected</h1><p className={ui.lead}>{local ? "Go back to the app. You can close this page." : `Taking you back to ${host}.`} To end it, open Settings, Claude in FrondSight.</p></div></AuthLayout>;
  return <AuthLayout>
    <div><h1>Let {who} read your reports?</h1><p className={ui.lead}>{app && <>It calls itself “{app}”. </>}It could read visits, events, funnels, revenue and the ids of your accounts. It could not change anything, and it does not get your password.</p></div>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); act(() => allowApp(query, site === EVERY ? null : site), ({ address }) => { setSent(true); location.assign(address); }); }}>
      {sites.length > 1 && <Select label="What it may read" value={site} onValueChange={setSite} options={[{ value: EVERY, label: "Every site, also new ones" }, ...sites.map(item => ({ value: item.id, label: item.name }))]} />}
      <Alert tone="info" title="Only if you started this yourself">{local ? "Go on if you just asked a program on this computer, such as Claude Code, to connect." : `Go on if you just pressed Connect on ${host}.`} If somebody sent you this link, press Cancel.</Alert>
      {error && <Alert tone="danger" title={error} />}
      <div className={ui.row}><Button type="submit" loading={busy}>Allow</Button><LinkButton href={back} variant="secondary" size="md" plain>Cancel</LinkButton></div>
    </form>
    <p className={ui.hint}>You are signed in as {email}. You can end the connection at any time under Settings, Claude.</p>
  </AuthLayout>;
}
