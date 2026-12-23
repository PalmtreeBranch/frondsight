"use client";
import { useState } from "react";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { ui, cx } from "@/components/app/ui";
import { count, flag, several } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { NONE, type FilterKey, type Filters } from "@/lib/query/filters.ts";
import type { LiveList, LiveMoment } from "@/lib/query/live.ts";
import styles from "./live.module.css";
import { nobody } from "./words.ts";

const CARDS: { title: string; tabs: { key: LiveList; label: string }[] }[] = [
  { title: "Pages", tabs: [{ key: "page", label: "Pages" }] }, { title: "Where they came from", tabs: [{ key: "source", label: "Sources" }, { key: "channel", label: "Channels" }] },
  { title: "Countries", tabs: [{ key: "country", label: "Countries" }] }, { title: "What they use", tabs: [{ key: "device", label: "Devices" }, { key: "browser", label: "Browsers" }] },
];
const EMPTY: Partial<Record<LiveList, string>> = { source: "Nobody came from another site or a tagged link." };

/** How everybody who is here divides up. A click on a row leaves only those. */
export function Lists({ lists, filters, narrowed, onPick }: { lists: LiveMoment["lists"]; filters: Filters; narrowed: boolean; onPick: (key: FilterKey, value: string) => void }) {
  return <>{CARDS.map(card => <Card key={card.title} {...card} lists={lists} filters={filters} narrowed={narrowed} onPick={onPick} />)}</>;
}

function Card({ title, tabs, lists, filters, narrowed, onPick }: { title: string; tabs: { key: LiveList; label: string }[]; lists: LiveMoment["lists"]; filters: Filters; narrowed: boolean; onPick: (key: FilterKey, value: string) => void }) {
  const [tab, setTab] = useState(tabs[0].key), rows = lists[tab], most = Math.max(...rows.map(row => row.visitors), 1);
  return <section className={cx(ui.card, styles.listCard)} aria-label={title}>
    <div className={styles.listHead}><h2 className={ui.cardTitle}>{title}</h2>{tabs.length > 1 && <SegmentedControl label={title} options={tabs.map(({ key, label }) => ({ value: key, label }))} value={tab} onValueChange={next => setTab(next as LiveList)} />}</div>
    {rows.length ? <ul className={styles.rows}>{rows.map(row => {
      const value = row.value ?? NONE, name = valueLabel(row.key ?? tab, value), given = row.key && filters[row.key], on = !!given && [given].flat().includes(value);
      const inside = <><i style={{ transform: `scaleX(${(row.visitors / most).toFixed(4)})` }} aria-hidden="true" />{tab === "country" && flag(value) && <span className={styles.flag} aria-hidden="true">{flag(value)}</span>}<span className={styles.name} title={name}>{name}</span><b>{count(row.visitors)}</b></>;
      return <li key={`${row.key} ${value}`}>{row.key ? <button type="button" className={styles.row} aria-current={on ? "true" : undefined} aria-label={`${name}: ${several(row.visitors, "visitor")}. ${on ? "Remove this filter" : "Show only these"}`} onClick={() => onPick(row.key!, value)}>{inside}</button> : <div className={styles.row}>{inside}</div>}</li>;
    })}</ul> : <p className={ui.hint}>{EMPTY[tab] ?? nobody(narrowed)}</p>}
  </section>;
}
