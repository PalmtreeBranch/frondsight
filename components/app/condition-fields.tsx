"use client";
import { Cancel01Icon, FilterIcon, PencilEdit02Icon } from "@hugeicons/core-free-icons";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Combobox, type ComboboxOption } from "@/components/arc/combobox/combobox";
import { Input } from "@/components/arc/input/input";
import { Icon } from "@/components/arc/lib/icons";
import { Select } from "@/components/arc/select/select";
import { count } from "@/lib/format.ts";
import { conditionLabel, eventTitle, MONEY_WORDS, type Condition, type Match, type PropFilter, type PropOp, type Titles } from "@/lib/query/conditions.ts";
import type { Known, KnownProp } from "@/lib/query/known.ts";
import { aboutMoney, meaning } from "@/lib/query/meaning.ts";
import { useTitles } from "./event-titles";
import { ui } from "./ui";
import styles from "./funnels.module.css";

const OPS: { value: PropOp; label: string }[] = [{ value: "is", label: "is" }, { value: "is_not", label: "is not" }, { value: "contains", label: "contains" }, { value: "gt", label: "is more than" }, { value: "lt", label: "is less than" }, { value: "exists", label: "is set" }, { value: "not_exists", label: "is not set" }];
/** A page that is matched in a way of its own stands in the list by itself, as it is. */
const keyOf = (value: Condition) => { const { page, event, match, host } = value; return match || host ? `c:${JSON.stringify({ page, match, host })}` : (page !== undefined ? `p:${page}` : event ? `e:${event}` : ""); };
const read = (value: string): Condition => (value.startsWith("c:") ? JSON.parse(value.slice(2)) : value.startsWith("p:") ? { page: value.slice(2) } : { event: value.slice(2) });
/** A name that starts with a slash is a page. Anything else is an event, also one that has not been recorded yet. */
const typed = (text: string): ComboboxOption => (text.startsWith("/") ? { value: `p:${text}`, label: conditionLabel({ page: text }), detail: "Not seen yet" } : { value: `e:${text}`, label: `Use the event "${text}"`, detail: "Not seen yet" });

/** Parts of the website with several pages, such as /blog/*. */
function sections(pages: string[]): string[] {
  const found = new Map<string, number>();
  for (const page of pages) { const [, first, rest] = page.split("/"); if (first && rest) found.set(`/${first}/*`, (found.get(`/${first}/*`) ?? 0) + 1); }
  return [...found].filter(([, n]) => n > 1).map(([page]) => page).slice(0, 20);
}

/** Every event and page there is, the most common first. */
export function choices(known: Known, value: Condition, titles?: Titles): ComboboxOption[] {
  const seen = (name: string) => (known.counts[name] ? count(known.counts[name]) : undefined);
  const list: ComboboxOption[] = [
    // One name for every payment, so nobody has to know what each company calls it.
    ...(known.events.some(aboutMoney) ? MONEY_WORDS.map(word => ({ value: `e:${word}`, label: eventTitle(word, titles), keywords: [word, "payment", "money"], detail: meaning(word)!.hint, group: "Payments" })) : []),
    ...known.events.filter(name => !known.events.some(aboutMoney) || !MONEY_WORDS.includes(name)).map(name => ({ value: `e:${name}`, label: eventTitle(name, titles), keywords: [name], detail: seen(name), group: "Events" })),
    ...(known.pages.length ? ["/*", ...sections(known.pages), ...known.pages.filter(page => page !== "/*")] : []).map(page => ({ value: `p:${page}`, label: conditionLabel({ page }), keywords: [page], detail: seen(page), group: "Pages" })),
  ];
  const chosen = keyOf(value);
  if (chosen && !list.some(option => option.value === chosen)) list.unshift({ value: chosen, label: conditionLabel(value, titles) || "A page", detail: value.match || value.host ? undefined : seen(value.page ?? value.event ?? "") ?? "Not seen yet" });
  return list;
}

const loaded = new Map<string, Promise<KnownProp[]>>();
/** The properties of one event, read once and only when somebody wants to filter on them. */
export function useProps(siteId: string, event: string | undefined, wanted: boolean): KnownProp[] {
  const [props, setProps] = useState<{ event?: string; list: KnownProp[] }>({ list: [] });
  useEffect(() => {
    if (!event || !wanted) return;
    const key = `${siteId} ${event}`; let current = true, asked = loaded.get(key);
    if (!asked) {
      asked = fetch(`/api/app/${siteId}/props?event=${encodeURIComponent(event)}`).then(response => { if (!response.ok) throw new Error(); return response.json(); });
      asked.catch(() => loaded.delete(key)); loaded.set(key, asked);
    }
    asked.then(list => { if (current) setProps({ event, list }); }, () => {});
    return () => { current = false; };
  }, [siteId, event, wanted]);
  return props.event === event ? props.list : [];
}

