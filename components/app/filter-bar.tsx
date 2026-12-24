"use client";
import { Cancel01Icon, FilterIcon, HelpCircleIcon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { filterWords } from "@/lib/labels.ts";
import { filterLabel, filtersFor, testsOf, together, type FilterKey, type FilterTest, type Said } from "@/lib/query/filters.ts";
import type { Segment } from "@/lib/segments.ts";
import { useTitles } from "./event-titles";
import styles from "./filter-bar.module.css";
import { askAhead, byTouch, FilterEditor, Places, type Bar } from "./filter-editor";
import { Panel, pop } from "./panel";
import { ChangeSegment, filtersIn, SaveSegment, SegmentsDialog } from "./segments";
import { cx, ui } from "./ui";
import { changed, useQuery, type Changes } from "./use-query.ts";

export type { Bar } from "./filter-editor";
/** Where the filters stand and how they change. A page that needs no answer from the server for that brings its own. */
export interface Address { search: URLSearchParams; set: (changes: Changes) => void; pending?: boolean }
/** Something a page is narrowed to that is no filter of the reports, such as one visitor. */
export interface More { key: string; name: string; value: string }
const BUTTON = "filter-button", list = new Intl.ListFormat("en-GB", { type: "conjunction" });
const without = (tests: FilterTest[]): Changes => ({ ...Object.fromEntries(tests.map(({ name }) => [name, null])), p: null, after: null });

/** What stood on top of a segment while its own filters are changed, by the id of the segment. It comes back afterwards. */
const aside = new Map<string, Changes>();
/** What a segment is called that was saved here a moment ago, until the page that knows it is there. */
const fresh = new Map<string, string>();
/** The address in which the filters of a segment are changed: they are the filters of the page then, and `change` says whose. */
const toChange = (segment: Segment, tests: FilterTest[]): Changes => { aside.set(segment.id, filtersIn(tests)); return { ...without(tests), segment: null, ...segment.filters, change: segment.id }; };

/** The panel around the menu, which Escape leaves one step at a time. */
function MenuPanel({ label, step, onBack, align, children }: { label: string; step: boolean; onBack: () => void; align: "start" | "end"; children: React.ReactNode }) {
  return <Panel align={align} aria-label={label} className={styles.panel} onOpenAutoFocus={event => { event.preventDefault(); if (byTouch()) (event.currentTarget as HTMLElement).focus(); }} onEscapeKeyDown={event => { if (step) { event.preventDefault(); onBack(); } }}>{children}</Panel>;
}

const typing = (at: EventTarget | null) => at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));
/**
 * The way to a filter, which stands beside the period. Every report has it, with <FilterBar> below the title:
 *
 *   const { filters, bar } = await narrowed(site, member, query, "money");
 *   <Page title="Revenue" actions={<><FilterButton {...bar} /><RangePicker ... /></>}><FilterBar {...bar} />
 */
export function FilterButton({ address, ...bar }: Bar & { address?: Address }) {
  const own = useQuery(), { search, set } = address ?? own, [open, setOpen] = useState(false), [step, setStep] = useState<FilterKey | null>(null), [managing, setManaging] = useState(false), ahead = () => askAhead(bar);
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "f" || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.defaultPrevented || typing(event.target) || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault(); setStep(null); setOpen(true);
    };
    document.addEventListener("keydown", pressed);
    return () => document.removeEventListener("keydown", pressed);
  }, []);
  return <><Popover open={open} onOpenChange={next => { setOpen(next); if (next) setStep(null); }}>
    <PopoverTrigger asChild><Button id={BUTTON} variant="secondary" size="sm" aria-keyshortcuts="F" title="Filter this page. Shortcut: F" onPointerEnter={ahead} onFocus={ahead}><Icon icon={FilterIcon} />Filter</Button></PopoverTrigger>
    <MenuPanel label="Filter this page" align="end" step={step !== null} onBack={() => setStep(null)}><FilterEditor bar={bar} search={search} start={null} step={step} onStep={setStep} onApply={changes => { setOpen(false); set(changes); }} onManage={() => { setOpen(false); setManaging(true); }} /></MenuPanel>
  </Popover>
    {managing && <SegmentsDialog bar={bar} focus={BUTTON} onClose={() => setManaging(false)} onChange={segment => { setManaging(false); set(toChange(segment, testsOf(search))); }} />}
  </>;
}

