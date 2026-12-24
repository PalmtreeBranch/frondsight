"use client";
import { useState } from "react";
import { allowApp } from "@/app/actions/apps";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Select } from "@/components/arc/select/select";
import type { Right } from "@/lib/auth/roles.ts";
import { Choice, RightTicks, type SiteChoice } from "../settings/ticks";
import { useAct } from "./act";
import { AuthLayout } from "./auth-layout";
import { AppSites } from "./connected-apps";
import { LinkButton } from "./link-button";
import { ui } from "./ui";

/** A workspace that somebody can let an app in to: what they may do there, and the sites that they see. */
export interface Place { id: string; name: string; /** Whether they are in for every site. */ all: boolean; rights: Right[]; sites: SiteChoice[] }

/** Whether an app may come in, asked in the name of the address that gets the answer. Beyond the least nothing is ticked beforehand. */
export function Consent({ query, app, host, local, back, email, places }: { query: Record<string, string>; app: string; host: string; local: boolean; back: string; email: string; places: Place[] }) {
  const [chosen, choose] = useState(places.length > 1 ? "" : places[0].id), [rights, setRights] = useState<Right[]>(["read"]), [sent, setSent] = useState(false), { busy, error, setError, act } = useAct();
  const place = places.find(({ id }) => id === chosen), only = (at?: Place) => (at?.sites.length === 1 ? [at.sites[0].id] : []), [sites, setSites] = useState<string[] | null>(only(place)), who = local ? "A program on this computer" : host;
  if (sent) return <AuthLayout><div role="status"><h1>Connected</h1><p className={ui.lead}>{local ? "Go back to the app. You can close this page." : `Taking you back to ${host}.`} You can change or end this under Settings, API and assistants.</p></div></AuthLayout>;
  return <AuthLayout>
    <div><h1>{who} wants to connect</h1><p className={ui.lead}>{app && <>It calls itself “{app}”. </>}Tick what it may do in your name. It does not get your password.</p></div>
    <form className={ui.form} onSubmit={event => { event.preventDefault(); if (place) act(() => allowApp(query, { workspace: place.id, sites, rights: rights.filter(right => place.rights.includes(right)) }), ({ address }) => { setSent(true); location.assign(address); }); }}>
      {places.length > 1 && <Select label="Workspace" placeholder="Choose" value={chosen} onValueChange={id => { choose(id); setSites(only(places.find(one => one.id === id))); setError(undefined); }} options={places.map(({ id, name }) => ({ value: id, label: name }))} />}
      {place && <>
        <Choice title="What it may do"><div className={ui.group}><RightTicks rights={place.rights} ticked={rights} onChange={setRights} fixed="read" /></div></Choice>
        <AppSites key={place.id} sites={place.sites} all={place.all} value={sites} onChange={next => { setSites(next); setError(undefined); }} />
      </>}
      <Alert tone="info" title="Go on only if you have just started this yourself">If somebody sent you this link, press Cancel.</Alert>
      {error && <Alert tone="danger" title={error} />}
      <div className={ui.row}><Button type="submit" loading={busy} disabled={!place}>Allow</Button><LinkButton href={back} variant="secondary" size="md" plain>Cancel</LinkButton></div>
    </form>
    <p className={ui.hint}>You are signed in as {email}. You can change or end this under Settings, API and assistants.</p>
  </AuthLayout>;
}
