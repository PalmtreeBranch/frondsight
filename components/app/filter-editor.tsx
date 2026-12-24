"use client";
import { ArrowLeft01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { SearchField } from "@/components/arc/search-field/search-field";
import { Select } from "@/components/arc/select/select";
import { count, several } from "@/lib/format.ts";
import { choiceLabel, filterWords, flagOf, loose } from "@/lib/labels.ts";
import type { PlacesTold } from "@/lib/places/told.ts";
import { cleanValue, FILTER_KEYS, filterLabel, filterName, GROUPS, groupOf, MOST_FILTERS, MOST_VALUES, NONE, propOf, TESTS, testsFor, testsOf, TOO_MANY, whyNot, type FilterKey, type FilterTest, type Group, type Subject, type Test } from "@/lib/query/filters.ts";
import { meaning } from "@/lib/query/meaning.ts";
import { READY, type Ready } from "@/lib/query/ready.ts";
import type { Choice, Choices } from "@/lib/query/values.ts";
import type { Segment } from "@/lib/segments.ts";
import { useTitles } from "./event-titles";
import styles from "./filter-bar.module.css";
import { ui } from "./ui";
import type { Changes } from "./use-query.ts";

/** What a page says about itself, made by `narrowed()` in lib/page.ts. */
export interface Bar { siteId: string; /** What the page is made of, which decides what it can be asked. */ subject: Subject; /** What the site calls an account. */ noun: string; /** Whether whoever looks may see customers. */ accounts: boolean; /** Other names for some of the fields. */ called?: Partial<Record<string, string>>; /** What has to be said of the places that the page is narrowed to. */ places?: PlacesTold | null; /** The segments of the site. */ segments?: Pick<Segment, "id" | "name">[]; /** The one that the page is narrowed to. */ segment?: Segment | null; /** Whether whoever looks may change segments. */ manage?: boolean }

/** What the first step of the menu offers besides the fields. */
interface Offer { props: string[]; ready: string[] }
/** What is offered stays for a minute, so a menu that opens again is there at once. The server keeps for longer what takes it long. */
const FRESH = 60_000, SHOWN = 100, lists = new Map<string, { at: number; work: Promise<unknown> }>();
function ask<T>({ siteId, accounts }: Bar, by: string): Promise<T> {
  const id = `${siteId} ${accounts} ${by}`, there = lists.get(id);
  if (there && Date.now() - there.at < FRESH) return there.work as Promise<T>;
  const work = fetch(`/api/app/${siteId}/values${by ? `?by=${encodeURIComponent(by)}` : ""}`).then(answer => { if (!answer.ok) throw new Error(); return answer.json(); });
  lists.set(id, { at: Date.now(), work }); work.catch(() => lists.delete(id));
  return work as Promise<T>;
}
/** Asked while the pointer is still on its way, so that the menu does not grow under it. */
export const askAhead = (bar: Bar) => { ask<Offer>(bar, "").catch(() => {}); };
function useOffered<T>(bar: Bar, by: string | null): { data?: T; failed: boolean; again: () => void } {
  const [state, setState] = useState<{ of: string; data?: T; failed: boolean }>({ of: "", failed: false }), [turn, setTurn] = useState(0), of = `${bar.siteId} ${by}`;
  useEffect(() => {
    if (by === null) return;
    let gone = false;
    ask<T>(bar, by).then(data => { if (!gone) setState({ of, data, failed: false }); }, () => { if (!gone) setState({ of, failed: true }); });
    return () => { gone = true; };
  }, [of, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...(state.of === of ? state : { failed: false }), again: () => { setState({ of: "", failed: false }); setTurn(turn + 1); } };
}

/** Whose file places are out of, and that they are a guess. It stands wherever a filter names one, because the licence of the file ends on a page without the link. */
export const Places = ({ told }: { told?: PlacesTold | null }) => (told ? <p className={ui.hint}>{told.sure && <span title={told.sure}>Regions and cities are estimated from the network of a visitor.</span>}{told.credits.map(({ text, href }) => <Fragment key={href}> <a className={ui.link} href={href} target="_blank" rel="noreferrer">{text}</a></Fragment>)}</p> : null);

/** On a phone the keyboard would cover the list, so there nobody is made to type. */
export const byTouch = () => window.matchMedia("(pointer: coarse)").matches;
const useFirst = (field: RefObject<HTMLInputElement | null>) => useEffect(() => { if (!byTouch()) field.current?.focus(); }, [field]);
/** `part` has been through `loose` already. */
const includes = (text: string, part: string) => loose(text).includes(part);

interface Option { id: string; label: string; /** Said beside it, such as a number. */ side?: ReactNode; /** Said to somebody who cannot see where the number stands. */ said?: string; hint?: string; flag?: string; on?: boolean }
interface Offered { name?: string; options: Option[]; empty?: ReactNode; /** Beside each other instead of below. One that is on goes with another press. */ short?: boolean; /** What stands below it. */ note?: ReactNode }
/**
 * A list to choose from with the keyboard alone: the text field keeps the focus, the arrows walk through the list, and Enter
 * takes the line they stand on. `groups` have a heading each.
 */
function Choose({ label, text, onText, groups, many, onPick, onEnter, busy, children }: { label: string; text: string; onText: (text: string) => void; groups: Offered[]; many?: boolean; onPick: (id: string) => void; /** Enter while no line is marked. */ onEnter?: () => void; busy?: boolean; children?: ReactNode }) {
  const own = useId(), field = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), all = groups.flatMap(group => group.options), [at, setAt] = useState<{ index: number; text: string; on: boolean }>({ index: -1, text: "", on: false });
  // Whoever types means the first match. Whoever does not has marked nothing yet, so Enter goes on instead of adding the first line.
  const marked = at.text === text ? (at.on ? Math.min(at.index, all.length - 1) : -1) : text.trim() ? 0 : -1, option = all[marked];
  useFirst(field);
  useEffect(() => { box.current?.querySelector('[data-at="true"]')?.scrollIntoView({ block: "nearest" }); }, [marked, text]);
  // After a line was added, the arrows go on from it, unless the list is another one by then.
  const pick = (id: string, index: number) => { setAt({ index: text ? -1 : index, text: "", on: false }); onPick(id); };
  const move = (by: number) => { if (all.length) setAt({ index: marked >= 0 ? (marked + by + all.length) % all.length : by < 0 ? all.length - 1 : Math.min(at.text === text ? at.index + 1 : 0, all.length - 1), text, on: true }); };
  const key = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); }
    else if (event.key === "Enter") { event.preventDefault(); if (option && !event.ctrlKey && !event.metaKey) pick(option.id, marked); else onEnter?.(); }
  };
  let line = -1;
  return <>
    <SearchField ref={field} label={label} value={text} onValueChange={onText} onKeyDown={key} role="combobox" aria-expanded="true" aria-controls={`${own}-list`} aria-autocomplete="list" aria-activedescendant={option ? `${own}-${marked}` : undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={300} />
    {(all.length > 0 || groups.some(group => group.empty)) && <div ref={box} id={`${own}-list`} role="listbox" aria-label={label} aria-multiselectable={many || undefined} aria-busy={busy} data-long={all.length > 3 || undefined} className={styles.list}>
      {groups.map((group, i) => (group.options.length || group.empty ? <div key={group.name ?? i} role="group" aria-label={group.name} className={group.short ? styles.short : styles.group}>
        {group.name && <p className={styles.groupName} aria-hidden="true">{group.name}</p>}
        {group.options.map(item => { line += 1; const mine = line; return <div key={item.id} id={`${own}-${mine}`} role="option" aria-selected={many || group.short ? !!item.on : mine === marked} aria-label={[item.label, item.said, item.hint].filter(Boolean).join(", ")} data-at={mine === marked} data-on={item.on || undefined} className={styles.option} title={item.label}
          onPointerDown={event => { if (event.pointerType === "mouse") event.preventDefault(); }} onClick={() => pick(item.id, mine)}>
          {many && <span className={styles.tick} aria-hidden="true">{item.on && <Icon icon={Tick02Icon} size={14} />}</span>}
          {group.short && item.on && <Icon icon={Tick02Icon} size={14} />}
          <span className={styles.name}>{item.flag && <span aria-hidden="true">{item.flag} </span>}{item.label}{item.hint && <small>{item.hint}</small>}</span>
          {item.side !== undefined && <span className={styles.side} aria-hidden="true">{item.side}</span>}
        </div>; })}
        {!group.options.length && <p className={ui.hint}>{group.empty}</p>}
        {group.note && <p className={ui.hint}>{group.note}</p>}
      </div> : null))}
    </div>}
    {children}
  </>;
}

