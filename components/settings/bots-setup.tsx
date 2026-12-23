"use client";
import { useState } from "react";
import { makeBotKey } from "@/app/actions/bots";
import { useAct } from "@/components/app/act";
import { ui } from "@/components/app/ui";
import { usePolling } from "@/components/app/use-polling";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Select } from "@/components/arc/select/select";
import { StatusDot } from "@/components/arc/status-dot/status-dot";
import { BOT_GUIDES, botPrompt, pieces, PROXY_HELP, testCommand, WHICH } from "@/lib/bots/setup.ts";

interface State { first: string | null; last: string | null; latest: { name: string; proof: string; path: string }[]; proxy: boolean; quiet: string | null; heard?: { visits: number; left: Record<string, number>; hosts: string[] } }
const LANGUAGES = { nginx: "text", caddy: "text", php: "text" } as Record<string, "text">;
const Words = ({ text }: { text: string }) => <>{pieces(text).map(({ as, text }, i) => (as === "code" ? <span key={i} className={ui.code}>{text}</span> : as === "strong" ? <strong key={i}>{text}</strong> : text))}</>;

/** Why something comes and nothing counts, for whoever is watching. */
function trouble({ last, heard }: State): string | undefined {
  if (last || !heard) return undefined;
  if (heard.left.other_host) return `Requests arrive from ${heard.hosts.join(", ") || "another address"}, which is no address of this site. Add it under Settings, Site.`;
  if (heard.left.unreadable) return "These lines do not name the site. Add ?site= and the address of your site to the address that they are sent to.";
  if (heard.left.left_out || heard.left.unproven) return "Visits of bots arrive, but they are left out by the settings below.";
  return heard.left.not_a_bot ? "Requests arrive, but none of them from a bot yet." : undefined;
}

export function BotSetup({ siteId, origin, site, online, connected }: { siteId: string; origin: string; site: string; /** Whether a server on the internet can reach this install. */ online: boolean; connected: boolean }) {
  const [chosen, setChosen] = useState(BOT_GUIDES[0].key), [key, setKey] = useState<string>(), { busy, error, act } = useAct(), { data } = usePolling<State>(`/api/app/${siteId}/bots`, 5_000);
  const guide = BOT_GUIDES.find(item => item.key === chosen)!, address = site || "https://example.com", place = { origin, site: address, key: key ?? "fs_write_..." }, arrived = data ? !!data.last : connected, why = data && trouble(data), last = data?.latest[0];
  return <div className={ui.stack}>
    <StatusDot status={arrived ? "online" : "away"} label={!arrived ? "Waiting for the first visit of a bot" : last ? `Connected. The last visit was ${last.name} on ${last.path || "a page"}${last.proof === "failed" ? ", not confirmed" : ""}` : "Connected"} pulse={!arrived} announce />
    {why && <Alert tone="warning" title={why} />}
    {data?.quiet && <Alert tone="warning" title="No bot has come for more than a day">They came on most days before. Cloudflare switches its job off when nothing could be delivered for a day, so look there first.</Alert>}
    {data?.proxy && <Alert tone="warning" title={PROXY_HELP.text}><ul className={ui.bullets}>{PROXY_HELP.fixes.map(({ label, text }) => <li key={label}><strong>{label}:</strong> <Words text={text} /></li>)}</ul></Alert>}
    <div className={ui.form}>
      <Select label="What answers the requests to your site?" value={chosen} onValueChange={setChosen} options={BOT_GUIDES.map(({ key, label }) => ({ value: key, label }))} description={WHICH} />
      {key ? <Alert tone="success" title="The key is in the steps below">It is not shown again. It can report visits of bots and do nothing else.</Alert>
        : <div className={ui.row}><Button loading={busy} onClick={() => act(() => makeBotKey(siteId), made => setKey(made.key))}>{arrived ? "Make another key" : "Make a key"}</Button><span className={ui.hint}>It is filled into the steps below.</span></div>}
      {error && <Alert tone="danger" title={error} />}
    </div>
    <div className={ui.card}><div className={ui.stack}>
      <p><Words text={guide.where} /></p>
      {guide.online && !online && <Alert tone="info" title={`${guide.label} cannot reach this address`}>FrondSight needs one that is on the internet and starts with https.</Alert>}
      {guide.ways.map(({ title, text, steps }, i) => <div key={title ?? i} className={ui.stack}>{title && <h3>{title}</h3>}{text && <p><Words text={text} /></p>}
        <ol className={ui.numbered}>{steps.map(step => <li key={step.text}><Words text={step.text} />{step.code && <CodeBlock language={LANGUAGES[step.language ?? "text"] ?? (step.language as "bash" | "text" | "ts" | "js") ?? "text"} filename={step.file ?? (step.language === "bash" ? "Terminal" : "Copy this")} code={step.code(place)} />}
          {step.send && <span className={ui.hint}><a className={ui.link} href={`${origin}/send/${step.send}`} target="_blank" rel="noreferrer">Read the file first</a></span>}</li>)}</ol></div>)}
      <ul className={ui.bullets}>{guide.notes.map(note => <li key={note}><Words text={note} /></li>)}{!guide.status && <li>This way does not tell which pages were missing.</li>}</ul>
    </div></div>
    <details><summary className={ui.link}>Try it</summary><p className={ui.hint}>This asks for a file under the name of a bot. It arrives as a visit that is not confirmed, because it comes from your computer.</p><CodeBlock language="bash" filename="Terminal" code={testCommand(address)} /></details>
    <details><summary className={ui.link}>Let a coding agent do it</summary><p className={ui.hint}>The key is not in this text. Your agent tells you where to enter it.</p><CodeBlock language="text" filename="Prompt" code={botPrompt({ origin, site: address })} /></details>
  </div>;
}
