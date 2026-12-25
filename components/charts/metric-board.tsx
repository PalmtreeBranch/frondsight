"use client";

import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Icon } from "@/components/arc/lib/icons";
import { Switch } from "@/components/arc/switch/switch";
import { useAim, useQuery } from "@/components/app/controls";
import type { Mark } from "@/components/app/series-math.ts";
import type { Result } from "@/lib/aim.ts";
import { count, duration, money, percent, short } from "@/lib/format.ts";
import { BUCKETS, VERSUS, type ChartPeriod } from "@/lib/query/range.ts";
import type { ScaleUnit } from "./chart-math.ts";
import { MainChart, type ChartBars, type Metric } from "./line-bar-chart";
import styles from "./analytics.module.css";

export interface BoardMetric {
  key: string;
  label: string;
  unit: ScaleUnit;
  lowerIsBetter?: boolean;
  hint?: string;
}

export interface BoardPoint {
  label: string;
  long: string;
  day: string;
  values: Record<string, number>;
  previous: Record<string, number>;
}

const oneDecimal = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 1 });

function formatterFor(unit: ScaleUnit, currency: string) {
  if (unit === "percent") return { format: (v: number) => percent(v, 1), axis: (v: number) => `${Math.round(v * 100)}%` };
  if (unit === "seconds") return { format: duration, axis: (v: number) => (v >= 3600 && v % 3600 === 0 ? `${v / 3600}h` : v >= 60 && v % 60 === 0 ? `${v / 60}m` : duration(v)) };
  if (unit === "money") return { format: (v: number) => money(v, currency), axis: short };
  if (unit === "number") return { format: oneDecimal, axis: oneDecimal };
  return { format: count, axis: short };
}

export function Change({
  value,
  previous,
  unit,
  currency,
  lowerIsBetter,
}: {
  value: number;
  previous: number;
  unit: ScaleUnit;
  currency: string;
  lowerIsBetter?: boolean;
}) {
  const diff = value - previous;
  const eps = unit === "seconds" ? 0.5 : unit === "number" ? 0.05 : 0.0005;
  if (Math.abs(diff) < eps) return <span className={styles.delta}>No change</span>;
  const good = diff > 0 !== Boolean(lowerIsBetter);
  const text =
    unit === "percent"
      ? `${Math.abs(diff * 100).toFixed(1)} points`
      : unit === "seconds"
        ? duration(Math.abs(diff))
        : unit !== "number" && previous >= 30 && Math.abs(diff) < previous * 10
          ? percent(Math.abs(diff) / previous)
          : formatterFor(unit, currency).format(Math.abs(diff));
  return (
    <span className={styles.delta} data-good={good ? "" : undefined} data-bad={good ? undefined : ""}>
      {diff > 0 ? "+" : "−"}
      {text}
    </span>
  );
}

const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

