"use client";
import { Delete02Icon, DragDropVerticalIcon, PencilEdit02Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { saveFunnel } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import { count, duration, percent } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { isWritten, stepLabel, type Step } from "@/lib/query/conditions.ts";
import type { Followed } from "@/lib/query/funnel-insights.ts";
import type { Entity, FunnelDraft, FunnelResult } from "@/lib/query/funnels.ts";
import type { Known } from "@/lib/query/known.ts";
import { WINDOWS } from "@/lib/query/windows.ts";
import { useAct } from "./act";
import { ConditionFields } from "./condition-fields";
import { useTitles } from "./event-titles";
import { LinkButton } from "./link-button";
import { Notice } from "./notice";
import { cx, ui } from "./ui";
import styles from "./funnels.module.css";

interface Item { key: number; step: Step }
type Preview = Pick<FunnelResult, "steps" | "entered" | "completed" | "small" | "truncated"> & { next: Followed[]; /** Steps that no visitor can reach, and why. */ beyond: { step: number; text: string }[] };
const filled = ({ step }: Item) => !!(step.page || step.event), LIST = new Intl.ListFormat("en-GB");

/** The numbers of the funnel as it stands, asked for again a moment after the last change. Steps that cannot be counted have none, and not those of the steps before. */
export function usePreview(siteId: string, body: string | null) {
  const [state, setState] = useState<{ of?: string; result?: Preview; error?: string }>({}), search = useSearchParams(), period = ["range", "from", "to"].map(key => search.get(key) ?? "").join(" "), of = `${period} ${body}`;
  useEffect(() => {
    if (!body) return;
    const [range, from, to] = period.split(" "), stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/app/${siteId}/funnel`, { method: "POST", signal: stop.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ ...JSON.parse(body), range: { range, from, to } }) }), answer = await response.json();
        setState(response.ok ? { of, result: answer } : { of, error: answer.error });
      } catch { if (!stop.signal.aborted) setState({ of, error: "The numbers could not be read. They come back with your next change." }); }
    }, 350);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [siteId, body, period, of]);
  return { ...state, fresh: state.of === of };
}

function StepCard({ item, index, total, first, live, siteId, known, ordered, onChange, onRemove, onMove, focus }: { item: Item; index: number; total: number; first?: FunnelResult["steps"][number]; live?: FunnelResult["steps"][number]; siteId: string; known: Known; /** The steps follow each other, so something can be asked not to happen in between. */ ordered: boolean; onChange: (step: Step) => void; onRemove: () => void; onMove: (by: number) => void; focus: boolean }) {
  const { step } = item, titles = useTitles(), drag = useDragControls(), still = useReducedMotion(), [naming, setNaming] = useState(!!step.label), [asked, setAsked] = useState(!!step.absent), box = useRef<HTMLDivElement>(null), n = index + 1;
  useEffect(() => { if (focus) box.current?.querySelector("input")?.focus(); }, [focus]);
  const keys = (event: KeyboardEvent) => { const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0; if (by && index + by >= 0 && index + by < total) { event.preventDefault(); onMove(by); } };
  return <Reorder.Item as="li" value={item} tabIndex={undefined} dragListener={false} dragControls={drag} transition={still ? { duration: 0 } : undefined} className={ui.builderStep}>
    {index > 0 && live && <p className={ui.goOn}>{live.count ? <>{percent(live.fromPrevious)} {live.absent ? "did not do this" : "went on"}{live.medianSeconds !== null && <span className={ui.muted}>, usually after {duration(live.medianSeconds)}</span>}</> : live.absent ? "Nobody yet of whom that is certain" : "Nobody went on"}</p>}
    <div className={ui.builderCard}>
      <Button variant="ghost" size="sm" iconOnly className={ui.handle} aria-label={`Move step ${n}. Drag it, or press the arrow keys`} onPointerDown={event => drag.start(event)} onKeyDown={keys}><Icon icon={DragDropVerticalIcon} /><span>{n}</span></Button>
      <div ref={box} className={ui.builderFields}>
        {(() => { const fields = <ConditionFields siteId={siteId} label={`Step ${n}`} hideLabel value={step} known={known} onChange={next => onChange({ ...next, label: step.label, absent: step.absent })} />; return (index > 0 && ordered) || step.absent || asked ? <div className={styles.did}>
          <Select label={`Whether step ${n} should happen`} value={step.absent ? "not" : "did"} onValueChange={next => { setAsked(true); onChange({ ...step, absent: next === "not" ? true : undefined }); }} options={[{ value: "did", label: "Did" }, { value: "not", label: "Did not" }]} />{fields}</div> : fields; })()}
        {step.absent && <p className={ui.hint}>{index === 0 ? "A funnel begins with something that happened. Choose Did, or move this step down." : index === total - 1 ? "Reached by whoever has not done it when the time to finish is over." : "Whoever does it before the next step is out."}</p>}
        {naming && <Input label="Shown as" value={step.label ?? ""} placeholder={stepLabel({ ...step, label: undefined }, titles)} maxLength={60} onChange={event => onChange({ ...step, label: event.target.value })} />}
      </div>
      <div className={ui.builderCount} aria-hidden={!live}>{live && <><b>{count(live.count)}</b><span className={ui.track}><i style={{ width: `${first?.count ? (live.count / first.count) * 100 : 0}%` }} /></span></>}</div>
      <div className={ui.row} style={{ gap: 0, flexWrap: "nowrap" }}>
        <Button variant="ghost" size="sm" iconOnly aria-label={naming ? `Use the usual name for step ${n}` : `Rename step ${n}`} aria-pressed={naming} onClick={() => { if (naming) onChange({ ...step, label: undefined }); setNaming(!naming); }}><Icon icon={PencilEdit02Icon} /></Button>
        <Button variant="ghost" size="sm" iconOnly aria-label={`Remove step ${n}`} disabled={total <= 2} onClick={onRemove}><Icon icon={Delete02Icon} /></Button>
      </div>
    </div>
  </Reorder.Item>;
}

export function FunnelEditor({ siteId, id, draft, known, noun, nouns, period }: { siteId: string; id: string | null; draft: FunnelDraft; known: Known; noun: string; nouns: string; period: string }) {
  const search = useSearchParams(), next = useRef(draft.steps.length), { busy, error, act } = useAct(), [form, setForm] = useState(draft), [items, setItems] = useState<Item[]>(() => draft.steps.map((step, key) => ({ key, step }))), [added, setAdded] = useState(-1), [moved, setMoved] = useState("");
  const ready = items.filter(filled), body = useMemo(() => { const steps = items.filter(filled).map(({ step }) => ({ ...step, filters: step.filters?.filter(isWritten) })); return steps.length ? JSON.stringify({ entity: form.entity, ordering: form.ordering, window_hours: form.window_hours, steps }) : null; }, [form.entity, form.ordering, form.window_hours, items]);
  const { result, error: unread, fresh } = usePreview(siteId, body), live = (item: Item) => { const at = ready.indexOf(item); return at >= 0 && result?.steps.length === ready.length ? result.steps[at] : undefined; };
  const people = form.entity === "account" ? nouns : form.entity === "user" ? "users" : "visitors", who = (n: number) => (n > 1 ? people : form.entity === "account" ? noun : form.entity);
  const add = (step: Step = { event: "" }) => {
    const empty = items.findIndex(item => !filled(item));
    if (step.event === "" || empty < 0) { const key = next.current++; setItems([...items, { key, step }]); if (step.event === "") setAdded(key); }
    else setItems(items.map((item, i) => (i === empty ? { ...item, step } : item)));
  };
  const move = (index: number, by: number) => { const list = [...items], [item] = list.splice(index, 1); list.splice(index + by, 0, item); setItems(list); setMoved(`Step ${index + 1} is now step ${index + by + 1} of ${items.length}.`); };
  const windows = WINDOWS.some(([hours]) => hours === form.window_hours) ? WINDOWS : [...WINDOWS, [form.window_hours, `${form.window_hours} hours`] as const];
  return <form className={ui.form} style={{ gap: 24 }} onSubmit={event => { event.preventDefault(); act(() => saveFunnel(siteId, id, { ...form, steps: items.map(item => item.step) }, search.toString())); }}>
    <div className={ui.thirds}>
      <div className={ui.wide}><Input label="Name" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Signup to first value" maxLength={80} required /></div>
      <Select label="Count" value={form.entity} onValueChange={entity => setForm({ ...form, entity: entity as Entity })} options={[{ value: "account", label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }, { value: "user", label: "Users" }, { value: "visitor", label: "Website visitors" }, { value: "mixed", label: `Visitors who become ${nouns}` }]} description={form.entity === "mixed" ? `Follows a visitor into the ${noun} they create.` : form.entity === "visitor" ? "Without consent to a lasting id, a visitor is counted per day." : undefined} />
      <Select label="Time to finish" value={String(form.window_hours)} onValueChange={hours => setForm({ ...form, window_hours: Number(hours) })} options={windows.map(([hours, label]) => ({ value: String(hours), label }))} description="Counted from the first step." />
      <Select label="Order" value={form.ordering} onValueChange={ordering => setForm({ ...form, ordering: ordering as "sequential" })} options={[{ value: "sequential", label: "Steps in this order" }, { value: "any", label: "Steps in any order" }]} />
    </div>
    <section className={ui.stack} aria-label="Steps">
      <div><h2 className={ui.cardTitle}>Steps</h2>
        <p className={cx(ui.hint, body !== null && !fresh && ui.pending)} role="status">{!body ? "Choose what people do first. The numbers appear as you go." : unread && fresh ? unread : !result ? "Counting…" : !result.entered ? `No ${people} took the first step. ${period}.` : ready.length < 2 ? `${count(result.entered)} ${who(result.entered)} took the first step. ${period}.` : `${count(result.completed)} of ${count(result.entered)} ${who(result.entered)} finished${result.small ? "" : `, ${percent(result.completed / result.entered)}`}. ${period}.`}{result?.truncated && " Only the first million events were read."}</p></div>
      <Reorder.Group as="ol" axis="y" values={items} onReorder={setItems} className={cx(ui.builder, !fresh && ui.pending)}>
        {items.map((item, index) => <StepCard key={item.key} item={item} index={index} total={items.length} ordered={form.ordering === "sequential"} first={result?.steps[0]} live={live(item)} siteId={siteId} known={known} focus={item.key === added} onMove={by => move(index, by)} onRemove={() => setItems(items.filter(other => other.key !== item.key))}
          onChange={step => setItems(items.map(other => (other.key === item.key ? { ...other, step } : other)))} />)}
      </Reorder.Group>
      <span className={ui.unseen} role="status">{moved}</span>
      {fresh && form.entity === "visitor" && !!result?.beyond.length && <Notice tone="warning" title={result.beyond[0].text} action={<Button variant="secondary" size="sm" onClick={() => setForm({ ...form, entity: "mixed" })}>Follow visitors into the {noun} they create</Button>}>
        {result.beyond.length > 1 ? `This is so for the steps ${LIST.format(result.beyond.map(({ step }) => String(items.indexOf(ready[step]) + 1)))}.` : `This is step ${items.indexOf(ready[result.beyond[0].step]) + 1}.`} Follow visitors into the {noun} they create, and it can be counted.</Notice>}
      {items.length < 12 && <div className={ui.stack} style={{ gap: 10 }}>
        <div><Button variant="secondary" size="sm" onClick={() => add()}><Icon icon={PlusSignIcon} />Add a step</Button></div>
        {!!result?.next.length && ready.length === result.steps.length && <div className={ui.row} role="group" aria-label="What usually comes next"><span className={ui.hint}>Usually next:</span>{result.next.map(item => <button key={item.label} type="button" className={ui.chip} style={{ paddingRight: 12 }} onClick={() => add(item.step)}><span>{item.label}</span><i>{percent(item.share)}</i></button>)}</div>}
      </div>}
    </section>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>Save funnel</Button><LinkButton variant="secondary" size="md" href={carry(`/${siteId}/funnels${id ? `/${id}` : ""}`, search)}>Cancel</LinkButton></div>
  </form>;
}
