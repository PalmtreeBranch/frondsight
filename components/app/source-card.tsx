"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { deleteSource, syncNow, toggleSource } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { count } from "@/lib/format.ts";
import type { Mapping } from "@/lib/sync/mapping.ts";
import { describeAccount, describeEvent, eventLabel, plainTable, sayOnce } from "@/lib/sync/words.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { useToast } from "./providers";
import { SourceBuilder } from "./source-builder";
import { cx, Table, ui } from "./ui";

export interface SourceRow { id: string; name: string; url_env: string; mapping: Mapping; enabled: boolean; state: string; reading: boolean; error: string | null; warnings: string[]; /** How far each line got. */ rows: Record<string, number> }

/** One connected database: how it is doing, what it reads, and the way to change that. */
export function SourceCard({ siteId, source, variables, ...words }: { siteId: string; source: SourceRow; variables: string[]; noun: string; nouns: string; timezone: string }) {
  const { busy, act } = useAct(), toast = useToast(), router = useRouter(), [editing, setEditing] = useState(false), [leaving, setLeaving] = useState(false), [forget, setForget] = useState(false);
  // The first read of a large database takes minutes, so the row counts move while it runs.
  useEffect(() => { if (!source.reading) return; const timer = setInterval(() => router.refresh(), 2000); return () => clearInterval(timer); }, [source.reading, router]);
  const lines = [...(source.mapping.accounts ?? []).map((stream, i) => ({ name: stream.name, label: i ? describeAccount(stream) : words.nouns.charAt(0).toUpperCase() + words.nouns.slice(1), from: `From ${plainTable(stream.table)}` })), ...(source.mapping.events ?? []).map(stream => ({ name: stream.name, label: eventLabel(stream), from: describeEvent(stream) }))];
  const run = () => act(() => syncNow(siteId, source.id), result => toast(result.skipped ? "A sync is already running" : "Up to date", result.skipped ? undefined : result.events ? `${count(result.events)} new ${result.events === 1 ? "event" : "events"}.` : "No new events since the last read."), reason => { toast("The sync failed", reason); router.refresh(); });
  const disconnect = async () => { const result = await deleteSource(siteId, source.id, forget); if (result.ok) toast("Database disconnected", result.events || result.accounts ? `Removed ${count(result.events)} ${result.events === 1 ? "event" : "events"} and ${count(result.accounts)} ${result.accounts === 1 ? words.noun : words.nouns}.` : undefined); return result; };
  return <div className={ui.stack}><div className={ui.group}>
      <div className={ui.item}><div className={ui.itemText}><strong>{source.name}</strong><span className={ui.hint}>{source.state}</span></div>
        <div className={ui.itemActions}>{source.error ? <Badge tone="danger">Failing</Badge> : source.enabled ? <Badge tone="success">On</Badge> : <Badge>Paused</Badge>}
          <Button variant="secondary" size="sm" loading={busy} onClick={run}>Sync now</Button>
          <DropdownMenu label="Manage" name={`Manage ${source.name}`} items={[{ label: "Change what is read", disabled: editing, onSelect: () => setEditing(true) }, { label: source.enabled ? "Pause" : "Resume", onSelect: () => act(() => toggleSource(siteId, source.id, !source.enabled), () => toast(source.enabled ? "Paused" : "Reading again"), toast) }, { label: "Disconnect", destructive: true, separatorBefore: true, onSelect: () => { setForget(false); setLeaving(true); } }]} /></div></div>
      {!editing && lines.length > 0 && <details className={cx(ui.item, ui.reads)} open={source.reading || undefined}><summary className={ui.link}>What it reads</summary><Table label={`What ${source.name} reads`} head={[{ label: "What" }, { label: "Rows", num: true }]}>{lines.map(line => <tr key={line.name}><td>{line.label}<span className={ui.cellSub}>{line.from}</span></td><td className={ui.num}>{line.name in source.rows ? count(source.rows[line.name]) : "Not yet"}</td></tr>)}</Table></details>}
    </div>
    {source.error && <Alert tone="danger" title="The last sync failed">{source.error}</Alert>}
    {source.warnings.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{sayOnce(source.warnings, source.mapping).map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
    {editing && <SourceBuilder {...words} siteId={siteId} source={source} variables={variables} onDone={() => setEditing(false)} />}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={`Disconnect ${source.name}?`} text="Nothing new is read from it. What has been read stays in your reports, unless you remove that too." confirm="Disconnect" action={disconnect}><Checkbox label="Also remove what it brought" description={`Its events, and the ${words.nouns} that nothing else has spoken of.`} checked={forget} onCheckedChange={on => setForget(on === true)} /></ConfirmDialog>
  </div>;
}

/** A second database, such as the one of the billing system, has a variable and choices of its own. */
export function AnotherSource(props: Omit<React.ComponentProps<typeof SourceBuilder>, "source" | "onDone">) {
  const [open, setOpen] = useState(false);
  return open ? <SourceBuilder {...props} onDone={() => setOpen(false)} /> : <div className={ui.another}><Button variant="secondary" onClick={() => setOpen(true)}>Connect another database</Button></div>;
}
