"use client";
import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon, Target02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { usePathname } from "next/navigation";
import { useCallback, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { humanEvent } from "@/lib/query/conditions.ts";
import { RANGE_OPTIONS, VERSUS, type RangeAddress, type Versus } from "@/lib/query/range.ts";
import { Panel, pop } from "./panel";
import { ui } from "./ui";
import { useQuery, waitsFor } from "./use-query.ts";

export { useQuery };

/**
 * What the overview holds visitors against. It stands in the address, so the chart and all lists agree and a link keeps it.
 * Every figure is on the page already, so choosing another one does not ask the server again.
 */
export function useAim<T extends { key: string }>(results: T[], first: string | null | undefined): [T | undefined, (key: string) => void] {
  const pathname = usePathname(), { search, set } = useQuery(), given = search.get("aim");
  const choose = useCallback((key: string) => {
    // Somebody who has just pressed a filter gets both. The page that is on its way would forget what is only written into the address.
    if (waitsFor(pathname)) return set({ aim: key === first ? null : key });
    const next = new URLSearchParams(window.location.search);
    if (key === first) next.delete("aim"); else next.set("aim", key);
    window.history.replaceState(null, "", next.size ? `${pathname}?${next}` : pathname);
  }, [pathname, first, set]);
  return [results.find(result => result.key === given) ?? results.find(result => result.key === first) ?? results[0], choose];
}

/** Counts an event as one of the results. `events` stand with the most common of late first. */
export function GoalPicker({ events, goal, first }: { events: string[]; goal: string | null; /** The event that the site itself is set to. */ first: string | null }) {
  const { set } = useQuery(), [open, setOpen] = useState(false), [text, setText] = useState("");
  const pick = (name: string | null) => { setOpen(false); set({ goal: name === first ? null : name ?? "none", aim: name && name !== first ? "goals" : null }); };
  const wanted = text.trim().toLowerCase(), shown = events.filter(name => !wanted || name.toLowerCase().includes(wanted) || humanEvent(name).toLowerCase().includes(wanted));
  return <Popover open={open} onOpenChange={next => { setOpen(next); setText(""); }}>
    <PopoverTrigger asChild><Button variant="ghost" size="sm"><Icon icon={Target02Icon} />{goal ? "Another event" : "Count an event"}</Button></PopoverTrigger>
    <Panel align="end" aria-label="Count an event">
      <div className={pop}>
        <p className={ui.hint}>It stands next to signups and revenue, here and in every list.</p>
        {events.length > 8 && <SearchField label="Find an event" value={text} onValueChange={setText} />}
        <div className={ui.options}>
          {goal && <button type="button" className={ui.option} onClick={() => pick(null)}><span>No event</span></button>}
          {shown.map(name => <button key={name} type="button" className={ui.option} aria-pressed={name === goal} title={name} onClick={() => pick(name)}><span>{humanEvent(name)}</span>{name === goal && <Icon icon={Tick02Icon} />}</button>)}
          {!shown.length && <p className={ui.hint}>No event is called that.</p>}
        </div>
      </div>
    </Panel>
  </Popover>;
}

export function RangePicker({ value, label, from, to, today, versus, earlier, later }: { value: string; label: string; from: string; to: string; today: string; versus: Versus; /** The addresses of the periods beside this one. */ earlier: RangeAddress | null; later: RangeAddress | null }) {
  const { set, pending } = useQuery(), [open, setOpen] = useState(false), [dates, setDates] = useState({ from, to });
  const pick = (key: string) => { setOpen(false); set({ range: key === "30d" ? null : key, from: null, to: null }); };
  const beside = (name: string, icon: typeof ArrowLeft01Icon, address: RangeAddress | null) => <Button variant="secondary" size="sm" iconOnly aria-label={name} disabled={!address} onClick={() => address && set({ ...address })}><Icon icon={icon} /></Button>;
  return <div className={ui.period} role="group" aria-label="Period">{beside("Earlier period", ArrowLeft01Icon, earlier)}<Popover open={open} onOpenChange={next => { setOpen(next); if (next) setDates({ from, to }); }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm" aria-label={`Period: ${label}`} className={pending ? ui.pending : undefined}><Icon icon={Calendar03Icon} />{label}</Button></PopoverTrigger>
    <Panel align="end" aria-label="Choose a period">
      <div className={pop}>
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
    </Panel>
  </Popover>{beside("Later period", ArrowRight01Icon, later)}</div>;
}

export function QueryTabs({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <SegmentedControl label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, p: null })} />;
}

export function QuerySelect({ name, label, options, value, fallback }: { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string }) {
  const { set } = useQuery();
  return <Select label={label} options={options} value={value} onValueChange={next => set({ [name]: next === fallback ? null : next, p: null })} />;
}
