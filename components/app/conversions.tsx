"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { keepClicks, makeConversions } from "@/app/actions/ads";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import type { ConversionFile, ConversionPlatform } from "@/lib/ads/conversions.ts";
import { CONVERSION_STEPS } from "@/lib/ads/steps.ts";
import { several } from "@/lib/format.ts";
import { useAct } from "./act";
import { ConfirmButton } from "./confirm";
import { saveFile } from "./download";
import { useToast } from "./providers";
import { cx, Section, ui } from "./ui";

const PLATFORMS = [{ value: "google", label: "Google Ads" }, { value: "microsoft", label: "Microsoft Advertising" }];
/** For the page about privacy of whoever switches this on. */
const PRIVACY = "If you came from an ad and agreed, we keep the id of that click for 90 days, to tell Google or Microsoft that the ad led to a signup or a purchase.";
const ids = (n: number) => several(n, "click id");

/** The ids that ad platforms put on a click, and the file that is made of them. `ask` says who may switch it on, for somebody who may not. */
export function Conversions({ siteId, on, kept, days, line, ask }: { siteId: string; on: boolean; /** How many ids there are. */ kept: number; days: { from: string; to: string }; /** The tag, as it has to be. */ line: string; ask?: ReactNode }) {
  const { busy, error, act } = useAct(), [open, setOpen] = useState(false), toast = useToast(), needs = on && !ask && (open || !kept);
  return <Section title="Tell your ad account who became a customer" hint="A file for Google Ads or Microsoft Advertising with the clicks on ads that led to a signup or a first payment. You upload it there yourself. We send nothing.">
    <div className={ui.group}><div>
      <div className={ui.item}>
        <div className={ui.itemText}><strong>Keep the click ids of ads for visitors who agreed</strong><span className={ui.hint}>{!on ? "The file needs them. Your banner has to ask for ads as well, not only for statistics." : ask ? "Switched on." : kept ? `${ids(kept)} ${kept === 1 ? "is" : "are"} kept, each for 90 days.` : "Switched on. None has arrived so far."}</span></div>
        {ask ?? (on ? <div className={ui.row}>
          {kept > 0 && <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide what it needs" : "What it needs"}</Button>}
          <ConfirmButton title="Stop keeping click ids?" text={kept ? `${ids(kept)} ${kept === 1 ? "is" : "are"} deleted now and cannot come back. The visits stay.` : "New ones are no longer kept."} confirm="Switch off" done={kept ? `${ids(kept)} deleted` : "Switched off"} action={() => keepClicks(siteId, false)}>Switch off</ConfirmButton>
          {kept > 0 && <TakeFile siteId={siteId} days={days} />}
        </div> : <Button variant="secondary" size="sm" loading={busy} onClick={() => act(() => keepClicks(siteId, true), () => toast("Click ids are kept from now on"))}>Switch on</Button>)}
      </div>
      {error && <div className={ui.panel}><Alert tone="danger" title={error} /></div>}
      {needs && <div className={cx(ui.panel, ui.stack)}>
        <ol className={ui.numbered}>
          <li>Add <span className={ui.code}>data-click-ids=&quot;true&quot;</span> to the tag on your site, and leave the rest of it as it is. Then it looks like the one below.</li>
          <li>Let your banner ask for ads as well, and <Link className={ui.link} href="/docs/tracking#returning-visitors">tell FrondSight when somebody agrees</Link>. Without a yes, no id is sent.</li>
          <li>Say it on your page about privacy, for example like this: <q>{PRIVACY}</q></li>
        </ol>
        <CodeBlock language="html" filename="The tag" code={line} />
        <div><CopyButton value={PRIVACY} label="Copy the sentence" /></div>
      </div>}
    </div></div>
  </Section>;
}

function TakeFile({ siteId, days }: { siteId: string; days: { from: string; to: string } }) {
  const [open, setOpen] = useState(false), [platform, setPlatform] = useState<ConversionPlatform>("google"), [consent, setConsent] = useState(false), [made, setMade] = useState<{ file: ConversionFile; platform: ConversionPlatform }>(), { busy, error, setError, act } = useAct();
  const save = (file: ConversionFile) => saveFile(file.name, new Blob([file.text], { type: file.type })), rows = made ? made.file.signups + made.file.purchases : 0;
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); setMade(undefined); }}><DialogTrigger asChild><Button variant="secondary" size="sm">Make the file</Button></DialogTrigger>
    <DialogContent title="Clicks that became customers" description="One row for each new account and each first payment, with the last click on an ad in the 90 days before it.">
      <form className={ui.form} onChange={() => setMade(undefined)} onSubmit={event => {
        event.preventDefault(); const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? "");
        act(() => makeConversions(siteId, { platform, from: read("from"), to: read("to"), signup: read("signup"), purchase: read("purchase"), consent }), ({ file }) => { setMade({ file, platform }); if (file.signups + file.purchases) save(file); });
      }}>
        <Select label="For" value={platform} onValueChange={value => { setPlatform(value as ConversionPlatform); setMade(undefined); }} options={PLATFORMS} />
        <div className={ui.pair}><Input label="First day" type="date" name="from" required max={days.to} defaultValue={days.from} /><Input label="Last day" type="date" name="to" required max={days.to} defaultValue={days.to} /></div>
        <div className={ui.pair}><Input label="Name for a signup" name="signup" defaultValue="Signup" autoComplete="off" /><Input label="Name for a purchase" name="purchase" defaultValue="Purchase" autoComplete="off" /></div>
        <p className={ui.hint}>The two names have to be those of the conversions in your ad account. Leave one empty to leave it out.</p>
        {platform === "google" && <Checkbox label="Everybody in this file agreed to ads made for them" description="Your banner asked whether Google may get data about them for ads, and use it for ads made for them. The file then says so to Google." checked={consent} onCheckedChange={next => { setConsent(next === true); setMade(undefined); }} />}
        {error && <Alert tone="danger" title={error} />}
        {made && (rows ? <Alert tone="success" title={`The file is saved, with ${[made.file.signups && several(made.file.signups, "signup"), made.file.purchases && several(made.file.purchases, "purchase")].filter(Boolean).join(" and ")}.`}>{made.file.notes.join(" ")}</Alert> : <Alert tone="info" title={made.file.notes[0]}>{made.file.notes.slice(1).join(" ")}</Alert>)}
        {made && rows > 0 ? <><ol className={ui.numbered}>{CONVERSION_STEPS[made.platform].map(step => <li key={step}>{step}</li>)}</ol><p className={ui.hint}>We have not tried it with a real account yet. Look at the preview there before you apply it.</p><div><Button type="button" variant="secondary" onClick={() => save(made.file)}>Save it again</Button></div></>
          : <div><Button type="submit" loading={busy}>Make the file</Button></div>}
      </form>
    </DialogContent></Dialog>;
}
