"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { addOwnName, checkOwnName, removeOwnName } from "@/app/actions/names";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { usePolling } from "@/components/app/use-polling";
import { Alert } from "@/components/arc/alert/alert";
import { Badge, type BadgeTone } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { signInPath } from "@/lib/auth/rules.ts";
import type { NameRecord } from "@/lib/domain/say.ts";
import type { NameShown, NamesShown } from "@/lib/domain/shown.ts";
import { OWN_NAME, scriptTag } from "@/lib/snippet.ts";
import styles from "./names.module.css";

const BADGES: Record<NameShown["stage"], { tone: BadgeTone; label: string }> = { waiting: { tone: "neutral", label: "Waiting for a record" }, certificate: { tone: "neutral", label: "Getting a certificate" }, ready: { tone: "success", label: "Ready" }, broken: { tone: "danger", label: "Does not work" }, removed: { tone: "neutral", label: "Removed" } };
/** Nothing is left to wait for. */
const settled = ({ stage, used, warning }: NameShown) => stage === "removed" || (stage === "ready" && used && !warning);
const idOf = (name: string) => `name-${name}`;

function Copied({ label, text }: { label: string; text: string }) {
  return <div><dt>{label}</dt><dd><span>{text}</span><CopyButton iconOnly variant="plain" value={text} label={`Copy the ${label.toLowerCase()}`} /></dd></div>;
}
/** The records of a name, the way the form of a provider asks for them. */
function Records({ records, wrong, at, stage }: Pick<NameShown, "records" | "wrong" | "at" | "stage">) {
  const there = at ? "there" : "where your domain is managed", alias = records[0].type === "CNAME", hints = [alias && (at === "Cloudflare" ? 'Set the proxy status to "DNS only".' : !at && 'At Cloudflare, set the proxy status to "DNS only".'), !wrong && records[0].name !== records[0].whole && `If the form wants the whole name, that is ${records[0].whole}.`].filter(Boolean);
  return <div className={styles.records}>
    <p>{stage === "ready" ? "This record has to stay as it is:" : `${at ? `Your domain is managed at ${at}. ` : ""}${wrong || stage === "broken" ? `This is how the record has to look ${there}:` : `Create this record ${there}${alias ? "" : " as well"}:`}`}</p>
    {records.map((record: NameRecord) => <dl key={record.type} className={styles.record}><div><dt>Type</dt><dd><span>{record.type}</span></dd></div><Copied label="Name" text={record.name} /><Copied label={record.type === "CNAME" ? "Target" : "Value"} text={record.value} /></dl>)}
    {stage !== "ready" && hints.length > 0 && <p className={ui.hint}>{hints.join(" ")}</p>}
  </div>;
}

/** What has to be changed on the site once the name works. */
function NewTag({ siteId, name, used }: { siteId: string; name: string; used: boolean }) {
  return <>
    <p>Put this on your site in place of the line that loads the script now. What you had added to it, such as <span className={ui.code}>data-track</span>, goes along.</p>
    <CodeBlock language="html" filename="In the head of every page" code={scriptTag(`https://${name}`, siteId, ` ${OWN_NAME[0]}="${OWN_NAME[1]}"`)} />
    {!used && <p>Until you do, your old tag goes on counting, and nobody is counted twice by the change. This page says when the first visit has come through {name}.</p>}
    <p className={ui.hint}>If your site has a content security policy, allow <span className={ui.code}>https://{name}</span> in script-src and connect-src. The guides under <Link className={ui.link} href={`/${siteId}/settings?tab=install`}>Tracking</Link> show this address too from now on.</p>
  </>;
}

