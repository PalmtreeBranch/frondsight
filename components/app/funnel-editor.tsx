"use client";
import { ArrowDown01Icon, ArrowUp01Icon, Delete02Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deleteFunnel, saveFunnel } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import { conditionLabel, type Step } from "@/lib/query/conditions.ts";
import type { Entity, Funnel } from "@/lib/query/funnels.ts";
import { ConditionFields, KnownPages, type Known } from "./condition-fields";
import { ui } from "./ui";

export type FunnelDraft = Pick<Funnel, "name" | "entity" | "ordering" | "window_hours" | "steps">;
const WINDOWS = [[1, "1 hour"], [24, "1 day"], [72, "3 days"], [168, "7 days"], [336, "14 days"], [720, "30 days"], [2160, "90 days"], [8760, "1 year"]] as const;

export function FunnelEditor({ siteId, id, draft, known, noun, nouns }: { siteId: string; id: string | null; draft: FunnelDraft; known: Known; noun: string; nouns: string }) {
  const router = useRouter(), [busy, start] = useTransition(), [error, setError] = useState<string>(), next = useRef(draft.steps.length);
  const [form, setForm] = useState(draft), [steps, setSteps] = useState(() => draft.steps.map((step, key) => ({ key, step })));
  const update = (index: number, step: Step) => setSteps(steps.map((item, i) => (i === index ? { ...item, step } : item)));
  const move = (index: number, by: number) => { const list = [...steps]; const [item] = list.splice(index, 1); list.splice(index + by, 0, item); setSteps(list); };
  const save = () => start(async () => { setError(undefined); const result = await saveFunnel(siteId, id, { ...form, steps: steps.map(item => item.step) }); if (result && !result.ok) setError(result.error); });
  const windows = WINDOWS.some(([hours]) => hours === form.window_hours) ? WINDOWS : [...WINDOWS, [form.window_hours, `${form.window_hours} hours`] as const];
  return <form className={ui.form} onSubmit={event => { event.preventDefault(); save(); }}>
    <KnownPages pages={known.pages} />
    <div className={ui.fields}>
      <div className={ui.wide}><Input label="Name" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Signup to first value" maxLength={80} required /></div>
      <Select label="Count" value={form.entity} onValueChange={entity => setForm({ ...form, entity: entity as Entity })} options={[{ value: "account", label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }, { value: "user", label: "Users" }, { value: "visitor", label: "Website visitors" }, { value: "mixed", label: `Visitors, then ${nouns}` }]} description={form.entity === "mixed" ? `Follows a visitor into the ${noun} they create.` : form.entity === "visitor" ? "Without consent to a lasting id, a visitor is counted per day." : undefined} />
      <Select label="Time to finish" value={String(form.window_hours)} onValueChange={hours => setForm({ ...form, window_hours: Number(hours) })} options={windows.map(([hours, label]) => ({ value: String(hours), label }))} description="Counted from the first step." />
      <Select label="Order" value={form.ordering} onValueChange={ordering => setForm({ ...form, ordering: ordering as "sequential" })} options={[{ value: "sequential", label: "Steps in this order" }, { value: "any", label: "Steps in any order" }]} />
    </div>
    <h2 className={ui.cardTitle}>Steps</h2>
    <ol className={ui.steps}>{steps.map(({ key, step }, index) => <li key={key} className={ui.step}>
      <div className={ui.stepHead}><strong>{index + 1}. {step.label || conditionLabel(step) || "New step"}</strong><div className={ui.row} style={{ gap: 2 }}>
        <Button variant="ghost" size="sm" iconOnly aria-label={`Move step ${index + 1} up`} disabled={!index} onClick={() => move(index, -1)}><Icon icon={ArrowUp01Icon} /></Button>
        <Button variant="ghost" size="sm" iconOnly aria-label={`Move step ${index + 1} down`} disabled={index === steps.length - 1} onClick={() => move(index, 1)}><Icon icon={ArrowDown01Icon} /></Button>
        <Button variant="ghost" size="sm" iconOnly aria-label={`Remove step ${index + 1}`} disabled={steps.length <= 2} onClick={() => setSteps(steps.filter(item => item.key !== key))}><Icon icon={Delete02Icon} /></Button>
      </div></div>
      <ConditionFields label="Happens when" value={step} known={known} onChange={value => update(index, { ...value, label: step.label })} />
      <Input label="Shown as" value={step.label ?? ""} placeholder={conditionLabel(step)} maxLength={60} onChange={event => update(index, { ...step, label: event.target.value })} />
    </li>)}</ol>
    {steps.length < 12 && <div><Button variant="secondary" size="sm" onClick={() => setSteps([...steps, { key: next.current++, step: { event: "" } }])}><Icon icon={PlusSignIcon} />Add a step</Button></div>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.formActions}>
      <div className={ui.row}><Button type="submit" loading={busy}>Save funnel</Button><Button variant="ghost" onClick={() => router.back()}>Cancel</Button></div>
      {id && <HoldToConfirm label="Hold to delete" confirmedLabel="Deleted" tone="danger" onConfirm={() => start(async () => { const result = await deleteFunnel(siteId, id); if (result && !result.ok) setError(result.error); })} />}
    </div>
  </form>;
}
