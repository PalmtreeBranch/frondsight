"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { deleteRule, previewRule, saveRule, toggleRule } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { NumberField } from "@/components/arc/number-field/number-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import type { QuietConfig, StuckConfig } from "@/lib/alerts/rules.ts";
import type { Condition } from "@/lib/query/conditions.ts";
import type { Known } from "@/lib/query/known.ts";
import { useAct } from "./act";
import { ConditionFields } from "./condition-fields";
import { ConfirmDialog } from "./confirm";
import { useToast } from "./providers";
import { ui } from "./ui";

export interface RuleDraft { name: string; kind: "stuck" | "quiet"; config: StuckConfig | QuietConfig }
interface Naming { siteId: string; known: Known; noun: string; nouns: string }

function RuleForm({ siteId, id, draft, known, noun, nouns, close }: Naming & { id?: string; draft?: RuleDraft; close: () => void }) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), [preview, setPreview] = useState<number>();
  const stuck = draft?.kind === "stuck" ? draft.config as StuckConfig : undefined, quiet = draft?.kind === "quiet" ? draft.config as QuietConfig : undefined, hours = stuck?.hours ?? 48;
  const [kind, setKind] = useState(draft?.kind ?? "stuck"), [name, setName] = useState(draft?.name ?? "");
  const [from, setFrom] = useState<"created" | "condition">(stuck && stuck.after !== "created" ? "condition" : "created"), [any, setAny] = useState<"any" | "condition">(quiet && quiet.event !== "any" ? "condition" : "any");
  const [after, setAfter] = useState<Condition>(stuck && stuck.after !== "created" ? stuck.after : { event: "" }), [until, setUntil] = useState<Condition>(stuck?.until ?? { event: "" }), [event, setEvent] = useState<Condition>(quiet && quiet.event !== "any" ? quiet.event : { event: "" });
  const [amount, setAmount] = useState(hours % 24 ? hours : hours / 24), [unit, setUnit] = useState(hours % 24 ? "1" : "24"), [days, setDays] = useState(quiet?.days ?? 7);
  const rule = () => ({ name, kind, config: kind === "stuck" ? { after: from === "created" ? "created" : after, until, hours: amount * Number(unit) } : { event: any === "any" ? "any" : event, days } });
  // Anything that changes who matches makes the last count wrong.
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPreview(undefined); setError(undefined); };
  return <form className={ui.form} onSubmit={e => { e.preventDefault(); act(() => saveRule(siteId, rule(), id), () => { toast(id ? "Alert changed" : "Alert saved"); close(); }); }}>
    <SegmentedControl label="Kind" options={[{ value: "stuck", label: "Stuck on a step" }, { value: "quiet", label: "Gone quiet" }]} value={kind} onValueChange={change(value => setKind(value as "stuck"))} />
    <Input label="Name" value={name} onChange={e => setName(e.target.value)} placeholder={kind === "stuck" ? "Stuck in onboarding" : "Stopped using it"} maxLength={80} required />
    {kind === "stuck" ? <>
      <Select label="Starting when" value={from} onValueChange={change(value => setFrom(value as "created"))} options={[{ value: "created", label: `The ${noun} is created` }, { value: "condition", label: "Something happens" }]} />
      {from === "condition" && <ConditionFields siteId={siteId} label="This happens" value={after} known={known} onChange={change(setAfter)} />}
      <ConditionFields siteId={siteId} label="But this does not follow" value={until} known={known} onChange={change(setUntil)} />
      <div className={ui.pair}><NumberField label="Within" value={amount} onValueChange={change(value => setAmount(value ?? 1))} min={1} max={unit === "1" ? 2160 : 90} /><Select label="Unit" value={unit} onValueChange={change(setUnit)} options={[{ value: "1", label: "Hours" }, { value: "24", label: "Days" }]} /></div>
    </> : <>
      <Select label="Without" value={any} onValueChange={change(value => setAny(value as "any"))} options={[{ value: "any", label: "Any activity" }, { value: "condition", label: "One event" }]} />
      {any === "condition" && <ConditionFields siteId={siteId} label="This event" value={event} known={known} onChange={change(setEvent)} />}
      <NumberField label="For this many days" value={days} onValueChange={change(value => setDays(value ?? 1))} min={1} max={90} />
    </>}
    {preview !== undefined && <Alert tone="info" title={preview === 1 ? `1 ${noun} matches now` : `${preview} ${nouns} match now`}>You find them in the list. Messages are only sent about the ones that come after.</Alert>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>Save alert</Button><Button variant="secondary" disabled={busy} onClick={() => { setPreview(undefined); act(() => previewRule(siteId, { ...rule(), name: name || "Alert" }), result => setPreview(result.count)); }}>See how many match</Button></div>
  </form>;
}

/** Makes a new alert, or changes one. A draft fills it in beforehand. */
export function RuleDialog({ children, open: given, onOpenChange, ...form }: Naming & { id?: string; draft?: RuleDraft; children?: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [own, setOwn] = useState(false), open = given ?? own, setOpen = onOpenChange ?? setOwn;
  return <Dialog open={open} onOpenChange={setOpen}>{children && <DialogTrigger asChild>{children}</DialogTrigger>}
    <DialogContent title={form.id ? "Edit alert" : "New alert"} description={form.id ? "Messages start afresh from now. The history is kept." : `One message per ${form.noun}, the first time it matches from now on.`}><RuleForm {...form} close={() => setOpen(false)} /></DialogContent>
  </Dialog>;
}

export function RuleRow({ id, draft, text, enabled, matching, waits, editable, ...naming }: Naming & { id: string; draft: RuleDraft; text: string; enabled: boolean; /** How many match now. */ matching: ReactNode; /** Why the number can be too high, and that no message goes out until when. */ waits?: string; editable: boolean }) {
  const { busy, act } = useAct(), toast = useToast(), [open, setOpen] = useState<"edit" | "delete">(), { siteId } = naming;
  return <div className={ui.item}><div className={ui.itemText}><Link className={ui.rowLink} href={`/${siteId}/alerts/${id}`}>{draft.name}</Link><span className={ui.hint}>{text}. <Link className={ui.link} href={`/${siteId}/alerts/${id}`}>{matching}</Link></span>{waits && <span className={ui.hint}>{waits}</span>}</div>
    {waits && enabled && <Badge tone="warning">Waiting</Badge>}
    {editable && <div className={ui.itemActions}>
      <Switch label="On" aria-label={`${draft.name} is on`} checked={enabled} disabled={busy} onCheckedChange={on => act(() => toggleRule(siteId, id, on), undefined, toast)} />
      <DropdownMenu label="Manage" name={`Manage ${draft.name}`} items={[{ label: "Edit", onSelect: () => setOpen("edit") }, { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setOpen("delete") }]} />
      <RuleDialog {...naming} id={id} draft={draft} open={open === "edit"} onOpenChange={next => setOpen(next ? "edit" : undefined)} />
      <ConfirmDialog title={`Delete "${draft.name}"?`} text="It stops, and its history goes with it." confirm="Delete alert" done="Alert deleted" action={() => deleteRule(siteId, id)} open={open === "delete"} onOpenChange={next => setOpen(next ? "delete" : undefined)} />
    </div>}
  </div>;
}