function OneName({ siteId, shown, editable, onBack }: { siteId: string; shown: NameShown; editable: boolean; /** It was put back on the list, and the button for that is gone. */ onBack: (name: string) => void }) {
  const { name, stage, says, warning, records, wrong, at, used, facts, asleep, stuck } = shown, { busy, error, act } = useAct(), toast = useToast(), badge = stage === "ready" && warning ? { tone: "warning" as const, label: "Needs attention" } : stuck ? { tone: "warning" as const, label: "No certificate yet" } : BADGES[stage];
  return <li className={`${ui.card} ${styles.name}`}>
    <div className={styles.head}>
      <div className={styles.title}><h3 id={idOf(name)} tabIndex={-1}>{name}</h3><Badge tone={badge.tone}>{badge.label}</Badge></div>
      {editable && <div className={ui.itemActions}>
        {stage === "removed" ? <Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => addOwnName(siteId, name), () => onBack(name))}>Put it back</Button> : <>
          <Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => checkOwnName(siteId, name), () => toast(`Looked at ${name} again`))}>Check</Button>
          <ConfirmButton label={`Remove ${name}`} title={`Remove ${name}?`} confirm="Remove" done={`${name} is removed`} action={() => removeOwnName(siteId, name)}
            text={stage === "waiting" ? "We stop looking for it. If you made the record already, delete it as well." : "Put the tag with our address back on your site first. A page that still loads the script from this name counts nothing. Then delete the record of the name."}>Remove</ConfirmButton></>}
      </div>}
    </div>
    <div className={ui.itemText}><p role="status">{says}</p>{facts && <span className={ui.hint}>{facts}</span>}</div>
    {warning && <Alert tone="warning" title="Something is not right">{warning}</Alert>}
    {error && <Alert tone="danger" title={error} />}
    {(stage === "waiting" || stage === "broken") && records.length > 0 && <Records records={records} wrong={wrong} at={at} stage={stage} />}
    {stage === "waiting" && !asleep && <p className={ui.hint}>This page looks again every ten seconds. You can close it as well: we go on looking for a week.</p>}
    {stage === "ready" && !used && !warning && <NewTag siteId={siteId} name={name} used={used} />}
    {stage === "ready" && (used || warning) && <details><summary className={ui.link}>Show its tag and its record</summary><div className={ui.stack}><NewTag siteId={siteId} name={name} used={used} /><Records records={records} wrong={wrong} at={at} stage={stage} /></div></details>}
  </li>;
}

/** Names of the site's own for the script: entered, followed until they work, and taken away. */
export function OwnNames({ siteId, first, hint, proposal, most, editable, ask }: { siteId: string; /** What was true when the page was made. */ first: NamesShown; /** In place of what a name is good for, where the site has little use for one. */ hint?: string; /** The name that most people take. */ proposal: string; /** For one site, or null when nobody counts. */ most: number | null; editable: boolean; /** Whom to ask, for somebody who can only look. */ ask?: ReactNode }) {
  const [latest, setLatest] = useState(first), shown = latest.at > first.at ? latest : first, { names } = shown, open = names.filter(name => name.stage !== "removed");
  const { data, failed, signedOut } = usePolling<NamesShown>(`/api/app/${siteId}/names`, names.every(settled) ? null : 10_000);
  if (data && data.at > latest.at) setLatest(data);
  const [text, setText] = useState(proposal), [more, setMore] = useState(false), [added, setAdded] = useState<string | null>(null), { busy, error, act } = useAct(), full = most !== null && names.length >= most, form = editable && !full && (!open.length || more);
  // Whoever added a name goes on with its record, also with the keyboard.
  useEffect(() => { if (!added) return; const title = document.getElementById(idOf(added)); if (title) { title.focus(); setAdded(null); } }, [added, names]);
  return <Section title="With one DNS record" hint={hint ?? "A name below your own domain leads to FrondSight, and your site loads the script from there. It takes two minutes, nothing has to run, and it works with every site builder: Webflow, Framer, Wix, Squarespace and Shopify too."}>
    {names.length > 0 && <ul className={styles.names}>{names.map(name => <OneName key={name.name} siteId={siteId} shown={name} editable={editable} onBack={setAdded} />)}</ul>}
    {editable && open.length > 0 && !more && !full && <div><Button size="sm" variant="secondary" onClick={() => { setText(""); setMore(true); }}>Add another name</Button></div>}
    {form && <form className={`${ui.card} ${ui.form}`} onSubmit={event => { event.preventDefault(); act(() => addOwnName(siteId, text), ({ name }) => { setMore(false); setText(""); setAdded(name); }); }}>
      <Input label="Name" value={text} onChange={event => setText(event.target.value)} placeholder={proposal || "stats.example.com"} description="Take one that nothing of yours uses yet. It will stand in public lists of certificates." error={error} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus={more} required />
      <div className={ui.row}><Button type="submit" loading={busy}>Add</Button>{more && <Button type="button" variant="ghost" disabled={busy} onClick={() => setMore(false)}>Cancel</Button>}</div>
    </form>}
    {!names.length && !editable && <p className={ui.muted}>There is no such name yet.</p>}
    {ask && <p className={ui.hint}>{ask}</p>}
    {editable && full && <p className={ui.hint}>{most === 3 ? "Three" : most} names are the most for a site. The place of a name that you remove is free a week later.</p>}
    {signedOut ? <Alert tone="info" title="You are signed out"><Link className={ui.link} href={signInPath(`/${siteId}/settings?tab=domain`)}>Sign in again</Link> to see how it goes on.</Alert>
      : failed && <p className={ui.hint} role="status">The server does not answer right now. We go on asking.</p>}
  </Section>;
}