const nameOf = (bar: Bar, key: FilterKey) => bar.called?.[key] ?? filterLabel(key, bar.noun);
const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** So many segments stand in the menu before somebody types. */
const FIRST = 8;
const NO_SEGMENTS: Pick<Segment, "id" | "name">[] = [];
/** Whether the page is narrowed to exactly this. */
const isOn = ({ filters }: Ready, tests: FilterTest[]) => testsOf(filters).every(({ name, values }) => { const mine = tests.find(test => test.name === name)?.values; return mine?.length === values.length && values.every(value => mine.includes(value)); });

/** The first step: what to filter by. What this page cannot follow is not offered, and said below. Above the fields stands what one press does: a filter that is ready, or a segment. */
function Fields({ bar, tests, segment, onPick, onApply, onManage }: { bar: Bar; tests: FilterTest[]; /** The id of the one that is chosen. */ segment: string | null; onPick: (key: FilterKey) => void; onApply: (changes: Changes) => void; onManage?: () => void }) {
  const titles = useTitles(), [text, setText] = useState(""), wanted = loose(text), offer = useOffered<Offer>(bar, ""), names = offer.data?.props ?? [], full = tests.length >= MOST_FILTERS, all = bar.segments ?? NO_SEGMENTS;
  const every: FilterKey[] = full ? [] : [...FILTER_KEYS, ...names.map(name => `account:${name}` as FilterKey)].filter(key => !wanted || includes(nameOf(bar, key), wanted) || includes(GROUPS[groupOf(key)], wanted) || includes(key, wanted));
  const reasons = new Map<string, string[]>();
  for (const key of every) { const why = whyNot(bar.subject, { key, test: "is" }); if (why) reasons.set(why, [...(reasons.get(why) ?? []), nameOf(bar, key)]); }
  const options = (group: Group): Option[] => every.filter(key => groupOf(key) === group && !whyNot(bar.subject, { key, test: "is" })).map(key => {
    const said = tests.filter(test => test.key === key).map(test => `${test.test === "is" ? "" : `${TESTS[test.test].replace("is ", "")} `}${filterWords(test, undefined, undefined, false, titles).value}`).join(", ") || undefined;
    return { id: key, label: nameOf(bar, key), side: said, said };
  });
  const fits = READY.filter(item => offer.data?.ready.includes(item.id) && testsOf(item.filters).every(test => !whyNot(bar.subject, test) && (!full || tests.some(({ name }) => name === test.name)))), called = all.filter(({ name }) => includes(name, wanted)), shown = wanted ? called : called.filter(({ id }, at) => at < FIRST || id === segment);
  const quick: Offered[] = [
    { name: "Ready filters", short: true, options: fits.filter(({ label }) => includes(label, wanted)).map(item => ({ id: `ready ${item.id}`, label: item.label, on: isOn(item, tests), said: isOn(item, tests) ? "on" : undefined })), empty: offer.data || offer.failed || wanted ? undefined : "Loading…" },
    { name: "Segments", short: true, options: shown.map(({ id, name }) => ({ id: `segment ${id}`, label: name, on: id === segment, said: id === segment ? "on" : undefined })), note: called.length > shown.length ? `And ${count(called.length - shown.length)} more. Type to find them.` : undefined },
  ];
  const groups: Offered[] = (Object.keys(GROUPS) as Group[]).filter(group => !full && (group !== "account" || bar.accounts)).map(group => ({ name: GROUPS[group], options: options(group),
    empty: group !== "account" || wanted ? undefined : offer.failed ? "The properties of your accounts could not be read. Close this and try again." : !offer.data ? "Loading…" : "Send properties of accounts, such as a plan, and they can be chosen here." }));
  const pick = (id: string) => {
    const [kind, which] = id.split(" "), ready = kind === "ready" && READY.find(item => item.id === which);
    if (ready) { const off = isOn(ready, tests); onApply({ ...Object.fromEntries(testsOf(ready.filters).map(({ name, values }) => [name, off ? null : values])), p: null, after: null }); }
    else if (kind === "segment") onApply({ segment: which === segment ? null : which, change: null, p: null, after: null });
    else onPick(id as FilterKey);
  };
  return <Choose label="Filter by" text={text} onText={setText} groups={[...quick, ...groups]} onPick={pick}>
    {!reasons.size && !full && ![...quick, ...groups].some(group => group.options.length) && <p className={ui.hint}>Nothing here is called that.</p>}
    {[...reasons].map(([why, unfit]) => <p key={why} className={ui.hint}>Not on this page: {list.format(unfit)}. {why}</p>)}
    {full && <p className={ui.hint}>{TOO_MANY}</p>}
    {onManage && all.length > 0 && <div><Button type="button" variant="ghost" size="sm" onClick={onManage}>Manage segments</Button></div>}
  </Choose>;
}