/** What the page is narrowed to, in words. A click changes a filter and the cross takes it away. One that the page cannot follow is struck through, and the reason stands below. */
export function FilterBar({ address, more = [], besides = [], never, ...bar }: Bar & { address?: Address; more?: More[]; /** What this page cannot follow for a reason of its own, which it says itself. */ besides?: Said[]; /** Why this page follows no filter at all. They stay in the address, for the next page. */ never?: string }) {
  const own = useQuery(), { search, set, pending } = address ?? own, tests = testsOf(search), root = useRef<HTMLDivElement>(null), next = useRef<{ chip?: string; place?: number } | null>(null);
  const asked = search.get("segment"), called = asked && pending ? fresh.get(asked) : undefined, named = (asked && bar.segments?.find(({ id }) => id === asked)) || (asked && called ? { id: asked, name: called } : undefined), segment = named && bar.segment?.id === named.id ? bar.segment : null, parts = segment ? testsOf(segment.filters) : [], changing = bar.manage ? bar.segments?.find(({ id }) => id === search.get("change")) : undefined, lost = useLost(!!asked && !!bar.segments && !named && !pending, search);
  const { left, part } = never ? { left: [...tests, ...parts.map(test => ({ ...test, name: `~${test.name}` as const, segment: true as const }))].map(({ name, key, segment }) => ({ name, key, segment, why: never })), part: [] } : filtersFor(bar.subject, bar, search, segment?.filters);
  const why = new Map([...besides, ...left].map(item => [item.name, item.why])), nameOf = (key: FilterKey) => bar.called?.[key] ?? filterLabel(key, bar.noun), taken = [...more.map(item => item.key), ...(named ? ["segment"] : []), ...tests.map(item => item.name)];
  // Whoever works with the keyboard goes on at the filter that was changed, or at the one after what was taken away.
  useEffect(() => {
    const goal = next.current; if (!goal) return; next.current = null;
    const chips = [...(root.current?.querySelectorAll<HTMLElement>("[data-chip]") ?? [])], at = goal.chip === undefined ? undefined : chips.find(chip => chip.dataset.chip === goal.chip), beside = goal.place === undefined ? undefined : chips[Math.min(goal.place, chips.length - 1)];
    (at?.querySelector<HTMLElement>("button") ?? beside?.querySelector<HTMLElement>("button:last-of-type") ?? document.getElementById(BUTTON))?.focus();
  });
  if (!taken.length && !changing && !lost) return null;
  const away = (name: string) => { next.current = { place: taken.indexOf(name) }; set({ [name]: null, p: null, after: null }); };
  const clear = () => { next.current = {}; set(Object.fromEntries([...taken, "change", "p", "after"].map(name => [name, null]))); };
  const go = (changes: Changes, chip: string) => { next.current = { chip }; set(changes); }, change = (chosen: Segment) => go(toChange(chosen, tests), testsOf(chosen.filters)[0]?.name ?? ""), open = segment && together(segment.filters, filtersIn(tests), nameOf).filters;
  const reasons = [...new Set(left.map(item => item.why))].map(reason => ({ reason, names: [...new Set(left.filter(item => item.why === reason).map(item => `“${nameOf(item.key)}”${item.segment ? " of the segment" : ""}`))] }));
  return <div ref={root} className={cx(styles.bar, pending && ui.pending)} role="group" aria-label="Filters" data-ahead="">
    {lost && <p className={ui.hint} role="status">This segment was deleted. {taken.length ? "Your other filters still count." : "You see everything."}</p>}
    {changing && <ChangeSegment bar={bar} tests={tests} segment={changing} onDone={() => { const back = aside.get(changing.id) ?? {}; aside.delete(changing.id); go({ ...without(tests), ...back, change: null, segment: changing.id }, "segment"); }} />}
    <div className={ui.row}>
      {more.map(item => <span key={item.key} data-chip={item.key} className={styles.chip}><span className={styles.words}><Words name={item.name} value={item.value} /></span><Away what={`${item.name} ${item.value}`} onClick={() => away(item.key)} /></span>)}
      {named && <SegmentChip bar={bar} name={named.name} parts={segment && parts.map(test => ({ test, why: why.get(`~${test.name}`) }))} why={never} onAway={() => away("segment")} onChange={segment && (() => change(segment))} onOpen={open && (() => go({ ...without(tests), segment: null, ...open }, testsOf(open)[0]?.name ?? ""))} />}
      {tests.map(item => <Chip key={item.name} bar={bar} item={item} search={search} why={why.get(item.name)} onAway={() => away(item.name)} onChange={(changes, name) => { next.current = name ? { chip: name } : { place: taken.indexOf(item.name) }; set(changes); }} />)}
      {!never && taken.length > 0 && <Meaning />}
      {bar.manage && !never && tests.length > 0 && <SaveSegment key={`${asked} ${tests.map(({ name, values }) => `${name} ${values}`)}`} bar={bar} tests={tests} on={named} label={changing ? "Save as a new one" : undefined} onSaved={(id, name) => { fresh.set(id, name); if (changing) aside.delete(changing.id); go({ ...without(tests), change: null, segment: id }, "segment"); }} />}
      {taken.length > 1 && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
    </div>
    {reasons.map(({ reason, names }) => <p key={reason} className={ui.hint}>{list.format(names)} {names.length > 1 ? "are" : "is"} not used here. {reason}</p>)}
    {[...new Set(part.map(item => item.why))].map(note => <p key={note} className={ui.hint}>{note}</p>)}
    {!never && <Places told={bar.places} />}
  </div>;
}

/** An address can name a segment that somebody has deleted since. The page shows everybody then, so the name goes out of the address, and this stays true until something else is asked for. */
function useLost(gone: boolean, search: URLSearchParams): boolean {
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    if (!gone) return;
    // While a page wakes up, the router does not listen yet and would write the old address again.
    const timer = setTimeout(() => { const { pathname, search: there } = window.location, next = changed(there, { segment: null }).toString(); window.history.replaceState(null, "", next ? `${pathname}?${next}` : pathname); setAt(next); });
    return () => clearTimeout(timer);
  }, [gone]);
  return gone || at === search.toString();
}

