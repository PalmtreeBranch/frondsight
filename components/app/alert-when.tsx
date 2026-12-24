"use client";
import { Cancel01Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Combobox, type ComboboxOption } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { NumberField } from "@/components/arc/number-field/number-field";
import { Select } from "@/components/arc/select/select";
import type { Choices } from "@/lib/alerts/choices.ts";
import type { FormProps } from "@/lib/alerts/form.ts";
import { DEVICES, FIELDS_FOR, KINDS, MOST, ONLY, OPS, opsFor, PAYMENTS, propertyOf, TRIALS, wrongNumber, type EventConfig, type Kind, type Only, type OnlyField, type OnlyOp, type PaymentConfig, type TrafficConfig, type TrialConfig } from "@/lib/alerts/kinds.ts";
import type { QuietConfig, StuckConfig } from "@/lib/alerts/rules.ts";
import { count, country } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { isWritten, type Condition } from "@/lib/query/conditions.ts";
import { COUNTRIES } from "@/lib/search/countries.ts";
import styles from "./alert-form.module.css";
import { ConditionFields, useProps } from "./condition-fields";
import { cx, ui } from "./ui";
import { useQuery } from "./use-query.ts";

export type Config = Record<string, unknown>;
type Fields = Pick<FormProps, "siteId" | "known" | "noun" | "currency" | "paid" | "plans"> & { config: Config; onChange: (config: Config) => void };
const NOTHING: Condition = { event: "" }, chosen = (condition: Condition | undefined) => !!(condition?.event || condition?.page);
const optionsOf = <T extends string>(list: Record<T, string>) => (Object.entries(list) as [T, string][]).map(([value, label]) => ({ value, label }));

