"use client";
import { ArrowLeft01Icon, ArrowRight01Icon, Calendar03Icon, StarIcon, Target02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Select } from "@/components/arc/select/select";
import { eventTitle } from "@/lib/query/conditions.ts";
import { EARLIEST, headingOf, isoDate, RANGE_OPTIONS, resolveRange, STARS, VERSUS, type Heading, type RangeAddress, type RangeKey } from "@/lib/query/range.ts";
import { withTime, type Added } from "@/lib/href.ts";
import { useTitles } from "./event-titles";
import { PERIOD_KEY } from "./keys";
import { Panel, pop } from "./panel";
import { Refresh } from "./refresh";
import styles from "./period.module.css";
import { cx, ui } from "./ui";
import { useQuery, waitsFor } from "./use-query.ts";
import { useRefresh } from "./use-refresh.ts";
import { useKeep, useNamed, useStars, useView } from "./use-view";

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
  const titles = useTitles(), wanted = text.trim().toLowerCase(), shown = events.filter(name => !wanted || name.toLowerCase().includes(wanted) || eventTitle(name, titles).toLowerCase().includes(wanted));
  return <Popover open={open} onOpenChange={next => { setOpen(next); setText(""); }}>
    <PopoverTrigger asChild><Button variant="ghost" size="sm"><Icon icon={Target02Icon} />{goal ? "Another event" : "Count an event"}</Button></PopoverTrigger>
    <Panel align="end" aria-label="Count an event">
      <div className={pop}>
        <p className={ui.hint}>It stands next to signups and revenue, here and in every list.</p>
        {events.length > 8 && <SearchField label="Find an event" value={text} onValueChange={setText} />}
        <div className={ui.options}>
          {goal && <button type="button" className={ui.option} onClick={() => pick(null)}><span>No event</span></button>}
          {shown.map(name => <button key={name} type="button" className={ui.option} aria-pressed={name === goal} title={name} onClick={() => pick(name)}><span>{eventTitle(name, titles)}</span>{name === goal && <Icon icon={Tick02Icon} />}</button>)}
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

/** All periods. The arrow keys go through them, and a star puts one beside the button. */
function Periods({ value, closer, onPick }: { value: RangeKey; closer: boolean; onPick: (key: RangeKey) => void }) {
  const kept = useStars(), stars = kept?.[0] ?? [], grid = useRef<HTMLDivElement>(null), options = RANGE_OPTIONS.filter(({ key }) => closer || key !== "30m"), second = options.findIndex(({ key }) => key === "24h"), columns = [options.slice(0, second), options.slice(second)];
  const [at, setAt] = useState<RangeKey>(value), here = options.some(({ key }) => key === at) ? at : options[0].key;
  const onKeyDown = (event: KeyboardEvent) => {
    const column = columns.findIndex(column => column.some(({ key }) => key === here)), row = columns[column].findIndex(({ key }) => key === here), { length } = columns[column], other = columns[1 - column];
    const next = event.key === "ArrowDown" ? columns[column][(row + 1) % length] : event.key === "ArrowUp" ? columns[column][(row + length - 1) % length] : event.key === "ArrowLeft" || event.key === "ArrowRight" ? other[Math.min(row, other.length - 1)] : event.key === "Home" ? options[0] : event.key === "End" ? options.at(-1) : null;
    if (!next) return;
    event.preventDefault(); setAt(next.key); grid.current?.querySelector<HTMLElement>(`[data-period="${next.key}"]`)?.focus();
  };
  return <>
    <div ref={grid} className={styles.columns} role="group" aria-label="Periods" onKeyDown={onKeyDown}>{columns.map((column, i) => <div key={i}>{column.map(({ key, label }) => { const starred = stars.includes(key); return <div key={key} className={cx(styles.row, kept && styles.starred)}>
      <button type="button" data-period={key} className={ui.option} aria-pressed={key === value} tabIndex={key === here ? 0 : -1} onFocus={() => setAt(key)} onClick={() => onPick(key)}><span>{label}</span></button>
      {kept && <button type="button" className={styles.star} aria-pressed={starred} aria-label={`Star ${label}`} title={starred ? "Take it away from beside the button" : stars.length < STARS ? "Put it beside the button" : `${STARS} at most`} disabled={!starred && stars.length >= STARS} tabIndex={key === here ? 0 : -1} onClick={() => kept[1](starred ? stars.filter(star => star !== key) : [...stars, key])}><Icon icon={StarIcon} size={14} /></button>}
    </div>; })}</div>)}</div>
    {kept && !stars.length && <p className={ui.hint}>Give the ones you use most a star, and they stand beside the button.</p>}
  </>;
}

/**
 * The period of a page. What was filled in for it stands in the address from then on, and what somebody presses is there again
 * the next time. A press is seen here at once, so an arrow can be pressed again and again until the period is the right one.
 */
