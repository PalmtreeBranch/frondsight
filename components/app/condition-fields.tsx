"use client";
import { Cancel01Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Combobox } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { humanEvent, type Condition, type PropFilter, type PropOp } from "@/lib/query/conditions.ts";
import { ui } from "./ui";

export interface Known { events: string[]; pages: string[] }
const OPS: { value: PropOp; label: string }[] = [{ value: "is", label: "is" }, { value: "is_not", label: "is not" }, { value: "contains", label: "contains" }, { value: "gt", label: "is more than" }, { value: "lt", label: "is less than" }, { value: "exists", label: "is set" }, { value: "not_exists", label: "is not set" }];

/** Picks an event or a page. A name that has not been recorded yet can be typed too. */
export function ConditionFields({ label, value, known, onChange, filters = true }: { label: string; value: Condition; known: Known; onChange: (next: Condition) => void; filters?: boolean }) {
  const page = value.page !== undefined, list = value.filters ?? [];
  const setFilter = (index: number, next: PropFilter | null) => onChange({ ...value, filters: next ? list.map((item, i) => (i === index ? next : item)) : list.filter((_, i) => i !== index) });
  return <div className={ui.stack} style={{ gap: 12 }} role="group" aria-label={label}>
    <span className={ui.legend}>{label}</span>
    <SegmentedControl label={`${label}: what happens`} options={[{ value: "event", label: "Event" }, { value: "page", label: "Page view" }]} value={page ? "page" : "event"} onValueChange={next => onChange(next === "page" ? { page: known.pages[0] ?? "/" } : { event: known.events[0] ?? "" })} />
    {page
      ? <Input label="Page" value={value.page} onChange={event => onChange({ ...value, page: event.target.value })} list="known-pages" placeholder="/pricing" description="End with * to match everything below, such as /blog/*." autoCapitalize="none" />
      : known.events.includes(value.event ?? "") || !value.event
        ? <Combobox label="Event" value={value.event ?? ""} onValueChange={event => onChange({ ...value, event })} options={known.events.map(name => ({ value: name, label: humanEvent(name) }))} placeholder="Choose an event" emptyMessage="No recorded event has this name" />
        : <Input label="Event" value={value.event} onChange={event => onChange({ ...value, event: event.target.value })} description="This event has not been recorded yet." />}
    {filters && list.map((filter, index) => <div key={index} className={ui.filterRow}>
      <Input label="Property" value={filter.key} onChange={event => setFilter(index, { ...filter, key: event.target.value })} />
      <Select label="Condition" value={filter.op} onValueChange={op => setFilter(index, { ...filter, op: op as PropOp })} options={OPS} />
      {filter.op === "exists" || filter.op === "not_exists" ? <span /> : <Input label="Value" value={filter.value ?? ""} onChange={event => setFilter(index, { ...filter, value: event.target.value })} />}
      <Button variant="ghost" iconOnly aria-label="Remove this property filter" onClick={() => setFilter(index, null)}><Icon icon={Cancel01Icon} /></Button>
    </div>)}
    {filters && !page && list.length < 5 && <div><Button variant="ghost" size="sm" onClick={() => onChange({ ...value, filters: [...list, { key: "", op: "is", value: "" }] })}><Icon icon={PlusSignIcon} />Add a property filter</Button></div>}
  </div>;
}

export const KnownPages = ({ pages }: { pages: string[] }) => <datalist id="known-pages">{pages.map(page => <option key={page} value={page} />)}</datalist>;
