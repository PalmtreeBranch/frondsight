"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/arc/lib/icons";
import { Switch } from "@/components/arc/switch/switch";
import { useAim, useQuery } from "@/components/app/controls";
import type { Changes } from "@/components/app/use-query.ts";
import { useKeep, useView } from "@/components/app/use-view";
import type { Mark } from "@/components/app/series-math.ts";
import type { Result } from "@/lib/aim.ts";
import { count, duration, money, percent, short } from "@/lib/format.ts";
import { BUCKETS, VERSUS, written, type Bucket, type ChartPeriod } from "@/lib/query/range.ts";
import { MainChart, useEdgeFade, type ChartBars, type Metric } from "./chart";
import styles from "./analytics.module.css";

export interface BoardMetric { key: string; label: string; unit: Metric["unit"]; lowerIsBetter?: boolean; /** What a pointer that rests on it is told. */ hint?: string }
export interface BoardPoint { label: string; long: string; /** Where it begins, in the time of the site. */ at: string; /** YYYY-MM-DD, for zooming. */ day: string; values: Record<string, number>; /** Empty where the earlier period was over already. */ previous: Record<string, number> }

const oneDecimal = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });
function write(unit: Metric["unit"], currency: string) {
  if (unit === "percent") return { format: (v: number) => percent(v, 1), axis: (v: number) => `${Math.round(v * 100)}%` };
  if (unit === "seconds") return { format: duration, axis: (v: number) => (v >= 3600 && v % 3600 === 0 ? `${v / 3600}h` : v >= 60 && v % 60 === 0 ? `${v / 60}m` : duration(v)) };
  if (unit === "money") return { format: (v: number) => money(v, currency), axis: short };
  if (unit === "number") return { format: oneDecimal, axis: oneDecimal };
  return { format: count, axis: short };
}

/** With few cases, and beyond ten times as much, a change is written as a number and not as a percentage. */
export function Change({ value, previous, unit, currency, lowerIsBetter }: { value: number; previous: number; unit: Metric["unit"]; currency: string; lowerIsBetter?: boolean }) {
  const difference = value - previous;
  if (Math.abs(difference) < (unit === "seconds" ? .5 : unit === "number" ? .05 : .0005)) return <span className={styles.delta}>No change</span>;
  const good = difference > 0 !== !!lowerIsBetter;
  const text = unit === "percent" ? `${Math.abs(difference * 100).toFixed(1)} points` : unit === "seconds" ? duration(Math.abs(difference)) : unit !== "number" && previous >= 30 && Math.abs(difference) < previous * 10 ? percent(Math.abs(difference) / previous) : write(unit, currency).format(Math.abs(difference));
  return <span className={styles.delta} data-good={good ? "" : undefined} data-bad={good ? undefined : ""}>{difference > 0 ? "+" : "−"}{text}</span>;
}

const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
const STEP: Partial<Record<Bucket, number>> = { minute: 60_000, hour: 3_600_000 };

/** Figures next to each other, one of them chosen. `tone` is the colour of what it draws, so a figure and its marks belong together. */
function Tiles({ name, items, chosen, columns, totals, previous, tone, currency, tab, onChoose }: {
  name: string; items: BoardMetric[]; chosen: string; columns: number; totals: Record<string, number>; /** Null when there is nothing to hold them against, and a text when there was nothing before. */ previous: Record<string, number> | string | null; tone?: "bars"; currency: string; tab: { id: (key: string) => string; controls: string }; onChoose: (key: string) => void;
}) {
  const strip = useEdgeFade<HTMLDivElement>("x"), at = items.findIndex(item => item.key === chosen), last = items.length - 1;
  const onKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === "ArrowRight" ? (at + 1) % items.length : event.key === "ArrowLeft" ? (at + last) % items.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault(); onChoose(items[next].key);
    const tile = event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next];
    tile?.focus({ preventScroll: true }); tile?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  return <div ref={strip} className={styles.kpiStrip}><div className={styles.kpis} role="tablist" aria-label={name} data-tone={tone} onKeyDown={onKeys} style={{ gridTemplateColumns: `repeat(${columns}, minmax(136px, 1fr))` }}>
    {items.map(({ key, label, unit, lowerIsBetter, hint }, i) => { const value = totals[key], was = previous && typeof previous === "object" ? previous[key] : undefined; return <button key={key} type="button" role="tab" id={tab.id(key)} aria-selected={i === at} aria-controls={tab.controls} tabIndex={i === Math.max(0, at) ? 0 : -1} className={styles.kpi} title={hint} onClick={() => onChoose(key)}>
      <span className={styles.kpiLabel}>{label}</span>
      <span className={styles.kpiValue}>{value === undefined ? "–" : write(unit, currency).format(value)}</span>
      {previous === null ? null : typeof previous === "string" ? <span className={styles.delta}>{previous}</span> : value === undefined || was === undefined ? <span className={styles.delta}>&nbsp;</span> : <Change value={value} previous={was} unit={unit} currency={currency} lowerIsBetter={lowerIsBetter} />}
    </button>; })}
  </div></div>;
}