type How = Match | "starts";
const HOWS: { value: How; label: string }[] = [{ value: "is", label: "is" }, { value: "not", label: "is not" }, { value: "has", label: "contains" }, { value: "starts", label: "begins with" }, { value: "ends", label: "ends with" }];
const howOf = ({ page = "", match = "is" }: Condition): How => (match === "is" && page.endsWith("*") ? "starts" : match);
const paged = (how: How, text: string, host?: string): Condition => ({ page: how === "starts" ? `${text}*` : text, ...(how === "is" || how === "starts" ? {} : { match: how }), ...(host ? { host } : {}) });
/** The address of a page, held against the one that is written in one of five ways, and on one host only if the website has several. */
function PageFields({ value, hosts, onChange, onClose }: { value: Condition; hosts: string[]; onChange: (next: Condition) => void; onClose: () => void }) {
  const how = howOf(value), { page = "", host } = value, text = how === "starts" ? page.slice(0, -1) : page, names = [...new Set([...(host ? [host] : []), ...hosts])], several = names.length > 1 || !!host;
  return <div className={ui.filterRow}>
    <Select label="Its address" value={how} onValueChange={next => onChange(paged(next as How, text.replace(/\*$/, ""), host))} options={HOWS} />
    <div className={several ? undefined : styles.address}><Input label="Address" value={text} placeholder="/pricing" onChange={event => onChange(paged(how, event.target.value, host))} autoCapitalize="none" autoComplete="off" spellCheck={false} /></div>
    {several && <Select label="On" value={host ?? "any"} onValueChange={next => onChange(paged(how, text, next === "any" ? undefined : next))} options={[{ value: "any", label: "Any host" }, ...names.map(name => ({ value: name, label: name }))]} />}
    <Button variant="ghost" iconOnly aria-label="Choose from the list again" onClick={() => { if (value.match || host) onChange(paged("is", text)); onClose(); }}><Icon icon={Cancel01Icon} /></Button>
  </div>;
}

const own = (text: string): ComboboxOption => ({ value: text, label: `Use "${text}"` });
const withChosen = (list: ComboboxOption[], value: string) => (value && !list.some(option => option.value === value) ? [{ value, label: value }, ...list] : list);

/** Picks an event or a page, and narrows an event down by its properties, unless it is `plain`. A name that has not been recorded yet can be typed too. */
export function ConditionFields({ siteId, label, hideLabel, plain, value, known, onChange }: { siteId: string; label: string; hideLabel?: boolean; plain?: boolean; value: Condition; known: Known; onChange: (next: Condition) => void }) {
  const list = value.filters ?? [], titles = useTitles(), options = useMemo(() => choices(known, value, titles), [known, value, titles]), props = useProps(siteId, value.event, list.length > 0), [exact, setExact] = useState(false), page = value.page !== undefined && !plain, closer = page && (exact || !!value.match || !!value.host);
  const setFilter = (index: number, next: PropFilter | null) => onChange({ ...value, filters: next ? list.map((item, i) => (i === index ? next : item)) : list.filter((_, i) => i !== index) });
  return <div className={ui.stack} style={{ gap: 10 }} role="group" aria-label={label}>
    <Combobox label={label} hideLabel={hideLabel} value={keyOf(value)} options={options} create={typed} onValueChange={next => onChange(next ? read(next) : { event: "" })} placeholder="Choose an event or a page" emptyMessage="Nothing recorded yet. Type the name of an event, or a page such as /pricing." autoCapitalize="none" autoComplete="off" spellCheck={false} />
    {closer && <PageFields value={value} hosts={known.hosts ?? []} onChange={next => onChange({ ...next, ...(value.filters ? { filters: value.filters } : {}) })} onClose={() => setExact(false)} />}
    {page && !closer && <div><Button variant="ghost" size="sm" onClick={() => setExact(true)}><Icon icon={PencilEdit02Icon} />Other pages like this…</Button></div>}
    {list.map((filter, index) => {
      const values = props.find(prop => prop.key === filter.key)?.values ?? [], bare = filter.op === "exists" || filter.op === "not_exists", change = (next: string) => setFilter(index, { ...filter, value: next });
      return <div key={index} className={ui.filterRow}>
        <Combobox label="Property" value={filter.key} create={own} options={withChosen(props.map(prop => ({ value: prop.key, label: prop.key })), filter.key)} onValueChange={key => setFilter(index, { ...filter, key, value: "" })} placeholder="Choose a property" emptyMessage="Type the name of a property" autoCapitalize="none" autoComplete="off" spellCheck={false} />
        <Select label="Condition" value={filter.op} onValueChange={op => setFilter(index, { ...filter, op: op as PropOp })} options={OPS} />
        {bare ? <span /> : filter.op === "is" || filter.op === "is_not"
          ? <Combobox label="Value" value={filter.value ?? ""} create={own} options={withChosen(values.map(item => ({ value: item.value, label: item.value, detail: count(item.count) })), filter.value ?? "")} onValueChange={change} placeholder="Choose or type" emptyMessage="Type a value" autoComplete="off" />
          : <Input label="Value" value={filter.value ?? ""} inputMode={filter.op === "contains" ? undefined : "decimal"} onChange={event => change(event.target.value)} />}
        <Button variant="ghost" iconOnly aria-label="Remove this filter" onClick={() => setFilter(index, null)}><Icon icon={Cancel01Icon} /></Button>
      </div>;
    })}
    {value.event && !plain && list.length < 5 && <div><Button variant="ghost" size="sm" onClick={() => onChange({ ...value, filters: [...list, { key: "", op: "is", value: "" }] })}><Icon icon={FilterIcon} />{list.length ? "Add another filter" : "Only when a property…"}</Button></div>}
  </div>;
}
