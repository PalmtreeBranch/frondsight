"use client";
import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons";
import { useRef, useState, useTransition } from "react";
import { saveChannelRules } from "@/app/actions/growth";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import { RULE_FIELDS, RULE_OPS, type ChannelRule } from "@/lib/ingest/channel.ts";
import { count } from "@/lib/format.ts";
import { useToast } from "./providers";
import { cx, ui } from "./ui";

type Draft = Omit<ChannelRule, "id"> & { key: number };
export interface Unsorted { field: ChannelRule["field"]; value: string; visitors: number; channel: string }
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

/** Rules are tried from the top. The first that fits decides the channel. */
export function RuleEditor({ siteId, rules, channels, unsorted }: { siteId: string; rules: ChannelRule[]; channels: string[]; unsorted: Unsorted[] }) {
  const keys = useRef(rules.length), [drafts, setDrafts] = useState<Draft[]>(() => rules.map(({ id: _, ...rule }, key) => ({ ...rule, key }))), [busy, start] = useTransition(), [error, setError] = useState<string>(), [dirty, setDirty] = useState(false), toast = useToast();
  const update = (next: Draft[]) => { setDrafts(next); setDirty(true); setError(undefined); };
  const change = (key: number, values: Partial<Draft>) => update(drafts.map(rule => (rule.key === key ? { ...rule, ...values } : rule)));
  const add = (rule: Partial<Draft> = {}) => update([...drafts, { field: "utm_source", op: "is", value: "", channel: "", ...rule, key: keys.current++ }]);
  const move = (index: number, by: number) => { const next = [...drafts], [rule] = next.splice(index, 1); next.splice(index + by, 0, rule); update(next); };
  const open = unsorted.filter(item => !drafts.some(rule => rule.field === item.field && rule.value.toLowerCase() === item.value.toLowerCase()));
  return <div className={ui.stack}>
    <datalist id="rule-channels">{channels.map(name => <option key={name} value={name} />)}</datalist>
    {drafts.length > 0 && <ol className={ui.steps}>{drafts.map((rule, i) => <li key={rule.key} className={cx(ui.step, ui.rule)}>
      <Select label="When" value={rule.field} options={options(RULE_FIELDS)} onValueChange={value => change(rule.key, { field: value as Draft["field"] })} />
      <Select label="Match" value={rule.op} options={options(RULE_OPS)} onValueChange={value => change(rule.key, { op: value as Draft["op"] })} />
      <Input label="Value" value={rule.value} onChange={event => change(rule.key, { value: event.target.value })} maxLength={200} autoCapitalize="none" spellCheck={false} />
      <Input label="Count it as" list="rule-channels" value={rule.channel} onChange={event => change(rule.key, { channel: event.target.value })} maxLength={40} placeholder="Podcast" autoFocus={!rule.channel} />
      <span className={ui.itemActions}>
        <Button variant="ghost" size="sm" aria-label={`Move rule ${i + 1} up`} disabled={!i} onClick={() => move(i, -1)}><Icon icon={ArrowUp01Icon} size={16} /></Button>
        <Button variant="ghost" size="sm" aria-label={`Move rule ${i + 1} down`} disabled={i === drafts.length - 1} onClick={() => move(i, 1)}><Icon icon={ArrowDown01Icon} size={16} /></Button>
        <Button variant="ghost" size="sm" onClick={() => update(drafts.filter(item => item.key !== rule.key))}>Remove</Button>
      </span>
    </li>)}</ol>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}>
      <Button variant={drafts.length ? "secondary" : "primary"} disabled={drafts.length >= 50} onClick={() => add()}>Add a rule</Button>
      {(dirty || drafts.length > 0) && <Button loading={busy} disabled={!dirty} onClick={() => start(async () => { const result = await saveChannelRules(siteId, drafts.map(({ key: _, ...rule }) => rule)); if (!result.ok) return setError(result.error); setDirty(false); toast("Saved. Earlier visits are being sorted again"); })}>Save rules</Button>}
    </div>
    {open.length > 0 && <section className={cx(ui.card, ui.stack)} aria-label="Sources without a channel of their own"><div><h3 className={ui.cardTitle}>Sources you could name</h3><p className={ui.hint}>Visits in this period that landed in a general channel.</p></div>
      <ul className={ui.paths}>{open.map(item => <li key={`${item.field}${item.value}`}><span className={ui.itemText}><span>{item.value}</span><span className={ui.hint}>{RULE_FIELDS[item.field]}, {count(item.visitors)} {item.visitors === 1 ? "visitor" : "visitors"}, now {item.channel}</span></span><Button variant="secondary" size="sm" onClick={() => add({ field: item.field, value: item.value })}>Give it a channel</Button></li>)}</ul></section>}
  </div>;
}
