"use client";
import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon, Cancel01Icon, FilterIcon, Target02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { humanEvent } from "@/lib/query/conditions.ts";
import { FILTER_KEYS, FILTER_NAMES, filterLabel, readFilters, TESTS, testsOf, type FilterKey, type Filters, type FilterTest } from "@/lib/query/filters.ts";
import { RANGE_OPTIONS, VERSUS, type RangeAddress, type Versus } from "@/lib/query/range.ts";
import type { BreakdownRow } from "@/lib/query/web.ts";
import { count } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { ui } from "./ui";

/** The address bar holds the state of every report, so a view can be shared, saved and gone back to. */
export function useQuery() {
  const router = useRouter(), pathname = usePathname(), search = useSearchParams(), [pending, start] = useTransition();
  const set = useCallback((changes: Record<string, string | string[] | null | undefined>, options: { replace?: boolean } = {}) => {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(changes)) { next.delete(key); for (const item of Array.isArray(value) ? value : [value]) if (item) next.append(key, item); }
    const url = next.size ? `${pathname}?${next}` : pathname;
    start(() => { if (options.replace) router.replace(url, { scroll: false }); else router.push(url, { scroll: false }); });
  }, [router, pathname, search]);
  return { search, set, pending };
}

/**
 * What the overview holds visitors against. It stands in the address, so the chart and all lists agree and a link keeps it.
 * Every figure is on the page already, so choosing another one does not ask the server again.
 */
export function useAim<T extends { key: string }>(results: T[], first: string | null | undefined): [T | undefined, (key: string) => void] {
  const pathname = usePathname(), search = useSearchParams(), given = search.get("aim");
  const choose = useCallback((key: string) => {
    const next = new URLSearchParams(window.location.search);
    if (key === first) next.delete("aim"); else next.set("aim", key);
    window.history.replaceState(null, "", next.size ? `${pathname}?${next}` : pathname);
  }, [pathname, first]);
  return [results.find(result => result.key === given) ?? results.find(result => result.key === first) ?? results[0], choose];
}

/** Counts an event as one of the results. `events` stand with the most common of late first. */
export function GoalPicker({ events, goal, first }: { events: string[]; goal: string | null; /** The event that the site itself is set to. */ first: string | null }) {
  const { set } = useQuery(), [open, setOpen] = useState(false), [text, setText] = useState("");
  const pick = (name: string | null) => { setOpen(false); set({ goal: name === first ? null : name ?? "none", aim: name && name !== first ? "goals" : null }); };
  const wanted = text.trim().toLowerCase(), shown = events.filter(name => !wanted || name.toLowerCase().includes(wanted) || humanEvent(name).toLowerCase().includes(wanted));
  return <Popover open={open} onOpenChange={next => { setOpen(next); setText(""); }}>
    <PopoverTrigger asChild><Button variant="ghost" size="sm"><Icon icon={Target02Icon} />{goal ? "Another event" : "Count an event"}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label="Count an event">
      <div className={ui.pop}>
        <p className={ui.hint}>It stands next to signups and revenue, here and in every list.</p>
        {events.length > 8 && <SearchField label="Find an event" value={text} onValueChange={setText} />}
        <div className={ui.options}>
          {goal && <button type="button" className={ui.option} onClick={() => pick(null)}><span>No event</span></button>}
          {shown.map(name => <button key={name} type="button" className={ui.option} aria-pressed={name === goal} title={name} onClick={() => pick(name)}><span>{humanEvent(name)}</span>{name === goal && <Icon icon={Tick02Icon} />}</button>)}
          {!shown.length && <p className={ui.hint}>No event is called that.</p>}
        </div>
      </div>
    </PopoverContent>
  </Popover>;
}

