"use client";
import { useState } from "react";
import { checkSearchNow, chooseSearch, connectSearchWithKey, endSearchConsole, searchChoices } from "@/app/actions/search";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { LinkButton } from "@/components/app/link-button";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Select } from "@/components/arc/select/select";
import { Textarea } from "@/components/arc/textarea/textarea";

/** The two ways to connect Search Console: signing in at Google, when this install can offer it, and the key of a service account. */
export function ConnectSearch({ siteId, signIn, back, hosted }: { siteId: string; signIn: boolean; back: string | null; hosted: boolean }) {
  const [key, setKey] = useState(""), { busy, error, act } = useAct();
  return <div className={`${ui.card} ${ui.stack}`}>
    <div className={ui.row}><Badge tone="info" size="sm">Beta</Badge><span className={ui.hint}>Search Console sync is in beta. Compare totals with Google Search Console after connecting.</span></div>
    <p>Everybody in this workspace will see these search terms. FrondSight may only read, changes nothing at Google, and keeps a copy for a day at most.</p>
    {signIn ? <div><LinkButton href={`/api/app/${siteId}/search/connect`} plain>Connect Search Console</LinkButton></div>
      : !hosted && <p className={ui.hint}>To sign in with Google here, make a client in Google Cloud once. The guide says how. {back ? <>It needs this address: <span className={ui.address}><span>{back}</span><CopyButton iconOnly variant="plain" value={back} label="Copy the address" /></span></> : "For that, this install has to be open to the internet over https."} A key works without it.</p>}
    <details open={!signIn}><summary className={ui.link}>Use the key of a service account</summary>
      <form className={ui.form} style={{ marginTop: 12 }} onSubmit={event => { event.preventDefault(); act(() => connectSearchWithKey(siteId, key), () => setKey("")); }}>
        <ol className={ui.numbered}><li>In Google Cloud, open a project, and switch on the Google Search Console API under APIs and services.</li><li>Under IAM and admin, Service accounts, make an account. It needs no role.</li><li>Open it, then Keys, Add key, Create new key, JSON. Paste the whole file here.</li></ol>
        <Textarea label="Key" value={key} onChange={event => setKey(event.target.value)} rows={5} spellCheck={false} autoComplete="off" placeholder={'{ "type": "service_account", … }'} description="It is stored encrypted, and not shown again." required />
        {error && <Alert tone="danger" title={error} />}
        <div><Button type="submit" loading={busy}>Connect with the key</Button></div>
      </form></details>
  </div>;
}

export interface Connected { property: string | null; siteUrl: string | null; key: string | null; text: string; problem: { text: string; link: string | null; choose: boolean; again: boolean } | null; signIn: boolean }
/** What is connected, with what is wrong about it, for an admin. */
export function SearchConnection({ siteId, now }: { siteId: string; now: Connected }) {
  const [choices, setChoices] = useState<{ value: string; label: string }[]>(), { busy, error, act } = useAct(), toast = useToast(), look = () => act(() => searchChoices(siteId), result => setChoices(result.choices.map(choice => ({ value: choice.siteUrl, label: choice.fits ? choice.name : `${choice.name} (another site)` }))));
  return <div className={ui.group}>
    <div className={ui.item}><div className={ui.itemText}><strong>{now.property ?? "No property chosen"}</strong><span className={ui.hint}>{now.text}</span></div>
      <div className={ui.itemActions}><Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => checkSearchNow(siteId))}>Check</Button><Button size="sm" variant="secondary" disabled={busy} onClick={look}>{now.property ? "Change" : "Choose"}</Button>
        <ConfirmButton title="Disconnect Search Console?" text="The search terms go from here at once. Nothing changes at Google." confirm="Disconnect" done="Disconnected" action={async () => { const result = await endSearchConsole(siteId); if (result.ok) toast("Disconnected", result.told); return result; }}>Disconnect</ConfirmButton></div></div>
    {(now.problem || now.key || choices || error) && <div className={ui.panel}><div className={ui.stack}>
      {now.problem && <Alert tone="warning" title={now.problem.text}>{(now.problem.link || (now.problem.again && now.signIn)) && <span className={ui.row}>{now.problem.link && <LinkButton href={now.problem.link} external variant="secondary">Open it at Google</LinkButton>}{now.problem.again && now.signIn && <LinkButton href={`/api/app/${siteId}/search/connect`} plain variant="secondary">Connect once more</LinkButton>}</span>}</Alert>}
      {now.key && <p className={ui.hint}>In Search Console, open your property, then Settings, Users and permissions, Add user. Paste this address and choose Restricted: <span className={ui.address}><span>{now.key}</span><CopyButton iconOnly variant="plain" value={now.key} label="Copy the address" /></span> When Google does not find it yet, wait a few hours.</p>}
      {choices && (choices.length ? <Select label="Property of this site" options={choices} value={now.siteUrl ?? undefined} placeholder="Choose one" onValueChange={value => act(() => chooseSearch(siteId, value), () => setChoices(undefined))} /> : <Alert tone="info" title="There is no property yet">Add your site in Search Console first, or give this account access to it.</Alert>)}
      {error && <Alert tone="danger" title={error} />}
    </div></div>}
  </div>;
}
