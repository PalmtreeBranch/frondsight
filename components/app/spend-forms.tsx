"use client";
import { useRef, useState, useTransition } from "react";
import { addSpend, importSpend, previewSpend, removeSpend } from "@/app/actions/growth";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Textarea } from "@/components/arc/textarea/textarea";
import type { Spend } from "@/lib/spend.ts";
import { count, money } from "@/lib/format.ts";
import { useToast } from "./providers";
import { cx, Table, ui } from "./ui";

/** Google Ads saves "CSV" as UTF-16, and older versions of Excel save it in the alphabet of the computer. */
async function readFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer()), read = (encoding: string) => new TextDecoder(encoding).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return read("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return read("utf-16be");
  const text = read("utf-8");
  return text.includes("\ufffd") ? read("windows-1252") : text;
}

type Preview = Extract<Result<{ problems: string[]; count: number; total: number; first: Spend[]; from: string; to: string }>, { ok: true }>;
const MOST = 900_000;

export function SpendImport({ siteId, currency, channels, today }: { siteId: string; currency: string; channels: readonly string[]; today: string }) {
  const [text, setText] = useState(""), [defaults, setDefaults] = useState({ channel: "", from: "", to: "" }), [preview, setPreview] = useState<Preview>(), [error, setError] = useState<string>(), [busy, start] = useTransition(), file = useRef<HTMLInputElement>(null), toast = useToast();
  const given = { channel: defaults.channel || undefined, from: defaults.from || undefined, to: defaults.to || defaults.from || undefined };
  const check = (input = text, options = given) => start(async () => {
    setError(undefined); setPreview(undefined);
    if (input.length > MOST) return setError("This is too much to read in one go. Split the file, or send it to the API.");
    const result = await previewSpend(siteId, input, options);
    if (result.ok) setPreview(result); else setError(result.error);
  });
  const change = (next: Partial<typeof defaults>) => { setDefaults({ ...defaults, ...next }); setPreview(undefined); };
  return <div className={cx(ui.card, ui.form)}>
    <p className={ui.hint}>In Google Ads, Meta or any other ad platform, download a report per day with the campaign and the cost. Then choose the file, or paste the rows from a spreadsheet. Bringing in the same days again replaces them.</p>
    <Textarea label="Rows" rows={6} value={text} onChange={event => { setText(event.target.value); setPreview(undefined); }} placeholder={`date, source, campaign, amount\n2026-12-01, google, spring-launch, 250`} spellCheck={false} style={{ fontFamily: "var(--font-code)" }} />
    <datalist id="spend-channels">{channels.map(name => <option key={name} value={name} />)}</datalist>
    <div className={ui.fields}>
      <Input label="Channel, when it is unclear" list="spend-channels" value={defaults.channel} onChange={event => change({ channel: event.target.value })} placeholder="Paid search" description="Worked out from the source when there is one." />
      <div className={ui.pair} style={{ alignItems: "start" }}><Input label="First day" description="For rows without dates." type="date" max={today} value={defaults.from} onChange={event => change({ from: event.target.value })} /><Input label="Last day" type="date" max={today} min={defaults.from} value={defaults.to} onChange={event => change({ to: event.target.value })} /></div>
    </div>
    {error && <Alert tone="danger" title={error} />}
    {preview && <div className={ui.stack}>
      {preview.count > 0 && <><p>{count(preview.count)} {preview.count === 1 ? "row" : "rows"}, {money(preview.total, currency)} in all, from {preview.from} to {preview.to}.</p>
        <Table label="The first rows" head={[{ label: "Days" }, { label: "Channel" }, { label: "Source" }, { label: "Campaign" }, { label: "Amount", num: true }]}>{preview.first.map((row, i) => <tr key={i}><td className={ui.nowrap}>{row.from === row.to ? row.from : `${row.from} to ${row.to}`}</td><td>{row.channel}</td><td>{row.source}</td><td>{row.campaign}</td><td className={ui.num}>{money(row.amount, currency)}</td></tr>)}</Table></>}
      {preview.problems.length > 0 && <Alert tone={preview.count ? "warning" : "danger"} title={preview.count ? "Some lines were left out" : "Nothing could be read"}><ul style={{ paddingLeft: 18 }}>{preview.problems.slice(0, 6).map(problem => <li key={problem}>{problem}</li>)}</ul></Alert>}
    </div>}
    <div className={ui.row}>
      {preview && preview.count > 0 ? <Button loading={busy} onClick={() => start(async () => { const result = await importSpend(siteId, text, given); if (!result.ok) return setError(result.error); toast(`${count(result.saved)} ${result.saved === 1 ? "row" : "rows"} saved`); setText(""); setPreview(undefined); })}>Save these rows</Button>
        : <Button loading={busy} disabled={!text.trim()} onClick={() => check()}>Check the rows</Button>}
      <Button variant="secondary" disabled={busy} onClick={() => file.current?.click()}>Choose a file</Button>
      <input ref={file} type="file" hidden accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="A file with ad spend" onChange={async event => { const chosen = event.target.files?.[0]; event.target.value = ""; if (!chosen) return; if (chosen.size > MOST * 2) return setError("This file is too large to read here. Split it, or send it to the API."); const read = await readFile(chosen); setText(read); check(read); }} />
    </div>
  </div>;
}

export function SpendForm({ siteId, currency, channels, today }: { siteId: string; currency: string; channels: readonly string[]; today: string }) {
  const [open, setOpen] = useState(false), [busy, start] = useTransition(), [error, setError] = useState<string>(), toast = useToast();
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}><DialogTrigger asChild><Button variant="secondary" size="sm">Add by hand</Button></DialogTrigger><DialogContent title="Add what you spent" description="A cost over several days is spread evenly over them.">
    <form className={ui.form} onSubmit={event => {
      event.preventDefault(); const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? "");
      start(async () => { setError(undefined); const result = await addSpend(siteId, { from: read("from"), to: read("to"), channel: read("channel"), source: read("source"), campaign: read("campaign"), amount: read("amount") }); if (!result.ok) return setError(result.error); toast("Saved"); setOpen(false); });
    }}>
      <datalist id="hand-channels">{channels.map(name => <option key={name} value={name} />)}</datalist>
      <Input label={`Amount in ${currency}`} name="amount" inputMode="decimal" required placeholder="1200" autoComplete="off" />
      <div className={ui.pair}><Input label="First day" type="date" name="from" required max={today} defaultValue={today} /><Input label="Last day" type="date" name="to" max={today} defaultValue={today} /></div>
      <Input label="Channel" name="channel" list="hand-channels" required placeholder="Paid search" />
      <Input label="Source" name="source" placeholder="google" description="The same as utm_source in your links." autoCapitalize="none" autoComplete="off" />
      <Input label="Campaign" name="campaign" placeholder="spring-launch" description="The same as utm_campaign in your links." autoCapitalize="none" autoComplete="off" />
      {error && <Alert tone="danger" title={error} />}
      <div><Button type="submit" loading={busy}>Save</Button></div>
    </form>
  </DialogContent></Dialog>;
}

export function RemoveSpend({ siteId, group }: { siteId: string; group: { channel: string; source: string | null; campaign: string | null } }) {
  const [busy, start] = useTransition(), toast = useToast();
  return <Button variant="ghost" size="sm" disabled={busy} onClick={() => start(async () => { const result = await removeSpend(siteId, group); toast(result.ok ? "Removed" : result.error); })}>Remove</Button>;
}
