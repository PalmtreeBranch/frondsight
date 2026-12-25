"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { Suspense, useEffect, useState, type CSSProperties } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowDown02Icon, ArrowUp02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Icon } from "@/components/arc/lib/icons";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { useAim, useQuery } from "@/components/app/controls";
import { Download } from "@/components/app/download";
import { useTitles } from "@/components/app/event-titles";
import { ServiceMark } from "@/components/app/service-mark";
import { useComing } from "@/components/app/use-coming.ts";
import { ui } from "@/components/app/ui";
import { usePart } from "@/components/app/use-query.ts";
import { useRemembered } from "@/components/app/use-remembered.ts";
import { useViewOf } from "@/components/app/use-view";
import type { Result } from "@/lib/aim.ts";
import { count, money, percent, several, short } from "@/lib/format.ts";
import { named as completed, type Added } from "@/lib/href.ts";
import { flagOf, valueLabel } from "@/lib/labels.ts";
import { DIRECT, NO_VISIT } from "@/lib/meanings.ts";
import { nextPost } from "@/lib/next-post.ts";
import { UNKNOWN } from "@/lib/query/attribution-math.ts";
import { eventTitle, type Titles } from "@/lib/query/conditions.ts";
import { isDimension, MOST_VALUES, NONE } from "@/lib/query/filters.ts";
import type { Came, Coming } from "@/lib/page.ts";
import type { ListRow } from "@/lib/query/outcomes.ts";
import type { BreakdownKey } from "@/lib/query/web.ts";
import { serviceLook } from "@/lib/services.ts";
import { rateOf, ratesOf } from "./metric-board";
import styles from "./analytics.module.css";

const EXTRA = { page: "Views", event: "Times" } as Record<string, string>;
const nameOf = (by: BreakdownKey, { value, called }: ListRow, titles: Titles) => called ?? (by === "event" && value !== UNKNOWN ? eventTitle(value, titles) : valueLabel(by, value));
/** What stands before a name: the flag of a place, or the letter of a service. */
const markOf = (by: BreakdownKey, value: string) => { const flag = flagOf(by, value); return flag ? <span className={styles.flag} aria-hidden="true">{flag}</span> : by === "service" && value !== NONE && value !== UNKNOWN ? <ServiceMark look={serviceLook(value)} size={16} /> : null; };
/** What a row says about a result. */
const brought = (row: ListRow, result: Result) => row.brought?.[result.key] ?? 0;
/** How wide the column of a result is, so that its name and its amounts have room. */
const beside = ({ label, unit }: Result) => Math.min(104, Math.max(unit === "money" ? 72 : 64, Math.ceil(label.length * 7.1)));
interface List { id: string; rows?: ListRow[]; failed?: boolean; /** Why there is no list. */ said?: string; /** The one from before, while the next is on its way. */ old?: boolean }

/** Only whoever looks at the map loads the shapes of the countries. */
const CountryMap = dynamic(() => import("@/components/map/country-map").then(module => module.CountryMap), { ssr: false, loading: () => <p className={styles.empty} aria-busy="true">Loading…</p> });
const LOOKS = ["list", "map"] as const;

export interface BreakdownTab { key: BreakdownKey; label: string }
/** The order of a card and of its full list, as it is kept: the visitors, what the chart draws, another column, with `up` the other way round. */
const RESULT = "result", UP = " up";
/** So many rows stand in a card, and so many in the full list. */
const SHOWN = 10, ALL = 1_000;
/**
 * One question per card: ten answers, each a filter for the whole page, and the full list one click away. Next to its
 * visitors, a row says what they brought. Which result that is follows the chart. The list of the tab `by` comes with the page,
 * a while after its figures. The page knows from `name` what somebody had open the last time. With `map`, countries can be seen
 * on a map as well, and whoever prefers that finds it again the next time.
 */
