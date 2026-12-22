"use client";
import { Calendar03Icon, Cancel01Icon, FilterIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { FILTER_KEYS, filterLabel, type FilterKey } from "@/lib/query/filters.ts";
import { RANGE_OPTIONS } from "@/lib/query/range.ts";
import type { BreakdownRow } from "@/lib/query/web.ts";
import { country, count } from "@/lib/format.ts";
import { ui } from "./ui";

/** The address bar holds the state of every report, so a view can be shared, saved and gone back to. */
export function useQuery() {
  const router = useRouter(), pathname = usePathname(), search = useSearchParams(), [pending, start] = useTransition();
  const set = useCallback((changes: Record<string, string | null | undefined>, options: { replace?: boolean } = {}) => {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key);
    const url = next.size ? `${pathname}?${next}` : pathname;
    start(() => { if (options.replace) router.replace(url, { scroll: false }); else router.push(url, { scroll: false }); });
  }, [router, pathname, search]);
  return { search, set, pending };
}

export function RangePicker({ value, label, from, to, today }: { value: string; label: string; from: string; to: string; today: string }) {
  const { set, pending } = useQuery(), [open, setOpen] = useState(false), [dates, setDates] = useState({ from, to });
  const pick = (key: string) => { setOpen(false); set({ range: key === "30d" ? null : key, from: null, to: null }); };
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setDates({ from, to }); }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm" aria-label={`Period: ${label}`} className={pending ? ui.pending : undefined}><Icon icon={Calendar03Icon} />{label}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label="Choose a period">
      <div className={ui.pop}>
        <div>{RANGE_OPTIONS.map(option => <button key={option.key} type="button" className={ui.option} aria-pressed={option.key === value} onClick={() => pick(option.key)}><span>{option.label}</span>{option.key === value && <Icon icon={Tick02Icon} />}</button>)}</div>
        <hr className={ui.divider} />
        <form className={ui.form} onSubmit={event => { event.preventDefault(); setOpen(false); set({ range: "custom", from: dates.from, to: dates.to }); }}>
          <div className={ui.dates}>
            <label>From<input type="date" required max={dates.to || today} value={dates.from} onChange={event => setDates({ ...dates, from: event.target.value })} /></label>
            <label>To<input type="date" required min={dates.from} max={today} value={dates.to} onChange={event => setDates({ ...dates, to: event.target.value })} /></label>
          </div>
          <Button type="submit" variant="secondary" size="sm">Show these dates</Button>
        </form>
      </div>
    </PopoverContent>
  </Popover>;
}

export const valueLabel = (key: string, value: string) => value === "(none)" ? "Unknown" : key === "country" ? country(value) : value;

export function FilterMenu({ siteId }: { siteId: string }) {
  const { search, set } = useQuery(), [open, setOpen] = useState(false), [key, setKey] = useState<FilterKey>("channel"), [state, setState] = useState<{ rows?: BreakdownRow[]; failed?: boolean }>({});
  const load = async (by: FilterKey) => {
    setKey(by); setState({});
    try {
      const params = new URLSearchParams(search); params.delete(by); params.set("by", by); params.set("limit", "50");
      const response = await fetch(`/api/app/${siteId}/breakdown?${params}`);
      if (!response.ok) throw new Error();
      setState({ rows: await response.json() });
    } catch { setState({ failed: true }); }
  };
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) load(key); }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm"><Icon icon={FilterIcon} />Filter</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label="Filter the report">
      <div className={ui.pop}>
        <Select label="Filter by" value={key} onValueChange={value => load(value as FilterKey)} options={FILTER_KEYS.map(item => ({ value: item, label: filterLabel(item) }))} />
        <div className={ui.options} aria-busy={!state.rows && !state.failed}>
          {state.failed ? <p className={ui.hint}>The values could not be read. Close this and try again.</p>
            : !state.rows ? <p className={ui.hint}>Loading values…</p>
              : state.rows.length ? state.rows.map(row => <button key={row.value} type="button" className={ui.option} onClick={() => { setOpen(false); set({ [key]: row.value }); }}><span>{valueLabel(key, row.value)}</span><span className={ui.muted}>{count(row.visitors)}</span></button>)
                : <p className={ui.hint}>Nothing recorded in this period.</p>}
        </div>
      </div>
    </PopoverContent>
  </Popover>;
}

export function FilterChips() {
  const { search, set } = useQuery(), active = FILTER_KEYS.filter(key => search.get(key));
  if (!active.length) return null;
  return <div className={ui.row} role="group" aria-label="Active filters">
    {active.map(key => <button key={key} type="button" className={ui.chip} aria-label={`Remove filter ${filterLabel(key)}: ${valueLabel(key, search.get(key)!)}`} onClick={() => set({ [key]: null })}><i>{filterLabel(key)}</i><span>{valueLabel(key, search.get(key)!)}</span><Icon icon={Cancel01Icon} size={14} /></button>)}
    {active.length > 1 && <Button variant="ghost" size="sm" onClick={() => set(Object.fromEntries(active.map(key => [key, null])))}>Clear filters</Button>}
  </div>;
}

export function QueryTabs({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <SegmentedControl label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, page: null })} />;
}

export function QuerySelect({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <Select label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, page: null })} />;
}