export function RangePicker({ value, label, from, to, today, versus, earlier, later }: { value: string; label: string; from: string; to: string; today: string; versus: Versus; /** The addresses of the periods beside this one. */ earlier: RangeAddress | null; later: RangeAddress | null }) {
  const { set, pending } = useQuery(), [open, setOpen] = useState(false), [dates, setDates] = useState({ from, to });
  const pick = (key: string) => { setOpen(false); set({ range: key === "30d" ? null : key, from: null, to: null }); };
  const beside = (name: string, icon: typeof ArrowLeft01Icon, address: RangeAddress | null) => <Button variant="secondary" size="sm" iconOnly aria-label={name} disabled={!address} onClick={() => address && set({ ...address })}><Icon icon={icon} /></Button>;
  return <div className={ui.period} role="group" aria-label="Period">{beside("Earlier period", ArrowLeft01Icon, earlier)}<Popover open={open} onOpenChange={next => { setOpen(next); if (next) setDates({ from, to }); }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm" aria-label={`Period: ${label}`} className={pending ? ui.pending : undefined}><Icon icon={Calendar03Icon} />{label}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label="Choose a period">
      <div className={ui.pop}>
        <div className={ui.periods}>{RANGE_OPTIONS.map(option => <button key={option.key} type="button" className={ui.option} aria-pressed={option.key === value} onClick={() => pick(option.key)}><span>{option.label}</span>{option.key === value && <Icon icon={Tick02Icon} />}</button>)}</div>
        <hr className={ui.divider} />
        <form className={ui.form} onSubmit={event => { event.preventDefault(); setOpen(false); set({ range: "custom", from: dates.from, to: dates.to }); }}>
          <div className={ui.dates}>
            <label>From<input type="date" required max={dates.to || today} value={dates.from} onChange={event => setDates({ ...dates, from: event.target.value })} /></label>
            <label>To<input type="date" required min={dates.from} max={today} value={dates.to} onChange={event => setDates({ ...dates, to: event.target.value })} /></label>
          </div>
          <Button type="submit" variant="secondary" size="sm">Show these dates</Button>
        </form>
        {value !== "all" && <><hr className={ui.divider} /><Select label="Compare with" value={versus} onValueChange={next => set({ versus: next === "before" ? null : next })} options={Object.entries(VERSUS).map(([key, name]) => ({ value: key, label: name }))} /></>}
      </div>
    </PopoverContent>
  </Popover>{beside("Later period", ArrowRight01Icon, later)}</div>;
}

interface SavedSegment { id: string; name: string; filters: Filters }

export function FilterMenu({ siteId }: { siteId: string }) {
  const { search, set } = useQuery(), [open, setOpen] = useState(false), [key, setKey] = useState<FilterKey>("channel"), [state, setState] = useState<{ rows?: BreakdownRow[]; failed?: boolean }>({});
  const [segments, setSegments] = useState<SavedSegment[]>([]), [segName, setSegName] = useState(""), [segErr, setSegErr] = useState<string | null>(null), [saving, setSaving] = useState(false);
  const currentFilters = readFilters(search as URLSearchParams);
  const hasFilters = testsOf(currentFilters).length > 0;

  const loadSegments = async () => {
    try {
      const res = await fetch(`/api/app/${siteId}/segments`);
      if (res.ok) setSegments(((await res.json()) as { segments: SavedSegment[] }).segments);
    } catch { /* ignore */ }
  };
  const load = async (by: FilterKey) => {
    setKey(by); setState({});
    try {
      const params = new URLSearchParams(search); params.delete(by); params.set("by", by); params.set("limit", "50");
      const response = await fetch(`/api/app/${siteId}/breakdown?${params}`);
      if (!response.ok) throw new Error();
      setState({ rows: await response.json() });
    } catch { setState({ failed: true }); }
  };
  const applySegment = (segment: SavedSegment) => {
    const cleared = Object.fromEntries(FILTER_NAMES.map(name => [name, null as string | string[] | null]));
    setOpen(false);
    set({ ...cleared, ...segment.filters });
  };
  const saveSegment = async () => {
    setSaving(true); setSegErr(null);
    try {
      const res = await fetch(`/api/app/${siteId}/segments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: segName, filters: currentFilters }) });
      const data = await res.json();
      if (!res.ok) { setSegErr(data.error ?? "Could not save segment."); return; }
      setSegments(prev => [...prev, data.segment]); setSegName("");
    } catch { setSegErr("Could not save segment."); } finally { setSaving(false); }
  };
  const removeSegment = async (id: string) => {
    const res = await fetch(`/api/app/${siteId}/segments/${id}`, { method: "DELETE" });
    if (res.ok) setSegments(prev => prev.filter(s => s.id !== id));
  };

  return <Popover open={open} onOpenChange={next => { setOpen(next); setSegErr(null); if (next) { void load(key); void loadSegments(); } }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm"><Icon icon={FilterIcon} />Filter</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label="Filter the report">
      <div className={ui.pop}>
        {segments.length > 0 && <>
          <p className={ui.hint}>Saved segments</p>
          <div className={ui.options}>
            {segments.map(seg => <div key={seg.id} className={ui.row} style={{ flexWrap: "nowrap", gap: 4 }}>
              <button type="button" className={ui.option} style={{ flex: 1 }} onClick={() => applySegment(seg)}><span>{seg.name}</span></button>
              <Button type="button" variant="ghost" size="sm" iconOnly aria-label={`Delete segment ${seg.name}`} onClick={() => void removeSegment(seg.id)}><Icon icon={Cancel01Icon} size={14} /></Button>
            </div>)}
          </div>
          <hr className={ui.divider} />
        </>}
        {hasFilters && <>
          <form className={ui.row} style={{ flexWrap: "nowrap", gap: 6 }} onSubmit={event => { event.preventDefault(); void saveSegment(); }}>
            <input type="text" aria-label="Segment name" placeholder="Save filters as segment…" maxLength={60} value={segName} onChange={event => setSegName(event.target.value)} style={{ flex: 1, minWidth: 0, height: 30, padding: "0 8px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--background)", color: "var(--foreground)", font: "inherit" }} />
            <Button type="submit" variant="secondary" size="sm" disabled={saving || !segName.trim()}>Save</Button>
          </form>
          {segErr && <p className={ui.hint}>{segErr}</p>}
          <hr className={ui.divider} />
        </>}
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

const described = ({ key, test, values }: FilterTest, called: string) => { const names = values.map(value => valueLabel(key, value)); return { name: test === "is" ? called : `${called} ${TESTS[test]}`, value: names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" or ") }; };

export function FilterChips() {
  const { search, set } = useQuery();
  return <Chips filters={readFilters(search as URLSearchParams)} onRemove={name => set({ [name]: null })} onClear={() => set(Object.fromEntries(FILTER_NAMES.map(name => [name, null])))} />;
}

/** What a page is narrowed to. A click on one takes it away. `more` stands for something that is no filter of the reports, such as one visitor. */
export function Chips({ filters, called = {}, more = [], onRemove, onClear }: { filters: Filters; /** Other names for some of the filters. */ called?: Partial<Record<FilterKey, string>>; more?: { key: string; name: string; value: string }[]; onRemove: (name: string) => void; onClear: () => void }) {
  const active = [...more, ...testsOf(filters).map(item => ({ key: item.name as string, ...described(item, called[item.key] ?? filterLabel(item.key)) }))];
  if (!active.length) return null;
  return <div className={ui.row} role="group" aria-label="Active filters">
    {active.map(({ key, name, value }) => <button key={key} type="button" className={ui.chip} aria-label={`Remove filter ${name}: ${value}`} onClick={() => onRemove(key)}><i>{name}</i><span>{value}</span><Icon icon={Cancel01Icon} size={14} /></button>)}
    {active.length > 1 && <Button variant="ghost" size="sm" onClick={onClear}>Clear filters</Button>}
  </div>;
}

export function QueryTabs({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <SegmentedControl label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, p: null })} />;
}

export function QuerySelect({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <Select label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, p: null })} />;
}
