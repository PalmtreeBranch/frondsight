"use client";
import { useState } from "react";
import { testPath } from "@/app/actions/names";
import { useAct } from "@/components/app/act";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { ago } from "@/lib/format.ts";
import { PATH_ADVICE, PATH_CHOICES, PATH_GUIDES, pathTag, type PathGuide } from "@/lib/through/guides.ts";
import type { Tried } from "@/lib/through/try.ts";

interface Way { siteId: string; /** Our address with the key of the site. Only those who may see it get here. */ target: string; /** Where the site itself answers. */ address: string; /** Where somebody says that a text does not work. */ report: string }

/** Asks the site itself, and says what came of it. */
function Test({ siteId, address, guide }: Pick<Way, "siteId" | "address"> & { guide: PathGuide }) {
  const [text, setText] = useState(address), [tried, setTried] = useState<Tried>(), { busy, error, act } = useAct();
  return <form className={ui.stack} onSubmit={event => { event.preventDefault(); setTried(undefined); act(() => testPath(siteId, guide.key, text), result => setTried(result.tried)); }}>
    <Input label="Address of your site" value={text} onChange={event => setText(event.target.value)} description="FrondSight loads the script from there, and sends a visit that is not counted." error={error} inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
    <div><Button type="submit" variant="secondary" loading={busy}>Test</Button></div>
    <div role="status" className={ui.stack}>{tried && <>
      <Alert tone={tried.tone} title={tried.title}>{tried.text}</Alert>
      <ul className={cx(ui.plainList, ui.hint)}>{tried.steps.map(step => <li key={step.asked}><span className={ui.code}>{step.asked}</span><span style={{ flex: "none" }}>{step.said}</span></li>)}</ul></>}</div>
  </form>;
}

function Guide({ guide, siteId, target, address, report }: Way & { guide: PathGuide }) {
  return <ol className={cx(ui.card, ui.trail)}>
    <li><strong>Put this on your server</strong><p className={ui.hint}>{guide.where}</p><div className={ui.stack}>
      <CodeBlock language={guide.language} filename={guide.file} code={guide.code(target)} />
      {guide.also && <><p>{guide.also.where}</p><CodeBlock language={guide.also.language} filename={guide.also.file} code={guide.also.code} /></>}
      {(guide.blind || guide.refused || guide.note) && <p className={ui.hint}>{[guide.blind, guide.refused, guide.note].filter(Boolean).join(" ")}</p>}
      {guide.key === "other" && <p className={ui.hint}>The <a className={ui.link} href="/docs/own-domain#any-other-server">documentation</a> has the same in a table, and says what a wrong answer means.</p>}
      {guide.metered && <p className={ui.hint}>Each visit is also a request at your host, which can cost something there. A name with a DNS record costs nothing.</p>}
      <p className={ui.hint}>{guide.tried && <>{guide.tried} If it does not work for you, <a className={ui.link} href={report}>tell us</a>. </>}The address in it holds a key for this site. Whoever has the key can make up visits here and can read nothing, so keep it on your server.</p></div></li>
    <li><strong>Put this on your pages, in place of the old tag</strong><p className={ui.hint}>What you had added to the old one, such as <span className={ui.code}>data-track</span>, goes along.</p>
      <CodeBlock language="html" filename="In the head of every page" code={pathTag(guide, siteId)} /></li>
    <li><strong>Test it</strong><Test siteId={siteId} address={address} guide={guide} /></li>
  </ol>;
}

/** How a site passes the script and the visits on by itself, and whether they arrive that way. */
export function ThroughSite({ last, now, ...way }: Way & { /** When a visit last came like this, and whether anybody said whose it was. */ last: { at: number; hidden: boolean } | null; now: number }) {
  const [key, setKey] = useState(""), guide = PATH_GUIDES.find(item => item.key === key), advice = PATH_ADVICE.find(item => item.key === key);
  return <>
    {last?.hidden ? <Alert tone="warning" title="Visits arrive through your site, but not whose they are">Your server does not send the address of the visitor, so there is no region, and people with the same browser count as one. Copy the text for your server again.</Alert>
      : last && <Alert tone="success" title="Visits arrive through your site">{`The last one came ${ago(new Date(last.at), now).toLowerCase()}.`}</Alert>}
    <details><summary className={ui.link}>Show how</summary><div className={ui.stack}>
      <div className={ui.fields}><Select label="What answers at your domain?" placeholder="Choose one" value={key} onValueChange={setKey} options={PATH_CHOICES} /></div>
      {advice && <p>{advice.says}</p>}
      {guide && <Guide key={guide.key} guide={guide} {...way} />}
    </div></details>
  </>;
}