/** What the numbers beside the values count. */
const COUNTED = (key: FilterKey): { one: string; note: string } => (key === "page" ? { one: "view", note: "How often each was viewed, among the latest 50,000 views." } : key === "event" || key === "reached" ? { one: "time", note: "How often each happened in 90 days." } : propOf(key) !== null ? { one: "account", note: "How many accounts have each." } : { one: "visit", note: "How many of the latest 50,000 visits had each." });
const ABOUT: Partial<Record<string, string>> = {
  visits: "Only people who signed in or agreed. Everybody else is new every day, so their visits cannot be counted.",
  reached: "Whoever ever did it, on any day.", event: "During the visit itself. For any other day, choose “Reached on any day”.",
};
const BELOW = "/blog/* is /blog and every page below it.";
/** A country is compared by its two letters and a device by one of three words, so a part of those means nothing. */
const offered = (key: FilterKey) => testsFor(key).filter(test => !((key === "country" || key === "device") && (test === "has" || test === "hasnt")));
const partly = (test: Test) => test === "has" || test === "hasnt", single = (test: Test) => test === "least" || test === "most";
/** The name of a place without where it lies, for a filter that looks into the name. */
const bare = (key: FilterKey, value: string) => (key === "region" || key === "city" ? value.slice(value.lastIndexOf(":") + 1) : value);
/** Of a country and of a device the list names all there are. Any other word would be a filter that finds nobody. */
const typeable = (key: FilterKey) => key !== "country" && key !== "device";
/** The value that somebody typed instead of choosing one. */
export const asTyped = (key: FilterKey, test: Test, text: string) => (text && (typeable(key) || partly(test)) ? cleanValue({ key, test }, text) : undefined);
const TIMES = Array.from({ length: 10 }, (_, n) => ({ value: String(n + 1), count: null }));

