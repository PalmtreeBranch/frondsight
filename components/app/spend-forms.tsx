"use client";
import { useRef, useState } from "react";
import { addSpend, importSpend, previewSpend, removeSpend } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { Textarea } from "@/components/arc/textarea/textarea";
import { AD_PLATFORMS } from "@/lib/ads.ts";
import { count, money } from "@/lib/format.ts";
import type { CostDefaults, CostFile } from "@/lib/ads/files.ts";
import type { Doubled, Slashes, Spend } from "@/lib/spend.ts";
import { useAct } from "./act";
import { ConfirmButton } from "./confirm";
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

interface Preview { problems: string[]; notes: string[]; ask: CostFile["ask"]; doubled: Doubled[]; platform: string | null; assumed: string | null; count: number; total: number; first: Spend[]; from: string; to: string }
const MOST = 900_000, ROWS = "rows", ELSEWHERE = "elsewhere";
const WHERE = [{ value: ROWS, label: "The rows say it" }, ...AD_PLATFORMS.map(({ value, label }) => ({ value, label })), { value: ELSEWHERE, label: "Somewhere else" }];
/** A date needs 154px in a browser. Two of them stand under each other where a phone has no room for both. */
const DAYS = { gridTemplateColumns: "repeat(auto-fit, minmax(156px, 1fr))" };
const daysOf = (row: { from: string; to: string }) => (row.from === row.to ? row.from : `${row.from} to ${row.to}`);
const written = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(day));

/** Costs that are saved for the same days in another way, such as a sum for the whole month. */
function DoubledCosts({ rows, currency }: { rows: Doubled[]; currency: string }) {
  return <Alert tone="warning" title="Some of these days are saved already, in another way"><p>Both would count. If these are the same costs, remove the earlier ones under Saved first.</p>
    <ul style={{ paddingLeft: 18 }}>{rows.map(row => <li key={JSON.stringify(row)}>{[row.channel, row.source, row.campaign].filter(Boolean).join(", ")}: {row.amount !== null && `${money(row.amount, currency)}, `}{daysOf(row)}</li>)}</ul></Alert>;
}

export function SpendImport({ siteId, currency, channels, today }: { siteId: string; currency: string; channels: readonly string[]; today: string }) {
  const [text, setText] = useState(""), [defaults, setDefaults] = useState({ where: ROWS, channel: "", source: "", from: "", to: "" }), [slashes, setSlashes] = useState<Slashes>(), [preview, setPreview] = useState<Preview>();
  const { busy, error, setError, act } = useAct(), file = useRef<HTMLInputElement>(null), toast = useToast(), platform = AD_PLATFORMS.find(item => item.value === defaults.where), elsewhere = defaults.where === ELSEWHERE;
  const said = platform ?? (elsewhere ? defaults : undefined), given: CostDefaults = { source: said?.source || undefined, channel: said?.channel || undefined, from: defaults.from || undefined, to: defaults.to || defaults.from || undefined, slashes };
  const check = (input = text, options = given) => {
    setPreview(undefined);
    if (input.length > MOST) return setError("This is too much to read in one go. Split the file, or send it to the API.");
    act(() => previewSpend(siteId, input, options), setPreview);
  };
  const change = (next: Partial<typeof defaults>) => { setDefaults({ ...defaults, ...next }); setPreview(undefined); };
  const write = (next: string) => { setText(next); setSlashes(undefined); setPreview(undefined); };
  return <div className={cx(ui.card, ui.form)}>
    <div className={ui.fields}>
      <Select label="Where are the costs from?" value={defaults.where} options={WHERE} onValueChange={where => change({ where })} />
      <div className={ui.pair} style={{ ...DAYS, alignItems: "start" }}><Input label="First day" description="For rows without dates." type="date" max={today} value={defaults.from} onChange={event => change({ from: event.target.value })} /><Input label="Last day" type="date" max={today} min={defaults.from} value={defaults.to} onChange={event => change({ to: event.target.value })} /></div>
      {elsewhere && <><Input label="Channel" list="spend-channels" value={defaults.channel} onChange={event => change({ channel: event.target.value })} placeholder="Podcast" /><Input label="Source" value={defaults.source} onChange={event => change({ source: event.target.value })} placeholder="podcast-x" description="The same as utm_source in your links." autoCapitalize="none" autoComplete="off" /></>}
    </div>
    <datalist id="spend-channels">{channels.map(name => <option key={name} value={name} />)}</datalist>
    <p className={ui.hint}>{platform ? `${platform.costs} Then choose the file, or paste its rows. With the campaign ID, ads that say only a number get their name.` : "One row per day with the campaign and the cost is best. Choose a file, or paste the rows from a spreadsheet."} Bringing in the same days again replaces them.</p>
    <Textarea label="Rows" rows={6} value={text} onChange={event => write(event.target.value)} placeholder={platform ? "date, campaign, campaign id, amount\n2026-12-01, Spring launch, 21837465910, 250" : "date, source, campaign, amount\n2026-12-01, google, spring-launch, 250"} spellCheck={false} style={{ fontFamily: "var(--font-code)" }} />
    {error && <Alert tone="danger" title={error} />}
    {preview && <div className={ui.stack}>
      {preview.ask && <Select label={`Which day is ${preview.ask.text}?`} placeholder="Choose" options={[{ value: "dmy", label: written(preview.ask.dmy) }, { value: "mdy", label: written(preview.ask.mdy) }]} onValueChange={next => { setSlashes(next as Slashes); check(text, { ...given, slashes: next as Slashes }); }} />}
      {(preview.platform || preview.assumed) && <p>{preview.platform && `This is an export of ${preview.platform}.`} {preview.assumed && `It names no currency, so the amounts are read as ${preview.assumed}.`}</p>}
      {preview.count > 0 && <><p>{count(preview.count)} {preview.count === 1 ? "row" : "rows"}, {money(preview.total, currency)} in all, from {preview.from} to {preview.to}.</p>
        <Table label="The first rows" head={[{ label: "Days" }, { label: "Channel" }, { label: "Source" }, { label: "Campaign" }, { label: "Amount", num: true }]}>{preview.first.map((row, i) => <tr key={i}><td className={ui.nowrap}>{daysOf(row)}</td><td>{row.channel}</td><td>{row.source}</td><td>{row.campaign ?? row.campaignId}</td><td className={ui.num}>{money(row.amount, currency)}</td></tr>)}</Table></>}
      {preview.notes.map(note => <p key={note} className={ui.hint}>{note}</p>)}
      {preview.doubled.length > 0 && <DoubledCosts rows={preview.doubled} currency={currency} />}
      {preview.problems.length > 0 && <Alert tone={preview.count ? "warning" : "danger"} title={preview.count ? "Some lines were left out" : "Nothing could be read"}><ul style={{ paddingLeft: 18 }}>{preview.problems.slice(0, 6).map(problem => <li key={problem}>{problem}</li>)}</ul></Alert>}
    </div>}
    <div className={ui.row}>
      {preview && preview.count > 0 ? <Button loading={busy} onClick={() => act(() => importSpend(siteId, text, given), ({ saved, notes }) => { toast(`${count(saved)} ${saved === 1 ? "row" : "rows"} saved`, notes[0]); write(""); })}>Save these rows</Button>
        : <Button loading={busy} disabled={!text.trim()} onClick={() => check()}>Check the rows</Button>}
      <Button variant="secondary" disabled={busy} onClick={() => file.current?.click()}>Choose a file</Button>
      <input ref={file} type="file" hidden accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="A file with ad spend" onChange={async event => { const chosen = event.target.files?.[0]; event.target.value = ""; if (!chosen) return; if (chosen.size > MOST * 2) return setError("This file is too large to read here. Split it, or send it to the API."); const read = await readFile(chosen); write(read); check(read, { ...given, slashes: undefined }); }} />
    </div>
  </div>;
}

