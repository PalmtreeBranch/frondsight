"use client";
import { Delete02Icon } from "@hugeicons/core-free-icons";
import { useState, useTransition } from "react";
import { deleteRule, previewRule, saveRule, toggleRule } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { NumberField } from "@/components/arc/number-field/number-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import type { Condition } from "@/lib/query/conditions.ts";
import { ConditionFields, KnownPages, type Known } from "./condition-fields";
import { useToast } from "./providers";
import { ui } from "./ui";

export function RuleRow({ siteId, id, name, text, enabled, waiting, editable }: { siteId: string; id: string; name: string; text: string; enabled: boolean; waiting: string; editable: boolean }) {
  const [busy, start] = useTransition(), toast = useToast();
  return <div className={ui.item}><div className={ui.itemText}><strong>{name}</strong><span className={ui.hint}>{text}. {waiting}</span></div>
    {editable && <div className={ui.itemActions}><Switch label="On" aria-label={`${name} is on`} checked={enabled} disabled={busy} onCheckedChange={on => start(async () => { const result = await toggleRule(siteId, id, on); if (!result.ok) toast(result.error); })} />
      <Button variant="ghost" size="sm" iconOnly aria-label={`Delete ${name}`} disabled={busy} onClick={() => start(async () => { const result = await deleteRule(siteId, id); toast(result.ok ? "Alert deleted" : result.error); })}><Icon icon={Delete02Icon} /></Button></div>}
  </div>;
}

export function NewRule({ siteId, known, noun, signupEvent }: { siteId: string; known: Known; noun: string; signupEvent: string }) {
  const [open, setOpen] = useState(false), [busy, start] = useTransition(), [error, setError] = useState<string>(), [preview, setPreview] = useState<number>(), toast = useToast();
  const [kind, setKind] = useState<"stuck" | "quiet">("stuck"), [name, setName] = useState(""), [from, setFrom] = useState<"created" | "condition">("created"), [any, setAny] = useState<"any" | "condition">("any");
  const [after, setAfter] = useState<Condition>({ event: known.events.includes(signupEvent) ? signupEvent : known.events[0] ?? "" }), [until, setUntil] = useState<Condition>({ event: "" }), [event, setEvent] = useState<Condition>({ event: known.events[0] ?? "" });
  const [amount, setAmount] = useState(2), [unit, setUnit] = useState("24"), [days, setDays] = useState(7);
  const rule = () => ({ name: name || "Alert", kind, config: kind === "stuck" ? { after: from === "created" ? "created" : after, until, hours: amount * Number(unit) } : { event: any === "any" ? "any" : event, days } });
  const check = () => start(async () => { setError(undefined); const result = await previewRule(siteId, rule()); if (result.ok) setPreview(result.count); else { setPreview(undefined); setError(result.error); } });
  const save = () => start(async () => { setError(undefined); const result = await saveRule(siteId, { ...rule(), name }); if (result.ok) { setOpen(false); setName(""); setPreview(undefined); toast("Alert saved"); } else setError(result.error); });
  return <Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button size="sm">New alert</Button></DialogTrigger>
    <DialogContent title="New alert" description={`You get one message per ${noun}, the first time it matches after today.`}>
      <form className={ui.form} onSubmit={e => { e.preventDefault(); save(); }}>
        <KnownPages pages={known.pages} />
        <SegmentedControl label="Kind" options={[{ value: "stuck", label: "Stuck on a step" }, { value: "quiet", label: "Gone quiet" }]} value={kind} onValueChange={next => { setKind(next as "stuck"); setPreview(undefined); }} />
        <Input label="Name" value={name} onChange={e => setName(e.target.value)} placeholder={kind === "stuck" ? "Stuck in onboarding" : "Stopped using it"} maxLength={80} required />
        {kind === "stuck" ? <>
          <Select label="Starting when" value={from} onValueChange={next => setFrom(next as "created")} options={[{ value: "created", label: `The ${noun} is created` }, { value: "condition", label: "Something happens" }]} />
          {from === "condition" && <ConditionFields label="This happens" value={after} known={known} onChange={setAfter} filters={false} />}
          <ConditionFields label="But this does not follow" value={until} known={known} onChange={setUntil} filters={false} />
          <div className={ui.pair}><NumberField label="Within" value={amount} onValueChange={next => setAmount(next ?? 1)} min={1} max={90} /><Select label="Unit" value={unit} onValueChange={setUnit} options={[{ value: "1", label: "Hours" }, { value: "24", label: "Days" }]} /></div>
        </> : <>
          <Select label="Without" value={any} onValueChange={next => setAny(next as "any")} options={[{ value: "any", label: "Any activity" }, { value: "condition", label: "One event" }]} />
          {any === "condition" && <ConditionFields label="This event" value={event} known={known} onChange={setEvent} filters={false} />}
          <NumberField label="For this many days" value={days} onValueChange={next => setDays(next ?? 1)} min={1} max={90} />
        </>}
        {preview !== undefined && <Alert tone="info" title={preview === 1 ? `1 ${noun} matches today` : `${preview} match today`}>Those are not sent. Only new ones are.</Alert>}
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" loading={busy}>Save alert</Button><Button variant="secondary" disabled={busy} onClick={check}>See who matches</Button></div>
      </form>
    </DialogContent></Dialog>;
}