/** The second step: how to compare, and with what. */
function Values({ bar, start, tests: there, chip, onBack, onApply }: { bar: Bar; start: Pick<FilterTest, "key" | "test" | "values">; /** What the page is narrowed to. */ tests: FilterTest[]; /** One filter is changed here. Otherwise every way to compare is a filter of its own. */ chip: boolean; onBack?: () => void; onApply: (test: Test, values: string[]) => void }) {
  const { key } = start, titles = useTitles(), [test, setTest] = useState(start.test), [given, setGiven] = useState(start.values), [picked, setPicked] = useState(start.values), [top, setTop] = useState(start.values), [text, setText] = useState(""), [full, setFull] = useState(false);
  const { data, failed, again } = useOffered<Choices & { places?: PlacesTold | null }>(bar, key === "visits" ? null : key), offer = key === "visits" ? { rows: TIMES, more: true } : data, part = partly(test), wanted = text.trim(), low = loose(wanted);
  const labelOf = (value: string) => (part ? `“${value}”` : key === "visits" ? several(Number(value), "visit") : choiceLabel(key, value, titles)), counted = COUNTED(key), typed = asTyped(key, test, wanted);
  const tests = offered(key).filter(item => !whyNot(bar.subject, { key, test: item }) || item === start.test), barred = offered(key).map(item => whyNot(bar.subject, { key, test: item })).find(Boolean);

  const change = (next: Test) => {
    let values = picked;
    if (!chip && picked.join("\n") === given.join("\n")) setGiven(values = there.find(item => item.key === key && item.test === next)?.values ?? []);
    else if (partly(next) && !part) values = picked.filter(value => value !== NONE).map(value => bare(key, value));
    // A part of a name is no name, so it goes back into the field, where it finds those that contain it.
    else if (!partly(next) && part) { setText(picked[0] ?? ""); values = []; }
    if (single(next)) values = values.slice(0, 1);
    setTest(next); setPicked(values); setTop(values);
  };
  const toggle = (value: string) => {
    if (picked.includes(value)) return setPicked(picked.filter(item => item !== value));
    if (single(test)) { setPicked([value]); if (!offer?.rows.some(row => row.value === value)) setTop([value]); setText(""); return; }
    if (picked.length >= MOST_VALUES) return setFull(true);
    setPicked([...picked, value]); setText("");
    if (!top.includes(value) && !offer?.rows.some(row => row.value === value)) setTop([value, ...top]);
  };
  const hits = (part ? [] : offer?.rows ?? []).filter(row => !top.includes(row.value) && (!low || includes(labelOf(row.value), low) || includes(row.value, low)));
  if (low) { const near = (row: Choice) => { const names = [loose(labelOf(row.value)), loose(row.value)]; return names.includes(low) ? 0 : names.some(name => name.startsWith(low)) ? 1 : 2; }; hits.sort((a, b) => near(a) - near(b)); }
  const known = new Map((offer?.rows ?? []).map(row => [row.value, row.count])), above = top.filter(value => !low || includes(labelOf(value), low) || includes(value, low)), shown = [...above.map(value => ({ value, count: part ? null : known.get(value) ?? null })), ...hits.slice(0, SHOWN)];
  // Without the list, or with more in it than it holds, whatever is typed can be meant as it stands.
  const same = (value: string) => value === typed || (value.toLowerCase() === typed?.toLowerCase() && !offer?.more), free = typed !== undefined && !shown.some(row => same(row.value));
  const option = ({ value, count: number }: Choice): Option => ({ id: value, label: labelOf(value), flag: flagOf(key, value), on: picked.includes(value), hint: key === "reached" ? meaning(value)?.hint : undefined, side: number === null || !number ? undefined : count(number), said: number ? several(number, counted.one) : undefined });
  const options = shown.map(option), own: Option[] = free ? [{ id: typed!, label: labelOf(typed!), on: picked.includes(typed!), hint: part ? undefined : key === "visits" ? undefined : (key === "region" || key === "city") && !typed!.includes(":") ? "Every place called that" : typed === wanted ? "As typed" : undefined }] : [];
  // For "contains", what is typed counts without being added first.
  const values = part && typed !== undefined && !picked.includes(typed) ? [...picked, typed] : picked, near = part ? values.length ? (offer?.rows ?? []).filter(row => row.value !== NONE && values.some(value => (key === "event" ? row.value : bare(key, row.value)).toLowerCase().includes(value.toLowerCase()))) : [] : [];
  const apply = () => { if (values.length || given.length) onApply(test, values.slice(0, MOST_VALUES)); };
  return <form className={styles.menu} onSubmit={event => { event.preventDefault(); apply(); }}>
    <div className={styles.step}>{onBack && <Button type="button" variant="ghost" size="sm" iconOnly aria-label="Back to all fields" onClick={onBack}><Icon icon={ArrowLeft01Icon} /></Button>}<p className={ui.legend}>{nameOf(bar, key)}</p></div>
    {ABOUT[key] && <p className={ui.hint}>{ABOUT[key]}</p>}
    <Select label="Compare" value={test} onValueChange={value => change(value as Test)} options={tests.map(item => ({ value: item, label: key === "reached" ? (item === "not" ? "never reached" : "reached") : TESTS[item] }))} />
    <Choose label={part ? "Part of the name" : key === "visits" ? "How many" : "Find a value"} text={text} onText={next => { setText(next); setFull(false); }} many busy={!offer && !failed} onPick={toggle} onEnter={apply}
      groups={[{ options: part || (low && !options.length) ? [...own, ...options] : [...options, ...own], empty: part ? undefined : failed ? <>The values could not be read. {typeable(key) && "Type the whole value, or "}<button type="button" className={styles.again} onClick={again}>{typeable(key) ? "try again" : "Try again"}</button>.</> : !offer ? "Loading values…" : low ? "Nothing here is called that." : "Nothing was recorded yet." }]}>
      {full && <p className={ui.hint} role="status">Fifty values are the most.</p>}
      {part ? near.length > 0 && <p className={ui.hint}>Finds {list.format([...near.slice(0, 3).map(row => choiceLabel(key, row.value, titles)), ...(near.length > 3 ? [`${count(near.length - 3)} more`] : [])])}.</p>
        : <>{hits.length > SHOWN && <p className={ui.hint}>And {count(hits.length - SHOWN)} more. Type to find them.</p>}
          {!!offer?.rows.some(row => row.count) && <p className={ui.hint}>{counted.note}{typeable(key) && " Not there? Type the whole value."}</p>}</>}
      {(key === "page" || key === "entry" || key === "exit") && !part && <p className={ui.hint}>{BELOW}</p>}
      {barred && <p className={ui.hint}>{barred}</p>}
      <Places told={data?.places} />
    </Choose>
    <div className={styles.foot}><Button type="submit" size="sm" disabled={!values.length && !given.length}>{!values.length && given.length ? "Take this filter away" : "Apply"}</Button></div>
  </form>;
}