export function BreakdownCard({ first, ...card }: CardProps & { first: Coming<ListRow[]> }) {
  return <Suspense fallback={<Waiting {...card} address={first.address} />}><Listed {...card} first={first} /></Suspense>;
}
function Waiting({ address, ...card }: CardProps & { address: string }) { usePart(true, address); return <Card {...card} />; }
function Listed({ first, ...card }: CardProps & { first: Coming<ListRow[]> }) { const [came, coming] = useComing(first); return <Card {...card} came={came} coming={coming} page={first.come} />; }

interface CardProps { siteId?: string; /** Where its lists are asked for, when that is not the site of a member: on a page that somebody shared. Nothing can be downloaded there, and only one row of a list can be chosen at a time. */ address?: string; /** Its rows lead nowhere. */ still?: boolean; /** What its tab and its order are kept under. */ name: string; title: string; tabs: BreakdownTab[]; /** The tab whose list the page brings. */ by: BreakdownKey; empty: string; /** Tabs whose list leaves days out, and what is said about it. */ gaps?: Partial<Record<BreakdownKey, string>>; results?: Result[]; aim?: string | null; currency?: string; map?: boolean; /** Where the link for the next post is made, for each place where somebody writes one. */ posts?: Record<string, string>; /** What the page filled in for its address. */ added?: Added }
/** The card without a list, with the one that came, or while the next is `coming` with the one from before. */
function Card({ siteId, address = `/api/app/${siteId}/breakdown`, still = false, name, title, tabs, by: brings, came, coming = !came, empty, results = [], aim = null, currency = "EUR", map = false, posts, added = {}, page, gaps = {} }: CardProps & { came?: Came<ListRow[]>; coming?: boolean; /** Another one with every answer of the server, also when it was asked for the same once more. */ page?: unknown }) {
  const search = useSearchParams(), { pending } = useQuery(), [kept, keepTab] = useViewOf("tabs", name), [order, setOrder] = useViewOf("sorts", name), chosen = kept === null ? tabs[0].key : tabs.find(({ key }) => key === kept)?.key ?? brings, [look, setLook] = useRemembered("countries", "list", LOOKS), mapped = map && look === "map", tab = mapped ? "country" : chosen, [open, setOpen] = useState(false), one = siteId === undefined, [result] = useAim(results, aim), byResult = order?.replace(UP, "") === RESULT;
  const [loaded, setLoaded] = useState<List>({ id: "" }), [all, setAll] = useState<List>({ id: "" });
  // Which result is shown changes nothing about the numbers, so it asks for nothing.
  const asked = completed(search, added); asked.delete("aim"); asked.set("by", tab); asked.set("choose", "1"); if (results.length) asked.set("results", "1");
  // In one order, because the page writes what it filled in into its address, which must not ask for the same list again.
  asked.sort();
  // A list that was left before it was there is asked for again when somebody comes back to its page.
  const id = asked.toString(), own = mapped || tab !== brings || (!!came?.left && !coming && !pending), need = mapped ? 300 : SHOWN + 1;
  const read = async (limit: number, signal?: AbortSignal) => { const response = await fetch(`${address}?${id}&limit=${limit}`, { signal }); if (!response.ok) throw new Error(); return response.json() as Promise<ListRow[]>; };
  useEffect(() => {
    if (!own) return;
    const waits = new AbortController(), { signal } = waits;
    read(need, signal).then(rows => { if (!signal.aborted) setLoaded({ id: `${need} ${id}`, rows }); }, () => { if (!signal.aborted) setLoaded({ id: `${need} ${id}`, failed: true }); });
    return () => waits.abort();
  }, [id, own, need, page]); // eslint-disable-line react-hooks/exhaustive-deps
  // What stood there for this tab stays until the next is there. The page brings another tab when that one was open the last time.
  const [stood, setStood] = useState<{ by: BreakdownKey; mapped: boolean; rows: ListRow[] }>(), before = stood?.by === tab && stood.mapped === mapped ? stood.rows : undefined;
  const state: List = own ? (loaded.id === `${need} ${id}` ? loaded : { id, rows: before ?? (tab === brings && !coming ? came?.list : undefined), old: true }) : coming || came?.left ? { id, rows: before, old: true } : { id, rows: came?.list, said: came?.said }, sorted = byResult && result;
  if (state.rows && !state.old && before !== state.rows) setStood({ by: tab, mapped, rows: state.rows });
  const rows = sorted ? state.rows && [...state.rows].filter(row => brought(row, sorted)).sort((a, b) => brought(b, sorted) - brought(a, sorted) || b.visitors - a.visitors) : state.rows?.filter(row => row.visitors);
  // What is chosen stands in sight, however few come from there, in the place that it has anyway.
  const named = search.getAll(tab), leading = rows?.slice(0, SHOWN), far = rows?.slice(SHOWN).filter(row => named.includes(row.value)).slice(0, SHOWN) ?? [], top = far.length ? [...leading!.filter(row => named.includes(row.value)), ...leading!.filter(row => !named.includes(row.value))].slice(0, SHOWN - far.length) : leading, seen = far.length ? rows!.filter(row => top!.includes(row) || far.includes(row)) : leading;
  const showAll = () => { setOpen(true); if (all.id !== id || !all.rows) { setAll({ id }); read(ALL).then(list => setAll({ id, rows: list }), () => setAll({ id, failed: true })); } };
  // The place among them that sends the most, where somebody writes post after post.
  const label = tabs.find(item => item.key === tab)!.label, whole = (state.rows?.length ?? 0) > 0 && ((rows?.length ?? 0) > SHOWN || !!result), next = posts && !state.said ? state.rows?.flatMap(row => nextPost(tab, row.value) ?? []).find(({ place }) => posts[place]) : undefined;

  return <section className={`${styles.card} ${styles.insight}`} aria-label={title} data-old={state.rows && state.old ? "" : undefined} style={result && { "--beside": `${beside(result)}px` } as CSSProperties}>
    <div className={styles.cardHead}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {(tabs.length > 1 || map) && <SegmentedControl className={styles.cardTabs} label={title} options={[...tabs.map(item => ({ value: item.key as string, label: tabs.length > 1 ? item.label : "List" })), ...(map ? [{ value: "map", label: "Map" }] : [])]} value={mapped ? "map" : tab}
        onValueChange={next => { if (map) setLook(next === "map" ? "map" : "list"); if (next !== "map") keepTab(next === tabs[0].key ? null : next); }} />}
    </div>
    <div className={styles.insightCols}><span>{mapped ? "Shaded by" : label}</span>
      {result ? [{ label: "Visitors", on: !sorted, set: () => setOrder(null) }, { label: result.label, on: !!sorted, set: () => setOrder(RESULT) }].map(column => <button key={column.label} type="button" className={styles.colSort} aria-pressed={column.on} title={`${mapped ? "Shade" : "Sort"} by ${column.label.toLowerCase()}`} onClick={column.set}><span>{column.label}</span></button>) : <><span>Visitors</span><span>{EXTRA[tab] ?? "Share"}</span></>}
    </div>
    {mapped && !state.failed && !state.said ? <WorldView rows={rows ?? []} empty={sorted && state.rows?.length ? `No ${sorted.label.toLowerCase()} in this period.` : empty} loading={!rows} title={title} result={result} sorted={!!sorted} currency={currency} still={still} one={one} />
    : <Rows rows={seen} still={still} one={one} failed={state.failed} said={state.said} by={tab} empty={sorted && state.rows?.length ? `No ${sorted.label.toLowerCase()} in this period.` : empty} results={results} result={result} sorted={!!sorted} currency={currency} />}
    {gaps[tab] && <p className={styles.cardGap}>{gaps[tab]}</p>}
    {(whole || next) && <div className={styles.cardFeet}>{whole && <Button variant="ghost" size="sm" type="button" className={styles.cardFoot} aria-label={`Show all: ${title.toLowerCase()}`} onClick={showAll}>Show all</Button>}{next && <Link className={styles.cardNext} href={posts![next.place]}>Link for your next post on {next.name}</Link>}</div>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent title={title} description={still ? undefined : `Choose a row to filter the whole page by it. Another one ${one ? "takes its place" : "is added to it"}.`} className={styles.wideDialog}>
      <div className={styles.screen}><FullList list={all.id === id ? all : { id }} by={tab} label={label} empty={empty} results={results} result={result} order={order} onOrder={setOrder} currency={currency} href={siteId && `/api/app/${siteId}/export?${id}&report=breakdown`} still={still} one={one} onPick={() => setOpen(false)} /></div>
    </DialogContent></Dialog>
  </section>;
}

/** A click on a row narrows the page to it, one on another row adds that to the filter, or takes its place when only `one` can be chosen, and a second click takes a row out again. */
function usePick(by: BreakdownKey, one: boolean, onPick?: () => void) {
  const { search, set } = useQuery(), chosen = search.getAll(by);
  return (value: string) => { const on = chosen.includes(value); return { on, /** Others are chosen, so this one does not count. */ out: !on && chosen.length > 0 && isDimension(by), does: on ? (chosen.length > 1 ? "Take this out of the filter" : "Remove this filter") : chosen.length && !one ? "Add this to the filter" : "Filter by this", pick: () => { onPick?.(); set({ [by]: on ? chosen.filter(item => item !== value) : one ? [value] : [...chosen, value].slice(-MOST_VALUES) }); } }; };
}

/** Both rates of a row, as in the boxes above the chart. One that nobody can know is null. */
const rowRates = (row: ListRow, results: Result[], result?: Result) => ratesOf(results, result).map(rate => { const value = row.value === UNKNOWN ? null : rateOf(rate.of, { visitors: row.visitors, imported: row.imported ?? 0, [rate.of.key]: brought(row, rate.of) }); return { ...rate, value: value !== null && value < 0 ? null : value }; });
const rateText = (unit: Result["unit"] | string, value: number, currency: string) => (unit === "money" ? money(Math.round(value * 100) / 100, currency) : percent(value, 1));

function Rows({ rows, still, one, failed, said, by, empty, results, result, sorted, currency }: { results: Result[]; rows?: ListRow[]; still: boolean; one: boolean; failed?: boolean; said?: string; by: BreakdownKey; empty: string; result?: Result; sorted: boolean; currency: string }) {
  const titles = useTitles(), pick = usePick(by, one), size = (row: ListRow) => (sorted && result ? brought(row, result) : row.visitors), most = Math.max(...(rows ?? []).map(size), 0) || 1;
  if (failed || said) return <p className={styles.empty} role="alert">{said ?? "This list could not be read. Reload the page to try again."}</p>;
  return <ul className={styles.list} aria-busy={!rows}>
    {!rows ? [46, 38, 42, 30, 34, 28, 36, 26, 32, 24].map((width, i) => <li key={i}><div className={styles.listRow} data-still=""><span className={styles.ghost} style={{ width: `${width}%` }} />{!i && <span className={ui.unseen}>Loading…</span>}</div></li>) : !rows.length ? <li className={styles.empty}>{empty}</li> : rows.map(row => {
      const { on, out, does, pick: choose } = pick(row.value), label = nameOf(by, row, titles), of = result && brought(row, result), whole = of !== undefined && (result!.unit === "money" ? money(Math.round(of), currency) : count(of));
      // What there is no column for stands beside the pointer, and is read out with the row.
      const more = [label, `${percent(row.share)} of visitors`, ...rowRates(row, results, result).flatMap(({ label: name, unit, value }) => (value === null ? [] : [`${name} ${rateText(unit, value, currency)}`]))].join(" · ").replaceAll(/(\w) (?=[\d-])/g, "$1\u00a0") + (row.value === UNKNOWN ? `. ${NO_VISIT}` : by === "channel" && row.value === "Direct" ? `. ${DIRECT}` : "");
      const inside = <>
        <span className={styles.bar} data-tone={sorted ? "bars" : undefined} style={{ transform: `scaleX(${Math.max(0, size(row) / most).toFixed(4)})` }} aria-hidden="true" />
        {markOf(by, row.value)}
        <span className={styles.rowName}>{label}</span>
        <span className={styles.rowValue}>{count(row.visitors)}</span>
        {of !== undefined ? <span className={styles.rowValue} data-result="" title={whole || undefined}>{!of ? <i>–</i> : result!.unit === "money" ? short(Math.abs(of) < 10 ? of : Math.round(of)) : whole}</span> : <span className={styles.delta}>{row.extra !== undefined ? count(row.extra) : percent(row.share)}</span>}
      </>;
      // Nobody can go into what came without a visit.
      return <li key={row.value}><Tooltip content={more}>{still || row.value === UNKNOWN ? <div className={styles.listRow} data-still="">{inside}</div>
        : <button type="button" className={styles.listRow} data-out={out ? "" : undefined} aria-current={on ? "true" : undefined} aria-label={`${label}: ${several(row.visitors, "visitor")}${whole ? `, ${result!.label.toLowerCase()} ${whole}` : ""}. ${does}`} onClick={choose}>{inside}</button>}</Tooltip></li>;
    })}
  </ul>;
}

/** The same list as a map. What came without a country has no place on it. */
function WorldView({ rows, empty, loading, title, result, sorted, currency, still, one }: { still: boolean; one: boolean; rows: ListRow[]; empty: string; loading: boolean; title: string; result?: Result; sorted: boolean; currency: string }) {
  const pick = usePick("country", one), { search } = useQuery(), known = rows.filter(row => /^[A-Z]{2}$/.test(row.value));
  if (!known.length) return <p className={styles.empty} aria-busy={loading}>{loading ? "Loading…" : empty}</p>;
  const amount = (row: ListRow) => (result!.unit === "money" ? money(Math.round(brought(row, result!)), currency) : count(brought(row, result!)));
  return <div className={styles.world}><CountryMap label={sorted ? `${title} by ${result!.label.toLowerCase()}` : title} picked={search.getAll("country")} onPick={still ? undefined : code => pick(code).pick()} unit={sorted ? result!.label.toLowerCase() : "visitors"} write={sorted && result!.unit === "money" ? value => money(Math.round(value), currency) : undefined}
    rows={known.map(row => ({ country: row.value, value: sorted ? brought(row, result!) : row.visitors, said: [`${several(row.visitors, "visitor")}, ${percent(row.share)}`, ...(result && brought(row, result) ? [`${result.label}: ${amount(row)}`] : [])].join(" · ") }))} /></div>;
}

interface Column { key: string; label: string; hint?: string; value: (row: ListRow) => number | null; write: (value: number) => string }

/** Everything there is about one question, to search, to sort and to take along. */
function FullList({ list, by, label, empty, results, result, order: kept, onOrder, currency, href, still: quiet, one, onPick }: { list: List; by: BreakdownKey; label: string; empty: string; results: Result[]; result?: Result; order?: string | null; onOrder: (order: string | null) => void; currency: string; href?: string; still: boolean; one: boolean; onPick: () => void }) {
  const titles = useTitles(), [text, setText] = useState(""), pick = usePick(by, one, onPick);
  const amount = (value: number) => money(Math.round(value), currency);
  const figure = (item: Result): Column => ({ key: item.key, label: item.label, hint: item.hint, value: row => brought(row, item) || null, write: item.unit === "money" ? amount : count });
  // What the chart shows stands first, so it is in sight on a phone as well.
  const columns: Column[] = [
    { key: "visitors", label: "Visitors", value: row => row.visitors, write: count },
    ...(result ? [figure(result), ...ratesOf(results, result).map(({ key, label, unit, hint }) => ({ key, label, hint, value: (row: ListRow) => rowRates(row, results, result).find(rate => rate.key === key)!.value || null, write: (value: number) => rateText(unit, value, currency) }))] : []),
    EXTRA[by] ? { key: "extra", label: EXTRA[by], value: row => row.extra ?? null, write: count } : { key: "share", label: "Share", value: row => row.share, write: percent },
    ...results.filter(item => item !== result).map(figure),
  ];
  if (list.failed) return <p className={styles.empty} role="alert">This list could not be read. Close it and try again.</p>;
  if (!list.rows) return <p className={styles.empty} aria-busy="true">Loading…</p>;
  const wanted = text.trim().toLowerCase(), found = list.rows.filter(row => !wanted || nameOf(by, row, titles).toLowerCase().includes(wanted) || row.value.toLowerCase().includes(wanted));
  // What the chart draws is kept as that, so the list follows when it draws something else.
  const wished = kept?.replace(UP, "") ?? "visitors", wish = wished === RESULT ? result?.key : wished, by1 = wish === "name" ? undefined : columns.find(column => column.key === wish) ?? columns[0], sort = { key: by1?.key ?? "name", up: !!kept?.endsWith(UP) && (!by1 || by1.key === wish) }, way = sort.up ? 1 : -1;
  const setSort = ({ key, up }: { key: string; up: boolean }) => onOrder(key === "visitors" && !up ? null : `${key === result?.key ? RESULT : key}${up ? UP : ""}`);
  // Rows without a number stand last, whichever way the list goes.
  const rows = [...found].sort((a, b) => { if (!by1) return way * nameOf(by, a, titles).localeCompare(nameOf(by, b, titles), "en"); const x = by1.value(a), y = by1.value(b); return x === y ? b.visitors - a.visitors : x === null ? 1 : y === null ? -1 : way * (x - y); });
  const head = (key: string, name: string, hint?: string) => { const on = sort.key === key; return <button type="button" className={styles.sortButton} data-on={on ? "" : undefined} title={hint} onClick={() => setSort({ key, up: on ? !sort.up : key === "name" })}><span className={styles.thText}>{name}</span><span className={styles.sortIcon} aria-hidden="true"><Icon icon={on && sort.up ? ArrowUp02Icon : ArrowDown02Icon} size={14} /></span></button>; };
  const order = (key: string) => (sort.key === key ? (sort.up ? "ascending" : "descending") : undefined);
  return <div className={styles.fullList}>
    <div className={styles.tableTools}><SearchField label={`Find in ${label.toLowerCase()}`} value={text} onValueChange={setText} /><span className={styles.tableCount}>{wanted ? `${count(rows.length)} of ${count(list.rows.length)}` : list.rows.length >= ALL ? "The 1,000 with the most visitors, and those that brought the most" : several(rows.length, "row")}</span>{href && <div className={styles.tableGet}><Download href={href} /></div>}</div>
    {!rows.length ? <p className={styles.empty}>{wanted ? "Nothing here is called that." : empty}</p> : <div className={styles.tableScroll} tabIndex={0} role="region" aria-label={label}><table className={styles.table}>
      <thead><tr><th scope="col" className={styles.colName} aria-sort={order("name")}>{head("name", label)}</th>{columns.map(column => <th key={column.key} scope="col" aria-sort={order(column.key)}>{head(column.key, column.label, column.hint)}</th>)}</tr></thead>
      <tbody>{rows.map(row => {
        const { on, does, pick: choose } = pick(row.value), name = nameOf(by, row, titles), said = <>{markOf(by, row.value)}<span className={styles.rowName} title={name}>{name}</span></>, still = quiet || row.value === UNKNOWN;
        return <tr key={row.value} className={still ? undefined : styles.tr} aria-current={on ? "true" : undefined} onClick={still ? undefined : choose}>
          <td className={styles.colName}>{still ? <span className={styles.cellButton} data-still="">{said}</span> : <button type="button" className={styles.cellButton} aria-label={`${name}. ${does}`} onClick={event => { event.stopPropagation(); choose(); }}>{said}</button>}</td>
          {columns.map(column => { const value = column.value(row); return <td key={column.key}>{value === null ? <span className={styles.cellMuted}>–</span> : column.write(value)}</td>; })}
        </tr>;
      })}</tbody>
    </table></div>}
  </div>;
}

export function BreakdownGrid({ children }: { children: React.ReactNode }) { return <div className={styles.screen}><div className={styles.insights}>{children}</div></div>; }