/** Whether it says enough to be looked at. */
export function isReady(kind: Kind, config: Config): boolean {
  if (kind === "event") return chosen((config as unknown as EventConfig).event);
  if (kind === "stuck") { const { after, until } = config as unknown as StuckConfig; return chosen(until) && (after === "created" || chosen(after)); }
  if (kind === "quiet") { const { event } = config as unknown as QuietConfig; return event === "any" || chosen(event); }
  return kind !== "traffic" || !!(config.jump || config.stop);
}
/** What is wrong with a number, once somebody has written enough of it. */
const slip = (text: unknown, amount: boolean) => (typeof text === "string" && !/(?:^|[-.,'’])$/.test(text.trim()) ? wrongNumber(text, amount) : undefined);
const comparesNumbers = ({ field, op }: Pick<Only, "field" | "op">) => field === "amount" || op === "at_least";
/** Without what is still being written, so that the preview does not have to wait for it. */
export function finished(config: Config): Config {
  const trim = (value: unknown) => (value && typeof value === "object" && "filters" in value ? { ...value, filters: (value as Condition).filters?.filter(isWritten) } : value), only = config.only as Only[] | undefined;
  return { ...config, ...Object.fromEntries(["after", "until", "event"].filter(name => name in config).map(name => [name, trim(config[name])])), ...(only ? { only: only.filter(one => one.value.trim() && !(comparesNumbers(one) && wrongNumber(one.value, one.field === "amount"))) } : {}), ...(typeof config.from === "string" && wrongNumber(config.from, true) ? { from: null } : {}) };
}

let asked: { site: string; answer: Promise<Choices> } | undefined;
/** Countries, sources and plans of the last thirty days, read once and only when somebody adds a condition. */
function useChoices(siteId: string, wanted: boolean): Choices | undefined {
  const [found, setFound] = useState<Choices>();
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    if (asked?.site !== siteId) { const answer = fetch(`/api/app/${siteId}/alert`).then(response => { if (!response.ok) throw new Error(); return response.json() as Promise<Choices>; }); answer.catch(() => { asked = undefined; }); asked = { site: siteId, answer }; }
    asked.answer.then(choices => { if (current) setFound(choices); }, () => {});
    return () => { current = false; };
  }, [siteId, wanted]);
  return found;
}

const own = (text: string): ComboboxOption => ({ value: text, label: `Use "${text}"` });
const withOwn = (list: ComboboxOption[], value: string, label = value) => (value && !list.some(option => option.value === value) ? [{ value, label }, ...list] : list);
const typing = { autoCapitalize: "none", autoComplete: "off", spellCheck: false } as const;

function OnlyValue({ one, known, currency, choices, values, onChange }: { one: Only; choices?: Choices; values: { value: string; count: number }[]; onChange: (value: string) => void } & Pick<FormProps, "known" | "currency">) {
  const { field, op, value } = one, pick = (options: ComboboxOption[], more: { placeholder: string; empty: string; create?: typeof own }) => <Combobox label="Value" value={value} options={options} create={more.create} onValueChange={onChange} placeholder={more.placeholder} emptyMessage={more.empty} {...typing} />;
  const counted = (list: { value: string; label?: string; count: number }[], group?: string): ComboboxOption[] => list.map(item => ({ value: item.value, label: item.label ?? item.value, detail: count(item.count), ...(group ? { group } : {}) }));
  if (comparesNumbers(one)) return <Input label={field === "amount" ? `Amount in ${currency}` : "Number"} value={value} inputMode="decimal" error={slip(value, field === "amount")} onChange={event => onChange(event.target.value)} autoComplete="off" />;
  if (op === "contains") return <Input label="Text" value={value} onChange={event => onChange(event.target.value)} maxLength={200} {...typing} />;
  if (field === "device") return <Select label="Value" value={value} options={DEVICES.map(name => ({ value: name, label: name }))} placeholder="Choose a device" onValueChange={onChange} />;
  if (field === "country") {
    const seen = choices?.country ?? [], codes = new Set(seen.map(item => item.value));
    return pick([...counted(seen, "Lately"), ...[...new Set(COUNTRIES.values())].filter(code => !codes.has(code)).map(code => ({ value: code, label: country(code), group: "All countries" })).sort((a, b) => a.label.localeCompare(b.label, "en"))], { placeholder: "Choose a country", empty: "No country is called that." });
  }
  if (field === "page") return pick(withOwn(known.pages.map(page => ({ value: page, label: page, detail: known.counts[page] ? count(known.counts[page]) : undefined })), value), { placeholder: "/pricing or /blog/*", empty: "Type a page, such as /pricing.", create: text => own(text.startsWith("/") ? text : `/${text}`) });
  if (field === "source") return pick(withOwn(counted(choices?.source ?? []), value), { placeholder: "Google, news.example.com", empty: "Type a source.", create: own });
  if (field === "plan") return pick(withOwn(counted(choices?.plan ?? []), value), { placeholder: "Choose or type", empty: "Type the name of a plan.", create: own });
  return pick(withOwn(counted(values), value), { placeholder: "Choose or type", empty: "Type a value.", create: own });
}

/**
 * A condition once somebody chose another field, or another way to compare. A field begins with what is usual for it, as an
 * amount does with "is at least", unless a comparison was chosen before. The value that stood there rarely goes with it.
 */
export function changed(one: Only, field: OnlyField, op: OnlyOp): Only {
  const ops = opsFor(field), next = { field, op: ops.includes(op) && (field === one.field || op !== opsFor(one.field)[0]) ? op : ops[0] };
  return { ...next, value: field === one.field && comparesNumbers(next) === comparesNumbers(one) ? one.value : "" };
}

/** What has to hold as well. All of them have to. */
function OnlyFields({ kind, siteId, known, currency, event, list, onChange }: { kind: keyof typeof FIELDS_FOR; event?: string; list: Only[]; onChange: (list: Only[]) => void } & Pick<FormProps, "siteId" | "known" | "currency">) {
  const choices = useChoices(siteId, list.length > 0), props = useProps(siteId, event, list.length > 0), names: readonly (keyof typeof ONLY)[] = FIELDS_FOR[kind], box = useRef<HTMLDivElement>(null), before = useRef(list.length);
  // Whoever adds a condition goes on in it, and whoever takes one away goes on at the button for another one.
  useEffect(() => { const more = list.length - before.current; before.current = list.length; if (more) box.current?.querySelector<HTMLElement>(more > 0 ? `:scope > :nth-child(${list.length + 1}) [role=combobox]` : ":scope > :last-child button")?.focus(); }, [list.length]);
  // A page view is about a page already. It has no amount, and no properties of its own.
  const fields: ComboboxOption[] = [...names.filter(name => (name !== "page" && name !== "amount") || event).map(name => ({ value: name, label: ONLY[name].label, group: "About it" })), ...(event ? props.map(prop => ({ value: `property:${prop.key}`, label: prop.key, group: "Properties" })) : [])];
  const set = (index: number, next: Only | null) => onChange(next ? list.map((item, i) => (i === index ? next : item)) : list.filter((_, i) => i !== index));
  return <div ref={box} className={ui.stack} style={{ gap: 10 }} role="group" aria-label="Only if">
    {list.length > 0 && <p className={ui.legend}>Only if</p>}
    {list.map((one, index) => { const property = propertyOf(one.field); return <div key={index} className={cx(ui.filterRow, styles.only)}>
      {event ? <div className={styles.fixed}><Combobox label={index ? "And if" : "This"} value={one.field} options={withOwn(fields, one.field, property ?? undefined)} create={text => ({ value: `property:${text.slice(0, 64)}`, label: `Use the property "${text}"` })} onValueChange={field => { if (field) set(index, changed(one, field as OnlyField, one.op)); }} placeholder="Choose" emptyMessage="Type the name of a property." {...typing} /></div>
        : <Select label={index ? "And if" : "This"} value={one.field} options={fields} onValueChange={field => set(index, changed(one, field as OnlyField, one.op))} />}
      <Select label="Condition" value={one.op} options={opsFor(one.field).map(op => ({ value: op, label: OPS[op] }))} onValueChange={op => set(index, changed(one, one.field, op as OnlyOp))} />
      <OnlyValue one={one} known={known} currency={currency} choices={choices} values={props.find(prop => prop.key === property)?.values ?? []} onChange={value => set(index, { ...one, value })} />
      <Button variant="ghost" iconOnly aria-label={`Take away the condition on ${(property ?? ONLY[one.field as keyof typeof ONLY]?.label ?? "this").toLowerCase()}`} onClick={() => set(index, null)}><Icon icon={Cancel01Icon} /></Button>
    </div>; })}
    {list.length < MOST && <div><Button variant="ghost" size="sm" onClick={() => onChange([...list, { field: fields[0].value as OnlyField, op: "is", value: "" }])}><Icon icon={PlusSignIcon} />{list.length ? "Add another condition" : "Add a condition"}</Button></div>}
  </div>;
}

function Untold({ siteId, title, children }: { siteId: string; title: string; children: string }) {
  const { search } = useQuery();
  return <Alert tone="info" title={title}>{children} <Link className={ui.link} href={carry(`/${siteId}/settings`, search, { tab: "payments" })}>Bring in payments</Link></Alert>;
}

/** The fields of one kind of alert. */
export function WhenFields({ kind, config, onChange, ...form }: Fields & { kind: Kind }) {
  const { siteId, known, noun, currency, paid, plans } = form, set = (next: Config) => onChange({ ...config, ...next }), common = { siteId, known, currency };
  switch (kind) {
    case "event": {
      const { event, once, only } = config as unknown as EventConfig;
      return <><ConditionFields plain siteId={siteId} label="This happens" value={event} known={known} onChange={next => set({ event: next })} />
        <Select label="Tell me" value={once ? "once" : "every"} options={[{ value: "every", label: "Every time" }, { value: "once", label: `Once for each ${noun}` }]} onValueChange={next => set({ once: next === "once" })} />
        {chosen(event) && <OnlyFields kind="event" {...common} event={event.page ? undefined : event.event} list={only} onChange={list => set({ only: list })} />}</>;
    }
    case "payment": {
      const { which, from, only } = config as unknown as PaymentConfig;
      return <>{!paid && <Untold siteId={siteId} title="Nothing tells this site about payments yet">The alert can be saved now. It begins to send when payments come in.</Untold>}
        <div className={ui.fields}><Select label="Which" value={which} options={optionsOf(PAYMENTS)} onValueChange={next => set({ which: next })} /><Input label="From an amount of" value={from ?? ""} inputMode="decimal" placeholder="Any amount" description={`In ${currency}. Empty, any amount counts.`} error={slip(from, true)} onChange={event => set({ from: event.target.value })} autoComplete="off" /></div>
        <OnlyFields kind="payment" {...common} list={only} onChange={list => set({ only: list })} /></>;
    }
    case "trial": {
      const { what, only } = config as unknown as TrialConfig;
      return <>{!plans && <Untold siteId={siteId} title="Nothing tells this site about subscriptions yet">The alert can be saved now. It begins to send when trials and subscriptions come in.</Untold>}
        <Select label="Which" value={what} options={optionsOf(TRIALS)} onValueChange={next => set({ what: next })} /><OnlyFields kind="trial" {...common} list={only} onChange={list => set({ only: list })} /></>;
    }
    case "traffic": {
      const { jump, stop } = config as unknown as TrafficConfig;
      return <div className={cx(ui.stack, styles.ticks)} role="group" aria-label="Which"><Checkbox label="Many more visitors than usual" description="At least 50 in the last hour, and three times as many as usual on this weekday at this time. Told twice a day at most." checked={jump} onCheckedChange={next => set({ jump: next === true })} />
        <Checkbox label="No visitors at all" description="Nobody for two hours in which there are always at least ten. Often the script has gone missing." checked={stop} onCheckedChange={next => set({ stop: next === true })} /></div>;
    }
    case "stuck": {
      const { after, until, hours } = config as unknown as StuckConfig, days = hours % 24 === 0;
      return <><Select label="Starting when" value={after === "created" ? "created" : "condition"} onValueChange={next => set({ after: next === "created" ? "created" : NOTHING })} options={[{ value: "created", label: `The ${noun} is created` }, { value: "condition", label: "Something happens" }]} />
        {after !== "created" && <ConditionFields siteId={siteId} label="This happens" value={after} known={known} onChange={next => set({ after: next })} />}
        <ConditionFields siteId={siteId} label="But this does not follow" value={until} known={known} onChange={next => set({ until: next })} />
        <Within hours={hours} days={days} onChange={next => set({ hours: next })} /></>;
    }
    case "quiet": {
      const { event, days } = config as unknown as QuietConfig;
      return <><Select label="Without" value={event === "any" ? "any" : "condition"} onValueChange={next => set({ event: next === "any" ? "any" : NOTHING })} options={[{ value: "any", label: "Any activity" }, { value: "condition", label: "One event" }]} />
        {event !== "any" && <ConditionFields siteId={siteId} label="This event" value={event} known={known} onChange={next => set({ event: next })} />}
        <NumberField label="For this many days" value={days} onValueChange={next => set({ days: next ?? 1 })} min={1} max={90} /></>;
    }
    default: return <p className={ui.hint}>{{
      likely: `This is worked out every night. You hear of each ${noun} once, when it comes up to the highest step of "Likely to pay", with what speaks for it.`,
      broken: "Whoever gets the messages of this site hears of this anyway. An alert of its own sends it somewhere else, for example to the channel of those who can repair it.",
      shield: "While somebody sends made-up visits, they are kept out of the numbers. You hear when it begins.",
    }[kind]}</p>;
  }
}
function Within({ hours, days, onChange }: { hours: number; days: boolean; onChange: (hours: number) => void }) {
  const [unit, setUnit] = useState(days ? 24 : 1);
  return <div className={ui.pair}><NumberField label="Within" value={Math.max(1, Math.round(hours / unit))} onValueChange={next => onChange((next ?? 1) * unit)} min={1} max={unit === 1 ? 2160 : 90} /><Select label="Unit" value={String(unit)} onValueChange={next => { setUnit(Number(next)); onChange(Math.min(2160, Math.max(1, Math.round(hours / unit)) * Number(next))); }} options={[{ value: "1", label: "Hours" }, { value: "24", label: "Days" }]} /></div>;
}

/** What it is about, with a line below that says what the kind means. */
export function KindSelect({ kind, kinds, onChange }: { kind: Kind; kinds: Kind[]; onChange: (kind: Kind) => void }) {
  return <div className={cx(ui.stack, styles.kind)}><Select label="When" value={kind} options={kinds.map(value => ({ value, label: KINDS[value].label }))} onValueChange={next => onChange(next as Kind)} description={KINDS[kind].hint} /></div>;
}