export function SpendForm({ siteId, currency, channels, today }: { siteId: string; currency: string; channels: readonly string[]; today: string }) {
  const [open, setOpen] = useState(false), [doubled, setDoubled] = useState<Doubled[]>([]), { busy, error, setError, act } = useAct(), toast = useToast();
  return <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); setDoubled([]); }}><DialogTrigger asChild><Button variant="secondary" size="sm">Add by hand</Button></DialogTrigger><DialogContent title="Add what you spent" description="A cost over several days is spread evenly over them.">
    <form className={ui.form} onChange={() => setDoubled([])} onSubmit={event => {
      event.preventDefault(); const data = new FormData(event.currentTarget), read = (name: string) => String(data.get(name) ?? "");
      act(() => addSpend(siteId, { from: read("from"), to: read("to"), channel: read("channel"), source: read("source"), campaign: read("campaign"), amount: read("amount") }, doubled.length > 0), result => { setDoubled(result.doubled); if (!result.doubled.length) { toast("Saved"); setOpen(false); } });
    }}>
      <datalist id="hand-channels">{channels.map(name => <option key={name} value={name} />)}</datalist>
      <Input label={`Amount in ${currency}`} name="amount" inputMode="decimal" required placeholder="1200" autoComplete="off" />
      <div className={ui.pair} style={DAYS}><Input label="First day" type="date" name="from" required max={today} defaultValue={today} /><Input label="Last day" type="date" name="to" max={today} defaultValue={today} /></div>
      <Input label="Channel" name="channel" list="hand-channels" required placeholder="Paid search" />
      <Input label="Source" name="source" placeholder="google" description="The same as utm_source in your links." autoCapitalize="none" autoComplete="off" />
      <Input label="Campaign" name="campaign" placeholder="spring-launch" description="The same as utm_campaign in your links." autoCapitalize="none" autoComplete="off" />
      {error && <Alert tone="danger" title={error} />}
      {doubled.length > 0 && <DoubledCosts rows={doubled} currency={currency} />}
      <div><Button type="submit" loading={busy}>{doubled.length ? "Save it anyway" : "Save"}</Button></div>
    </form>
  </DialogContent></Dialog>;
}

export function RemoveSpend({ siteId, group }: { siteId: string; group: { channel: string; source: string | null; campaign: string | null } }) {
  const name = [group.channel, group.source, group.campaign].filter(Boolean).join(", ");
  return <ConfirmButton label={`Remove the spend on ${name}`} title={`Remove the spend on ${name}?`} text="Every day of it goes, also outside the period you are looking at. The visits and the revenue stay." confirm="Remove spend" done="Removed" action={() => removeSpend(siteId, group)}>Remove</ConfirmButton>;
}