export function RangePicker({ page, timezone, now, added, closer = true }: { /** What the page is about. */ page: Heading; timezone: string; /** The clock of the server. */ now: string; added: Added; /** Whether the last 30 minutes can be chosen. */ closer?: boolean }) {
  const { search, set, pending } = useQuery(), { value, label, from, to, versus, against, earlier, later } = usePeriod(page, timezone, now, search, pending), today = isoDate(new Date(now), timezone), keep = useKeep(), stars = useStars()?.[0] ?? [], [open, setOpen] = useState(false), [dates, setDates] = useState({ from, to });
  useNamed(added);
  // Half an hour is over soon, so the page moves on with the clock.
  useRefresh(value === "30m" && !pending ? 60_000 : null);
  const pick = (key: RangeKey) => { setOpen(false); set({ range: key, from: null, to: null }); if (key !== "30m") keep({ range: key }); };
  const chosen = useRef(pick);
  useEffect(() => { chosen.current = pick; });
  useEffect(() => { const pressed = (event: Event) => { const key = (event as CustomEvent<RangeKey>).detail; if (closer || key !== "30m") chosen.current(key); }; window.addEventListener(PERIOD_KEY, pressed); return () => window.removeEventListener(PERIOD_KEY, pressed); }, [closer]);
  const beside = (name: string, icon: typeof ArrowLeft01Icon, address: RangeAddress | null) => <Button variant="secondary" size="sm" iconOnly aria-label={name} disabled={!address} onClick={() => address && set({ ...address }, { series: true })}><Icon icon={icon} /></Button>;
  return <>
    {stars.length > 0 && <div className={styles.stars} role="group" aria-label="Periods with a star">{RANGE_OPTIONS.filter(({ key }) => stars.includes(key)).map(({ key, label }) => <Button key={key} variant="ghost" size="sm" aria-label={label} aria-pressed={key === value} onClick={() => pick(key)}>{label.replace(/^Last (?=\d)/, "")}</Button>)}</div>}
    <div className={ui.period} role="group" aria-label="Period">{beside("Earlier period", ArrowLeft01Icon, earlier)}<Popover open={open} onOpenChange={next => { setOpen(next); if (next) setDates({ from, to }); }}>
    <PopoverTrigger asChild><Button variant="secondary" size="sm" aria-label={`Period: ${label}`} className={pending ? ui.pending : undefined}><Icon icon={Calendar03Icon} />{label}</Button></PopoverTrigger>
    <Panel align="end" aria-label="Choose a period">
      <div className={pop}>
        <Periods value={value} closer={closer} onPick={pick} />
        <hr className={ui.divider} />
        <form className={ui.form} onSubmit={event => { event.preventDefault(); setOpen(false); set({ range: "custom", from: dates.from, to: dates.to }); }}>
          <div className={ui.dates}>
            <label>From<input type="date" required min={EARLIEST} max={dates.to || today} value={dates.from} onChange={event => setDates({ ...dates, from: event.target.value })} /></label>
            <label>To<input type="date" required min={dates.from || EARLIEST} max={today} value={dates.to} onChange={event => setDates({ ...dates, to: event.target.value })} /></label>
          </div>
          <Button type="submit" variant="secondary" size="sm">Show these dates</Button>
        </form>
        {value !== "all" && <><hr className={ui.divider} /><Select label="Compare with" value={versus} onValueChange={next => { const other = next === "before" ? null : next as "year" | "none"; set({ versus: other }); keep({ versus: other }); }} options={Object.entries(VERSUS).map(([key, name]) => ({ value: key, label: name }))} />{against && <p className={ui.hint}>{against}</p>}</>}
      </div>
    </Panel>
    </Popover>{beside("Later period", ArrowRight01Icon, later)}</div>
    <Refresh now={now} />
  </>;
}

interface Choice { name: string; label: string; options: { value: string; label: string }[]; value: string; fallback: string; /** Where it is kept for the next time: as what a table is split by, as its order, or as the event that is counted. */ keep?: { tabs: string } | { sorts: string } | "goal"; /** Other settings that end with a choice here. */ clears?: string[] }
/** What is kept has to stand in the address even when it is the usual, or the page would go by what was chosen the last time. */
function useChoice({ name, fallback, keep: place, clears = [] }: Pick<Choice, "name" | "fallback" | "keep" | "clears">) {
  const { set } = useQuery(), keep = useKeep();
  return (next: string) => {
    const usual = next === fallback;
    // Which rows are ticked says nothing any more when there are other rows.
    set({ ...Object.fromEntries(clears.map(other => [other, null])), [name]: usual && !place ? null : next, p: null, ...(name === "by" ? { line: null } : {}) });
    if (place === "goal") keep({ goal: usual ? null : next }); else if (place) for (const [kind, table] of Object.entries(place)) keep({ [kind]: { [table]: usual ? null : next } });
  };
}
export function QueryTabs({ label, options, value, ...choice }: Choice) { return <SegmentedControl label={label} options={options} value={value} onValueChange={useChoice(choice)} />; }
export function QuerySelect({ label, options, value, ...choice }: Choice) { return <Select label={label} options={options} value={value} onValueChange={useChoice(choice)} />; }
