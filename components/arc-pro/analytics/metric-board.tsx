"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { Switch } from "@/components/arc/switch/switch";
import { Button } from "@/components/arc/button/button";
import { useQuery } from "@/components/app/controls";
import { count, duration, money, percent, short } from "@/lib/format.ts";
import { MainChart, useEdgeFade, type Metric } from "./chart";
import styles from "./analytics.module.css";

export interface BoardMetric { key: string; label: string; unit: Metric["unit"]; lowerIsBetter?: boolean }
export interface BoardPoint { label: string; long: string; /** YYYY-MM-DD, for zooming. */ day: string; values: Record<string, number>; previous: Record<string, number> }

function write(unit: Metric["unit"], currency: string) {
  if (unit === "percent") return { format: (v: number) => percent(v, 1), axis: (v: number) => `${Math.round(v * 100)}%` };
  if (unit === "seconds") return { format: duration, axis: (v: number) => (v >= 3600 && v % 3600 === 0 ? `${v / 3600}h` : v >= 60 && v % 60 === 0 ? `${v / 60}m` : duration(v)) };
  if (unit === "money") return { format: (v: number) => money(v, currency), axis: short };
  return { format: count, axis: short };
}

export function Change({ value, previous, unit, lowerIsBetter }: { value: number; previous: number; unit: Metric["unit"]; lowerIsBetter?: boolean }) {
  const difference = value - previous;
  if (Math.abs(difference) < (unit === "seconds" ? .5 : .0005)) return <span className={styles.delta}>No change</span>;
  const good = difference > 0 !== !!lowerIsBetter;
  const text = unit === "percent" ? `${Math.abs(difference * 100).toFixed(1)} points` : unit === "seconds" ? duration(Math.abs(difference)) : previous >= 30 ? percent(Math.abs(difference) / previous) : count(Math.abs(difference));
  return <span className={styles.delta} data-good={good ? "" : undefined} data-bad={good ? undefined : ""}>{difference > 0 ? "+" : "−"}{text}</span>;
}

/** Figures on top, one of them drawn below. Dragging across the chart narrows the period of the whole page. */
export function MetricBoard({ label, metrics, totals, previousTotals, points, currency = "EUR", zoom, canCompare = true, before = "Period before", nothing = "No earlier data", openFrom }: { label: string; metrics: BoardMetric[]; totals: Record<string, number>; previousTotals: Record<string, number>; points: BoardPoint[]; currency?: string; zoom: boolean; canCompare?: boolean; /** What the earlier number is called above the chart. */ before?: string; /** What is said when all of the earlier numbers are zero. */ nothing?: string; /** The first point whose numbers can still change. */ openFrom?: number }) {
  const uid = useId(), { search, set } = useQuery();
  const [chosen, setChosen] = useState(metrics[0].key), [compare, setCompare] = useState(false);
  const strip = useEdgeFade<HTMLDivElement>("x");
  const base = metrics.find(item => item.key === chosen) ?? metrics[0];
  // Without anything before it, a period did not go up or down.
  const earlier = Object.values(previousTotals).some(Boolean);
  const metric = useMemo<Metric>(() => ({ ...base, ...write(base.unit, currency) }), [base, currency]);
  const line = useMemo(() => points.map(point => ({ label: point.label, long: point.long, value: point.values[base.key] ?? 0, previous: point.previous[base.key] ?? 0 })), [points, base.key]);
  const onKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = metrics.indexOf(base), last = metrics.length - 1;
    const next = event.key === "ArrowRight" ? (index + 1) % metrics.length : event.key === "ArrowLeft" ? (index + last) % metrics.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault(); setChosen(metrics[next].key);
    const tab = event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next];
    tab?.focus({ preventScroll: true }); tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  return <div className={styles.screen}><section className={styles.chartCard} aria-label={label}>
    {metrics.length > 1 && <div ref={strip} className={styles.kpiStrip}><div className={styles.kpis} role="tablist" aria-label="Metric" onKeyDown={onKeys} style={{ gridTemplateColumns: `repeat(${metrics.length}, minmax(136px, 1fr))` }}>
      {metrics.map(item => <button key={item.key} type="button" role="tab" id={`${uid}-${item.key}`} aria-selected={item === base} aria-controls={`${uid}-chart`} tabIndex={item === base ? 0 : -1} className={styles.kpi} onClick={() => setChosen(item.key)}>
        <span className={styles.kpiLabel}>{item.label}</span>
        <span className={styles.kpiValue}>{write(item.unit, currency).format(totals[item.key] ?? 0)}</span>
        {!earlier ? <span className={styles.delta}>{nothing}</span> : <Change value={totals[item.key] ?? 0} previous={previousTotals[item.key] ?? 0} unit={item.unit} lowerIsBetter={item.lowerIsBetter} />}
      </button>)}
    </div></div>}
    <div className={styles.chartBody} id={`${uid}-chart`} role={metrics.length > 1 ? "tabpanel" : undefined} aria-labelledby={metrics.length > 1 ? `${uid}-${base.key}` : undefined}>
      <div className={styles.chartHead}>
        <div className={styles.legend}>{metrics.length === 1 && <><span className={styles.heroValue}>{metric.format(totals[base.key] ?? 0)}</span>{earlier && <Change value={totals[base.key] ?? 0} previous={previousTotals[base.key] ?? 0} unit={base.unit} lowerIsBetter={base.lowerIsBetter} />}<span>{base.label.toLowerCase()} in this period</span></>}{earlier && <span className={styles.prevNote}>{before} <b>{metric.format(previousTotals[base.key] ?? 0)}</b></span>}</div>
        <div className={styles.chartTools}>
          {search.get("range") === "custom" ? <Button variant="ghost" size="sm" onClick={() => set({ range: null, from: null, to: null })}>Reset period</Button> : zoom && <span className={styles.chartHint}>Drag across the chart to zoom</span>}
          {canCompare && earlier && <Switch className={styles.compare} label="Compare" aria-label="Compare with the period before" checked={compare} onCheckedChange={setCompare} />}
        </div>
      </div>
      <MainChart points={line} metric={metric} compare={compare} openFrom={openFrom} viewKey={`${base.key}-${points[0]?.day}-${points.length}`} onZoom={(from, to) => { if (zoom) set({ range: "custom", from: points[from].day, to: points[to].day }); }} />
    </div>
  </section></div>;
}