/** How many of the visitors, or how much for each. Null without visitors. Of those from another tool nobody knows what they did, so they are left out. */
export const rateOf = (result: Pick<Result, "unit"> & { key: string }, values: Record<string, number>) => { const visitors = (values.visitors ?? 0) - (values.imported ?? 0); return visitors > 0 && values[result.key] !== undefined ? values[result.key] / visitors : null; };
/** "SEK 12.40 per visitor" and "2.1% of visitors". */
export const rateText = (result: Result, values: Record<string, number>, currency: string) => { const rate = rateOf(result, values); return rate === null || rate < 0 || (result.unit === "count" && rate > 1) ? null : result.unit === "money" ? `${money(Math.round(rate * 100) / 100, currency)} per visitor` : `${percent(rate, 1)} of visitors`; };

/**
 * Figures on top, one of them drawn below. Dragging across the chart narrows the period of the whole page. `results` are
 * what came of the visits: a second row of figures, one of them drawn as bars beneath the line. Which one is kept in the
 * address, because the lists on the page show the same one.
 */
export function MetricBoard({ label, metrics, results = [], aim = null, remembers = false, totals, previousTotals, points, period, currency = "EUR", canCompare = true, before = VERSUS[period.versus], nothing = period.start === undefined ? "No earlier data" : "Nothing before", openFrom = period.running ? points.length - 1 : null, tools, marks, onMark }: {
  label: string; metrics: BoardMetric[]; results?: Result[]; /** The result that is shown as long as nobody chose another. */ aim?: string | null; /** The figure that somebody chooses is drawn again the next time. Only the overview does that. */ remembers?: boolean; totals: Record<string, number>; previousTotals: Record<string, number>; points: BoardPoint[]; period: ChartPeriod; currency?: string; canCompare?: boolean;
  /** What the earlier number is called above the chart. */ before?: string; /** What is said when all of the earlier numbers are zero. For days that mostly means a site that was not there yet, for hours that nobody came. */ nothing?: string; /** The first point that is not over yet. */ openFrom?: number | null; tools?: ReactNode;
  /** What happened, in a row above the chart. */ marks?: Mark[]; /** Gives the first and the last point that a mark stands for. */ onMark?: (from: number, to: number) => void;
}) {
  const uid = useId(), { search, set } = useQuery(), keep = useKeep(), [result, choose] = useAim(results, aim);
  const [outside, setOutside] = useState<Changes | null>(null), [figure, setFigure] = useView("figure"), [own, setOwn] = useState<string>(), [kept, setCompare] = useView("compare"), compare = kept === true, chosen = (remembers ? figure : own) ?? metrics[0].key, setChosen = remembers ? (key: string) => setFigure(key === metrics[0].key ? null : key) : setOwn;
  // The share of visitors that did it, or what each of them was worth, belongs to the result that is chosen.
  const rate = useMemo<BoardMetric | null>(() => (!result ? null : result.unit === "money" ? { key: "rate", label: "Per visitor", unit: "money", hint: `${result.label}, divided by visitors` } : { key: "rate", label: "Conversion", unit: "percent", hint: `${result.label}, for every hundred visitors` }), [result]);
  const lines = useMemo(() => (rate ? [...metrics, rate] : metrics), [metrics, rate]), base = lines.find(item => item.key === chosen) ?? lines[0];
  // Without anything before it, a period did not go up or down.
  const held = period.versus !== "none", earlier = held && Object.values(previousTotals).some(Boolean);
  const withRate = (values: Record<string, number>) => { const each = result ? rateOf(result, values) : null; return each === null || (result!.unit === "count" && each > 1) ? values : { ...values, rate: result!.unit === "money" ? Math.round(each * 100) / 100 : each }; };
  const metric = useMemo<Metric>(() => ({ ...base, ...write(base.unit, currency) }), [base, currency]);
  const line = useMemo(() => {
    const of = (values: Record<string, number>) => (base.key === "rate" && result ? Math.max(0, rateOf(result, values) ?? 0) : values[base.key]);
    return points.map(point => ({ label: point.label, long: point.long, value: of(point.values) ?? 0, previous: (base.key === "rate" && result ? result.key : base.key) in point.previous ? of(point.previous) : undefined }));
  }, [points, base.key, result]);
  const bars = useMemo<ChartBars | undefined>(() => result && {
    label: result.label, unit: result.unit, ...write(result.unit, currency), parts: result.parts?.map(part => part.label) ?? [result.label],
    points: points.map(({ values, previous }) => ({ total: values[result.key] ?? 0, parts: result.parts?.map(part => values[part.key] ?? 0) ?? [values[result.key] ?? 0], previous: previous[result.key] })),
  }, [points, result, currency]);
  // Hours and minutes go by the clock, where that is allowed, and everything else by day.
  const { bucket, first, last, start } = period, clock = start !== undefined && STEP[bucket], zoom = points.length > 3 && (!!clock || first !== last), opens = points.length > 1 && bucket !== "minute" && (bucket !== "hour" || !!clock);
  const onZoom = (a: number, b: number) => {
    if (b - a >= points.length - 1 || (a === b ? !opens : !zoom)) return;
    const next = points[b + 1]?.day, [from, to] = clock ? [start! + a * clock, start! + (b + 1) * clock].map(at => written(new Date(at))) : [points[a].day < first ? first : points[a].day, bucket === "hour" || bucket === "day" ? points[b].day : next ? dayBefore(next) : last];
    if (!clock && from <= first && to >= last) return;
    // Closer still, and then back to where one began.
    if (search.get("range") !== "custom" || !outside) setOutside({ range: search.get("range"), from: search.get("from"), to: search.get("to"), per: search.get("per") });
    set({ range: "custom", from, to, per: null }, { series: true });
  };
  const strip = { columns: Math.max(lines.length, results.length), totals: withRate(totals), previous: !held ? null : earlier ? withRate(previousTotals) : nothing, currency, tab: { id: (key: string) => `${uid}-${key}`, controls: `${uid}-chart` } }, picked = lines.length > 1 || results.length > 0;
  return <div className={styles.screen}><section className={styles.chartCard} aria-label={label}>
    {picked && <div className={styles.strips}>
      <Tiles {...strip} name={results.length ? "Drawn as a line" : "Metric"} items={lines} chosen={base.key} onChoose={setChosen} />
      {result && <Tiles {...strip} name="Drawn as bars, and shown in the lists" items={results} chosen={result.key} tone="bars" onChoose={choose} />}
    </div>}
    <div className={styles.chartBody} id={`${uid}-chart`} role={picked ? "tabpanel" : undefined} aria-labelledby={picked ? `${uid}-${base.key}` : undefined}>
      <div className={styles.chartHead}>
        <div className={styles.legend}>
          {!picked && <><span className={styles.heroValue}>{metric.format(totals[base.key] ?? 0)}</span>{earlier && <Change value={totals[base.key] ?? 0} previous={previousTotals[base.key] ?? 0} unit={base.unit} currency={currency} lowerIsBetter={base.lowerIsBetter} />}<span>{(totals[base.key] === 1 ? base.label.replace(/s$/, "") : base.label).toLowerCase()} in this period</span></>}
          {bars && <><span className={styles.key}><i className={styles.swatch} />{base.label}</span>{bars.parts.map((name, k) => (k && !bars.points.some(point => point.parts[k]) ? null : <span key={name} className={styles.key}><i className={styles.barSwatch} data-part={k} />{name}</span>))}</>}
          {earlier && <span className={styles.prevNote} title={period.against ?? undefined}>{before} <b>{metric.format(strip.previous && typeof strip.previous === "object" ? strip.previous[base.key] ?? 0 : 0)}</b></span>}
        </div>
        <div className={styles.chartTools}>
          {search.get("range") === "custom" ? <Button variant="ghost" size="sm" onClick={() => { setOutside(null); set(outside ?? { range: null, from: null, to: null }); }}>Reset period</Button> : zoom && <span className={styles.chartHint}>Drag across the chart to zoom</span>}
          {tools}
          {period.buckets.length > 1 && <DropdownMenu label={BUCKETS[period.bucket]} name={`Points of the chart, ${BUCKETS[period.bucket].toLowerCase()}`} items={period.buckets.map(bucket => ({ label: BUCKETS[bucket], icon: bucket === period.bucket ? <Icon icon={Tick02Icon} size={16} /> : <></>, onSelect: () => { const other = bucket === period.usual ? null : bucket; set({ per: other }); /* What suits an hour or two says nothing about other periods. */ if (!period.buckets.includes("minute")) keep({ per: other }); } }))} />}
          {canCompare && earlier && <Switch className={styles.compare} label="Compare" aria-label={`Compare with the ${VERSUS[period.versus].toLowerCase()}`} title={period.against ?? undefined} checked={compare} onCheckedChange={on => setCompare(on || null)} />}
        </div>
      </div>
      <MainChart points={line} metric={metric} bars={bars} about={result && base.key !== "rate" ? index => rateText(result, points[index].values, currency) : undefined} compare={compare && canCompare && earlier} before={before} openFrom={openFrom ?? undefined} viewKey={`${base.key}-${period.renews ? "now" : points[0]?.at}-${points.length}`} onZoom={onZoom} opens={opens ? `Double-click to open this ${bucket}` : undefined} marks={marks} onMark={onMark} />
    </div>
  </section></div>;
}
