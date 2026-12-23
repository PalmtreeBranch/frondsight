"use client";
import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon, Target02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { usePathname } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { humanEvent } from "@/lib/query/conditions.ts";
import { headingOf, isoDate, RANGE_OPTIONS, resolveRange, VERSUS, type Heading, type RangeAddress, type RangeKey } from "@/lib/query/range.ts";
import { withTime, type Added } from "@/lib/href.ts";
import { Panel, pop } from "./panel";
import { ui } from "./ui";
import { useQuery, waitsFor } from "./use-query.ts";
import { useKeep, useNamed, useView } from "./use-view";

export { useQuery };

/**
 * What the overview holds visitors against. It stands in the address, so the chart and all lists agree and a link keeps it.
 * Every figure is on the page already, so choosing another one does not ask the server again.
 */
export function useAim<T extends { key: string }>(results: T[], first: string | null | undefined): [T | undefined, (key: string) => void] {
  const pathname = usePathname(), { search, set } = useQuery(), given = search.get("aim"), keep = useKeep();
  const choose = useCallback((key: string) => {
    keep({ aim: key });
    // Somebody who has just pressed a filter gets both. The page that is on its way would forget what is only written into the address.
    if (waitsFor(pathname)) return set({ aim: key });
    const next = new URLSearchParams(window.location.search); next.set("aim", key);
    window.history.replaceState(null, "", `${pathname}?${next}`);
  }, [pathname, keep, set]);
  return [results.find(result => result.key === given) ?? results.find(result => result.key === first) ?? results[0], choose];
}

/** Counts an event as one of the results. `events` stand with the most common of late first. */
export function GoalPicker({ events, goal, first }: { events: string[]; goal: string | null; /** The event that the site itself is set to. */ first: string | null }) {
  const { set } = useQuery(), keep = useKeep(), [open, setOpen] = useState(false), [text, setText] = useState("");
  // The address says it even when it is the one of the site, or the page would go by what was chosen the last time.
  const pick = (name: string | null) => { setOpen(false); set({ goal: name ?? "none", aim: name ? "goals" : null }); keep({ goal: name === first ? null : name ?? "none", aim: name ? "goals" : null }); };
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

/** The period that the address speaks of, before the page has come that is about it. */
function usePeriod(page: Heading, timezone: string, now: string, search: URLSearchParams, pending: boolean): Heading {
  const [range] = useView("range"), [versus] = useView("versus");
  return useMemo(() => {
    if (!pending) return page;
    const query = Object.fromEntries(search), at = new Date(now);
    withTime(query, { ...(range ? { range } : {}), ...(versus ? { versus } : {}) });
    const ahead = headingOf(resolveRange(query, timezone, at), timezone, at);
    // Only the server knows when the first thing happened.
    return ahead.value === "all" ? { ...ahead, from: page.from } : ahead;
  }, [page, timezone, now, search, pending, range, versus]);
}

/**
 * The period of a page. What was filled in for it stands in the address from then on, and what somebody presses is there again
 * the next time. A press is seen here at once, so an arrow can be pressed again and again until the period is the right one.
 */
export function RangePicker({ page, timezone, now, added }: { /** What the page is about. */ page: Heading; timezone: string; /** The clock of the server. */ now: string; added: Added }) {
  const { search, set, pending } = useQuery(), { value, label, from, to, versus, earlier, later } = usePeriod(page, timezone, now, search, pending), today = isoDate(new Date(now), timezone), keep = useKeep(), [open, setOpen] = useState(false), [dates, setDates] = useState({ from, to });
  useNamed(added);
  const pick = (key: RangeKey) => { setOpen(false); set({ range: key, from: null, to: null }); keep({ range: key }); };
  const beside = (name: string, icon: typeof ArrowLeft01Icon, address: RangeAddress | null) => <Button variant="secondary" size="sm" iconOnly aria-label={name} disabled={!address} onClick={() => address && set({ ...address }, { series: true })}><Icon icon={icon} /></Button>;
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
        {value !== "all" && <><hr className={ui.divider} /><Select label="Compare with" value={versus} onValueChange={next => { const other = next === "before" ? null : next as "year" | "none"; set({ versus: other }); keep({ versus: other }); }} options={Object.entries(VERSUS).map(([key, name]) => ({ value: key, label: name }))} /></>}
      </div>
    </Panel>
  </Popover>{beside("Later period", ArrowRight01Icon, later)}</div>;
}

interface Choice { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string; /** Where it is kept for the next time: as what a table is split by, as its order, or as the event that is counted. */ keep?: { tabs: string } | { sorts: string } | "goal" }
/** What is kept has to stand in the address even when it is the usual, or the page would go by what was chosen the last time. */
function useChoice({ name, fallback, keep: place }: Pick<Choice, "name" | "fallback" | "keep">) {
  const { set } = useQuery(), keep = useKeep();
  return (next: string) => {
    const usual = next === fallback;
    set({ [name]: usual && !place ? null : next, p: null });
    if (place === "goal") keep({ goal: usual ? null : next }); else if (place) for (const [kind, table] of Object.entries(place)) keep({ [kind]: { [table]: usual ? null : next } });
  };
}
export function QueryTabs({ label, options, value, ...choice }: Choice) { return <SegmentedControl label={label} options={options} value={value} onValueChange={useChoice(choice)} />; }
export function QuerySelect({ label, options, value, ...choice }: Choice) { return <Select label={label} options={options} value={value} onValueChange={useChoice(choice)} />; }