const Words = ({ name, value }: { name: string; value: string }) => <span className={styles.text}><i>{name}</i> <span>{value}</span></span>;
const Away = ({ what, onClick }: { what: string; onClick: () => void }) => <button type="button" className={styles.away} aria-label={`Take away: ${what}`} onClick={onClick}><Icon icon={Cancel01Icon} size={14} /></button>;

function Chip({ bar, item, search, why, onAway, onChange }: { bar: Bar; item: FilterTest; search: URLSearchParams; why?: string; onAway: () => void; onChange: (changes: Changes, name: string | null) => void }) {
  const [open, setOpen] = useState(false), titles = useTitles(), { name, value } = filterWords(item, bar.noun, bar.called?.[item.key], false, titles), whole = filterWords(item, bar.noun, bar.called?.[item.key], true, titles).value;
  return <span data-chip={item.name} data-left={why ? "" : undefined} className={styles.chip}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" className={styles.words} title={why ?? `${name} ${whole}`} aria-label={`${name} ${whole}. ${why ? `Not used here: ${why} ` : ""}Change this filter`}><Words name={name} value={value} /></button></PopoverTrigger>
      <MenuPanel label={`Change: ${name}`} align="start" step={false} onBack={() => {}}><FilterEditor bar={bar} search={search} start={item} step={null} onStep={() => {}} onApply={(changes, next) => { setOpen(false); onChange(changes, next); }} /></MenuPanel>
    </Popover>
    <Away what={`${name} ${whole}`} onClick={onAway} />
  </span>;
}

/** A segment is one thing that fits or does not, so its filters stand behind its name. */
function SegmentChip({ bar, name, parts, why, onAway, onChange, onOpen }: { bar: Bar; name: string; /** Its filters, with the reason for each that this page leaves out. Null while the page is on its way. */ parts: { test: FilterTest; why?: string }[] | null; why?: string; onAway: () => void; onChange: (() => void) | null; /** Null when it and the filters on top of it do not make one set. */ onOpen: (() => void) | null }) {
  const [open, setOpen] = useState(false), titles = useTitles(), off = why ?? (parts?.length && parts.every(part => part.why) ? "This page leaves out all of its filters." : undefined), then = (act: () => void) => () => { setOpen(false); act(); };
  return <span data-chip="segment" data-segment="" data-left={off ? "" : undefined} className={styles.chip}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" className={styles.words} title={off ?? `Segment ${name}`} aria-label={`Segment ${name}. ${off ? `Not used here: ${off} ` : ""}Show its filters`}><Words name="Segment" value={name} /></button></PopoverTrigger>
      <Panel align="start" aria-label={`Segment ${name}`}><div className={pop}>
        <p className={cx(ui.legend, ui.breakAll)}>{name}</p>
        {!parts ? <p className={ui.hint}>Loading…</p> : parts.length ? <ul className={styles.parts}>{parts.map(({ test, why }) => { const words = filterWords(test, bar.noun, bar.called?.[test.key], true, titles); return <li key={test.name} data-left={why ? "" : undefined} title={why}><i>{words.name}</i> {words.value}</li>; })}</ul> : <p className={ui.hint}>It has no filters any more, so it fits everybody.</p>}
        <div className={ui.row}>
          {bar.manage && onChange && <Button variant="secondary" size="sm" onClick={then(onChange)}>Change</Button>}
          {onOpen && !!parts?.length && <Button variant="ghost" size="sm" title="Puts its filters into the bar for you alone. The segment stays as it is." onClick={then(onOpen)}>Use as filters</Button>}
        </div>
      </div></Panel>
    </Popover>
    <Away what={`Segment ${name}`} onClick={onAway} />
  </span>;
}

/** What a filter asks, said once for all pages. */
const Meaning = () => <Popover>
  <PopoverTrigger asChild><Button variant="ghost" size="sm" iconOnly aria-label="What a filter means"><Icon icon={HelpCircleIcon} /></Button></PopoverTrigger>
  <Panel align="start" aria-label="What a filter means"><div className={pop}>
    <p>A filter asks about the visit itself.</p>
    <p className={ui.hint}>For money and new customers that is the visit that gets the credit. For accounts, retention, recurring revenue and events from a server it is the visit that brought the account. For a funnel it is the visit of the first step.</p>
    <p className={ui.hint}>“Reached on any day”, “Number of visits” and the properties of accounts ask about the person, on every page.</p>
    <p className={ui.hint}>Several values of one filter mean any of them. Several filters have to fit all at once, and so do those of a segment.</p>
  </div></Panel>
</Popover>;
