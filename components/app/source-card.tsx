"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { deleteSource, syncNow, toggleSource } from "@/app/actions/sources";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { count, several } from "@/lib/format.ts";
import type { Mapping } from "@/lib/sync/mapping.ts";
import type { Doing } from "@/lib/sync/status.ts";
import { listed, listLines, sayOnce } from "@/lib/sync/words.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";
import { Notice } from "./notice";
import { useService, useToast } from "./providers";
import { SourceBuilder, type Setting } from "./source-builder";
import { cx, Table, ui } from "./ui";
import { useRefresh } from "./use-refresh";

export interface SourceRow { id: string; name: string; url_env: string; /** Where one is that was connected by its address, without the password. */ address: string | null; mapping: Mapping; doing: Doing; /** The line below the name. */ state: string; /** Its rows are worth watching right now. */ watch: boolean; error: string | null; warnings: string[]; /** How far each line got. */ rows: Record<string, number> }

/** One connected database: how it is doing, what it reads, and the way to change that. */
export function SourceCard({ siteId, source, locked, plan, ...words }: Setting & { source: SourceRow; /** The workspace is closed for now, so only what stops something can be done. */ locked?: boolean }) {
  const { hosted } = useService(), { busy, act } = useAct(), toast = useToast(), router = useRouter(), [editing, setEditing] = useState<"lines" | "address">(), [leaving, setLeaving] = useState(false), [forget, setForget] = useState(false), [watched] = useState(hosted && source.watch), actions = useRef<HTMLDivElement>(null);
  const { doing } = source, on = doing !== "paused", reading = doing === "waiting" || doing === "reading", why = doing === "stopped" ? source.warnings[0] : undefined, notes = why ? source.warnings.slice(1) : source.warnings;
  // The first read of a large database takes minutes, so the row counts move while it runs. A service gives everybody a turn after the other, and one that failed there heals without anybody pressing anything.
  useRefresh(reading ? (hosted ? 5_000 : 2_000) : hosted && !locked && on && doing !== "read" ? 10_000 : null);
  const lines = listLines(source.mapping, words.nouns), sold = !!source.mapping.subscriptions?.length;
  const said = (found: { events: number; subscriptions: number; leads: number; accounts?: number }) => { const parts = [found.accounts && several(found.accounts, words.noun, words.nouns), found.subscriptions && several(found.subscriptions, "subscription"), found.events && several(found.events, "event"), found.leads && several(found.leads, "lead")].filter(part => !!part); return { text: listed(parts, "and"), one: parts.length === 1 && /^1 /.test(String(parts[0])) }; };
  const run = () => act(() => syncNow(siteId, source.id), result => { const { text, one } = said(result); if (result.later) toast("It is read in a moment"); else toast(result.skipped ? "A sync is already running" : "Up to date", result.skipped ? undefined : text ? `${text} ${one ? "is" : "are"} new or changed.` : "Nothing new since the last read."); }, reason => { toast(hosted ? "It cannot be read right now" : "The sync failed", reason); router.refresh(); });
  const turn = () => act(() => toggleSource(siteId, source.id, !on), () => toast(on ? "Paused" : "Reading again"), toast);
  const disconnect = async () => { const result = await deleteSource(siteId, source.id, forget); if (result.ok) { const { text } = said(result); toast("Database disconnected", text ? `Removed ${text}.` : undefined); } return result; };
  return <div className={ui.stack}><div className={ui.group}>
      <div className={ui.item}><div className={ui.itemText}><strong>{source.name}</strong><span className={ui.hint}>{source.state}</span>{source.address && <span className={ui.hint}><span className={ui.code}>{source.address}</span></span>}</div>
        <div ref={actions} className={ui.itemActions}>{why ? <Badge tone="warning">Waiting</Badge> : source.error ? <Badge tone="danger">Failing</Badge> : on ? <Badge tone="success">On</Badge> : <Badge>Paused</Badge>}
          {hosted && !on ? <Button variant="secondary" size="sm" loading={busy} onClick={turn}>Resume</Button> : !locked && <Button variant="secondary" size="sm" loading={busy} onClick={run}>{hosted ? "Read now" : "Sync now"}</Button>}
          <DropdownMenu label="Manage" name={`Manage ${source.name}`} items={[...(locked ? [] : [{ label: "Change what is read", disabled: !!editing, onSelect: () => setEditing("lines") }]), ...(hosted && !locked ? [{ label: "Change the address", disabled: !!editing, onSelect: () => setEditing("address") }] : []), ...(hosted && !on ? [] : [{ label: on ? "Pause" : "Resume", onSelect: turn }]), { label: "Disconnect", destructive: true, separatorBefore: true, onSelect: () => { setForget(false); setLeaving(true); } }]} /></div></div>
      {!editing && lines.length > 0 && <details className={cx(ui.item, ui.reads)} open={source.watch || watched || undefined}><summary className={ui.link}>What it reads</summary><Table label={`What ${source.name} reads`} head={[{ label: "What" }, { label: "Rows", num: true }]}>{lines.map(line => <tr key={line.name}><td>{line.label}<span className={ui.cellSub}>{line.from}</span></td><td className={ui.num}>{line.name in source.rows ? count(source.rows[line.name]) : "Not yet"}</td></tr>)}</Table></details>}
    </div>
    {why && <Notice tone="warning" title="Nothing is read right now" action={plan && <LinkButton href={plan} variant="secondary">See the plans</LinkButton>}>{why} What is missing stays in your database, and is read as soon as this workspace can take it in.</Notice>}
    {source.error && <Alert tone="danger" title={hosted ? "The last read failed" : "The last sync failed"}>{source.error}</Alert>}
    {notes.length > 0 && <Alert tone="warning" title="Worth a look"><ul className={ui.list}>{sayOnce(notes, source.mapping).map(warning => <li key={warning}>{warning}</li>)}</ul></Alert>}
    {editing && <SourceBuilder {...words} siteId={siteId} source={source} plan={plan} elsewhere={editing === "address"} onDone={() => { setEditing(undefined); actions.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus(); }} />}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={`Disconnect ${source.name}?`} text={`Nothing new is read from it. ${sold ? "Its subscriptions leave the reports, because nobody would say any more when one ends. Everything else that" : "What"} has been read stays${words.keeps ? ". An admin can remove it." : ", unless you remove that too."}`} confirm="Disconnect" action={disconnect}>{!words.keeps && <Checkbox label="Also remove what it brought" description={`Its events${source.mapping.leads?.length ? " and leads" : ""}, and the ${words.nouns} that nothing else has spoken of.`} checked={forget} onCheckedChange={on => setForget(on === true)} />}</ConfirmDialog>
  </div>;
}

/** A second database, such as the one of the billing system, has a variable and choices of its own. */
export function AnotherSource(props: Setting) {
  const [open, setOpen] = useState<boolean>();
  return open ? <SourceBuilder {...props} onDone={saved => setOpen(saved ? undefined : false)} /> : <div className={ui.another}><Button variant="secondary" autoFocus={open === false} onClick={() => setOpen(true)}>Connect another database</Button></div>;
}