/** What changes in the address when a filter gets these values. A chip that is made to ask the same as another one joins it. */
export function applied(tests: FilterTest[], chip: FilterTest | null, key: FilterKey, test: Test, values: string[]): { changes: Changes; name: string | null } {
  const name = filterName(key, test), other = chip && chip.name !== name ? tests.find(item => item.name === name) : undefined, joined = other && values.length && !single(test) ? [...new Set([...other.values, ...values])].slice(0, MOST_VALUES) : values;
  return { changes: { ...(chip ? { [chip.name]: null } : {}), ...(joined.length || !other ? { [name]: joined } : {}), p: null, after: null }, name: joined.length ? name : null };
}

/** The menu behind "Filter" and behind each chip. Without `start`, the filter of a chip, it asks first for the field: `step` is the one that was chosen. */
export function FilterEditor({ bar, search, start, step, onStep, onApply, onManage }: { bar: Bar; search: URLSearchParams; start: FilterTest | null; step: FilterKey | null; onStep: (key: FilterKey | null) => void; onApply: (changes: Changes, name: string | null) => void; /** Opens the list of segments, for whoever may change them. */ onManage?: () => void }) {
  const tests = testsOf(search), key = start?.key ?? step;
  if (!key) return <div className={styles.menu}><Fields bar={bar} tests={tests} segment={search.get("segment")} onPick={onStep} onApply={changes => onApply(changes, null)} onManage={bar.manage ? onManage : undefined} /></div>;
  const mine = start ?? tests.find(item => item.key === key && !whyNot(bar.subject, item)) ?? { key, test: testsFor(key)[0], values: [] as string[] };
  return <Values key={key} bar={bar} start={mine} tests={tests} chip={!!start} onBack={start ? undefined : () => onStep(null)} onApply={(test, values) => { const { changes, name } = applied(tests, start, key, test, values); onApply(changes, name); }} />;
}