function MetricStrip({
  name,
  items,
  chosen,
  columns,
  totals,
  previous,
  tone,
  currency,
  tab,
  onChoose,
}: {
  name: string;
  items: BoardMetric[];
  chosen: string;
  columns: number;
  totals: Record<string, number>;
  previous: Record<string, number> | string | null;
  tone?: "bars";
  currency: string;
  tab: { id: (key: string) => string; controls: string };
  onChoose: (key: string) => void;
}) {
  const activeIdx = items.findIndex(item => item.key === chosen);
  const last = items.length - 1;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === "ArrowRight" ? (activeIdx + 1) % items.length
      : event.key === "ArrowLeft" ? (activeIdx + last) % items.length
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : -1;
    if (next < 0) return;
    event.preventDefault();
    onChoose(items[next].key);
    const tile = event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next];
    tile?.focus({ preventScroll: true });
    tile?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  return (
    <div className={styles.kpiStrip}>
      <div
        className={styles.kpis}
        role="tablist"
        aria-label={name}
        data-tone={tone}
        onKeyDown={onKeyDown}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(136px, 1fr))` }}
      >
        {items.map(({ key, label, unit, lowerIsBetter, hint }, i) => {
          const val = totals[key];
          const prev = previous && typeof previous === "object" ? previous[key] : undefined;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              id={tab.id(key)}
              aria-selected={i === activeIdx}
              aria-controls={tab.controls}
              tabIndex={i === Math.max(0, activeIdx) ? 0 : -1}
              className={styles.kpi}
              title={hint}
              onClick={() => onChoose(key)}
            >
              <span className={styles.kpiLabel}>{label}</span>
              <span className={styles.kpiValue}>{val === undefined ? "–" : formatterFor(unit, currency).format(val)}</span>
              {previous === null ? null : typeof previous === "string" ? (
                <span className={styles.delta}>{previous}</span>
              ) : val === undefined || prev === undefined ? (
                <span className={styles.delta}>&nbsp;</span>
              ) : (
                <Change value={val} previous={prev} unit={unit} currency={currency} lowerIsBetter={lowerIsBetter} />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Share of visitors who reached a result, excluding imported historical counts that lack conversion attribution. */
export const rateOf = (result: Pick<Result, "unit"> & { key: string }, values: Record<string, number>) => {
  const visitors = (values.visitors ?? 0) - (values.imported ?? 0);
  return visitors > 0 ? (values[result.key] ?? 0) / visitors : null;
};

export const rateText = (result: Result, values: Record<string, number>, currency: string) => {
  const rate = rateOf(result, values);
  if (rate === null || rate < 0 || (result.unit === "count" && rate > 1)) return null;
  return result.unit === "money" ? `${money(Math.round(rate * 100) / 100, currency)} per visitor` : `${percent(rate, 1)} of visitors`;
};

export function MetricBoard({
  label,
  metrics,
  results = [],
  aim = null,
  totals,
  previousTotals,
  points,
  period,
  currency = "EUR",
  canCompare = true,
  before = VERSUS[period.versus],
  nothing = "No earlier data",
  openFrom = period.running ? points.length - 1 : null,
  tools,
  marks,
  onMark,
}: {
  label: string;
  metrics: BoardMetric[];
  results?: Result[];
  aim?: string | null;
  totals: Record<string, number>;
  previousTotals: Record<string, number>;
  points: BoardPoint[];
  period: ChartPeriod;
  currency?: string;
  canCompare?: boolean;
  before?: string;
  nothing?: string;
  openFrom?: number | null;
  tools?: ReactNode;
  marks?: Mark[];
  onMark?: (from: number, to: number) => void;
}) {
  const uid = useId();
  const { search, set } = useQuery();
  const [result, chooseResult] = useAim(results, aim);
  const [chosen, setChosen] = useState(metrics[0].key);
  const [compare, setCompare] = useState(false);

  const rateMetric = useMemo<BoardMetric | null>(
    () =>
      !result
        ? null
        : result.unit === "money"
          ? { key: "rate", label: "Per visitor", unit: "money", hint: `${result.label}, divided by visitors` }
          : { key: "rate", label: "Conversion", unit: "percent", hint: `${result.label}, for every hundred visitors` },
    [result],
  );
  const lines = useMemo(() => (rateMetric ? [...metrics, rateMetric] : metrics), [metrics, rateMetric]);
  const base = lines.find(item => item.key === chosen) ?? lines[0];

  const held = period.versus !== "none";
  const earlier = held && Object.values(previousTotals).some(Boolean);

  const withRate = (values: Record<string, number>) => {
    const each = result ? rateOf(result, values) : null;
    if (each === null || (result!.unit === "count" && each > 1)) return values;
    return { ...values, rate: result!.unit === "money" ? Math.round(each * 100) / 100 : each };
  };

  const metric = useMemo<Metric>(() => ({ ...base, ...formatterFor(base.unit, currency) }), [base, currency]);
  const line = useMemo(() => {
    const read = (values: Record<string, number>) =>
      base.key === "rate" && result ? Math.max(0, rateOf(result, values) ?? 0) : values[base.key];
    return points.map(point => ({
      label: point.label,
      long: point.long,
      value: read(point.values) ?? 0,
      previous: Object.keys(point.previous).length ? read(point.previous) : undefined,
    }));
  }, [points, base.key, result]);

  const bars = useMemo<ChartBars | undefined>(
    () =>
      result && {
        label: result.label,
        unit: result.unit,
        ...formatterFor(result.unit, currency),
        parts: result.parts?.map(part => part.label) ?? [result.label],
        points: points.map(({ values, previous }) => ({
          total: values[result.key] ?? 0,
          parts: result.parts?.map(part => values[part.key] ?? 0) ?? [values[result.key] ?? 0],
          previous: previous[result.key],
        })),
      },
    [points, result, currency],
  );

  const canZoom = period.first !== period.last && points.length > 3;
  const onZoom = (a: number, b: number) => {
    const { bucket, first, last } = period;
    const from = points[a].day < first ? first : points[a].day;
    const next = points[b + 1]?.day;
    const to = bucket === "hour" || bucket === "day" ? points[b].day : next ? dayBefore(next) : last;
    if (canZoom && (from > first || to < last)) set({ range: "custom", from, to, per: null });
  };

  const stripProps = {
    columns: Math.max(lines.length, results.length),
    totals: withRate(totals),
    previous: !held ? null : earlier ? withRate(previousTotals) : nothing,
    currency,
    tab: { id: (key: string) => `${uid}-${key}`, controls: `${uid}-chart` },
  };
  const showTabs = lines.length > 1 || results.length > 0;

  return (
    <div className={styles.screen}>
      <section className={styles.chartCard} aria-label={label}>
        {showTabs && (
          <div className={styles.strips}>
            <MetricStrip {...stripProps} name={results.length ? "Drawn as a line" : "Metric"} items={lines} chosen={base.key} onChoose={setChosen} />
            {result && <MetricStrip {...stripProps} name="Drawn as bars, and shown in the lists" items={results} chosen={result.key} tone="bars" onChoose={chooseResult} />}
          </div>
        )}
        <div className={styles.chartBody} id={`${uid}-chart`} role={showTabs ? "tabpanel" : undefined} aria-labelledby={showTabs ? `${uid}-${base.key}` : undefined}>
          <div className={styles.chartHead}>
            <div className={styles.legend}>
              {!showTabs && (
                <>
                  <span className={styles.heroValue}>{metric.format(totals[base.key] ?? 0)}</span>
                  {earlier && <Change value={totals[base.key] ?? 0} previous={previousTotals[base.key] ?? 0} unit={base.unit} currency={currency} lowerIsBetter={base.lowerIsBetter} />}
                  <span>{base.label.toLowerCase()} in this period</span>
                </>
              )}
              {bars && (
                <>
                  <span className={styles.key}><i className={styles.swatch} />{base.label}</span>
                  {bars.parts.map((name, k) =>
                    k && !bars.points.some(point => point.parts[k]) ? null : (
                      <span key={name} className={styles.key}><i className={styles.barSwatch} data-part={k} />{name}</span>
                    ),
                  )}
                </>
              )}
              {earlier && (
                <span className={styles.prevNote}>
                  {before} <b>{metric.format(stripProps.previous && typeof stripProps.previous === "object" ? stripProps.previous[base.key] ?? 0 : 0)}</b>
                </span>
              )}
            </div>
            <div className={styles.chartTools}>
              {search.get("range") === "custom" ? (
                <Button variant="ghost" size="sm" onClick={() => set({ range: null, from: null, to: null })}>Reset period</Button>
              ) : (
                canZoom && <span className={styles.chartHint}>Drag across the chart to zoom</span>
              )}
              {tools}
              {period.buckets.length > 1 && (
                <DropdownMenu
                  label={BUCKETS[period.bucket]}
                  name={`Points of the chart, ${BUCKETS[period.bucket].toLowerCase()}`}
                  items={period.buckets.map(bucket => ({
                    label: BUCKETS[bucket],
                    icon: bucket === period.bucket ? <Icon icon={Tick02Icon} size={16} /> : <></>,
                    onSelect: () => set({ per: bucket }),
                  }))}
                />
              )}
              {canCompare && earlier && (
                <Switch className={styles.compare} label="Compare" aria-label={`Compare with the ${VERSUS[period.versus].toLowerCase()}`} checked={compare} onCheckedChange={setCompare} />
              )}
            </div>
          </div>
          <MainChart
            points={line}
            metric={metric}
            bars={bars}
            about={result && base.key !== "rate" ? index => rateText(result, points[index].values, currency) : undefined}
            compare={compare && canCompare && earlier}
            before={before}
            openFrom={openFrom ?? undefined}
            viewKey={`${base.key}-${points[0]?.day}-${points.length}`}
            onZoom={onZoom}
            marks={marks}
            onMark={onMark}
          />
        </div>
      </section>
    </div>
  );
}
