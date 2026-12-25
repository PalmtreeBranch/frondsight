"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Marks } from "@/components/app/chart-marks";
import type { Mark } from "@/components/app/series-math.ts";
import { niceScale, roundTop, smoothParts, type ScaleUnit } from "./chart-math.ts";
import styles from "./analytics.module.css";

export interface Metric {
  key: string;
  label: string;
  unit: ScaleUnit;
  lowerIsBetter?: boolean;
  format: (value: number) => string;
  axis: (value: number) => string;
}

export interface ChartPoint {
  label: string;
  long: string;
  value: number;
  previous?: number;
}

export interface ChartBars {
  label: string;
  unit: ScaleUnit;
  format: (value: number) => string;
  axis: (value: number) => string;
  parts: string[];
  points: { total: number; parts: number[]; previous?: number }[];
}

const VIEW_W = 1000;
const VIEW_H = 240;
const BAR_H = 72;

function buildBarPaths(bars: ChartBars, width: number) {
  const slot = width / Math.max(1, bars.points.length);
  const barW = Math.min(24, slot > 6 ? slot - 2 : slot * 0.7);
  const all = bars.points.flatMap(point => [point.total, ...point.parts, point.previous ?? 0]);
  const maxPos = Math.max(
    0,
    ...bars.points.map(point => point.parts.reduce((sum, p) => sum + Math.max(0, p), 0)),
    ...bars.points.map(point => point.previous ?? 0),
  );
  const minVal = Math.min(0, ...all);
  const top = maxPos || !minVal ? roundTop(maxPos, bars.unit) : 0;
  const span = top - minVal || 1;
  const yOf = (v: number) => ((top - v) / span) * BAR_H;
  const zeroY = yOf(0);
  const fmt = (v: number) => v.toFixed(1);
  const paths = bars.parts.map(() => "");
  let marks = "";

  bars.points.forEach((point, i) => {
    const cx = (i + 0.5) * slot;
    const x0 = cx - barW / 2;
    const x1 = cx + barW / 2;
    const lastPos = point.parts.findLastIndex(part => part > 0);
    let cursorUp = zeroY;

    point.parts.forEach((part, k) => {
      if (!part) return;
      const h = Math.max(1.5, (Math.abs(part) / span) * BAR_H);
      const sign = part > 0 ? 1 : -1;
      const from = part > 0 ? cursorUp - (cursorUp < zeroY && h > 4 ? 2 : 0) : zeroY;
      const to = part > 0 ? cursorUp - h : zeroY + h;
      const r = part < 0 || k === lastPos ? Math.min(4, barW / 2, Math.abs(from - to)) : 0;
      paths[k] += `M${fmt(x0)} ${fmt(from)}V${fmt(to + sign * r)}${r ? `Q${fmt(x0)} ${fmt(to)} ${fmt(x0 + r)} ${fmt(to)}` : ""}H${fmt(x1 - r)}${r ? `Q${fmt(x1)} ${fmt(to)} ${fmt(x1)} ${fmt(to + sign * r)}` : ""}V${fmt(from)}Z`;
      if (part > 0) cursorUp = to;
    });
    if (point.previous) marks += `M${fmt(x0 - 1)} ${fmt(yOf(point.previous))}H${fmt(x1 + 1)}`;
  });

  const tickVals = [...new Set([top, 0, ...(zeroY < BAR_H * 0.75 ? [minVal] : [])])];
  return {
    parts: paths,
    marks,
    ticks: tickVals.map(value => ({ value, top: (yOf(value) / BAR_H) * 100 })),
    zero: (zeroY / BAR_H) * 100,
    empty: !all.some(Boolean),
  };
}

export function MainChart({
  points,
  metric,
  bars,
  about,
  compare,
  before,
  viewKey,
  openFrom,
  onZoom,
  marks,
  onMark,
}: {
  points: ChartPoint[];
  metric: Metric;
  bars?: ChartBars;
  about?: (index: number) => string | null;
  compare: boolean;
  before: string;
  viewKey: string;
  openFrom?: number;
  onZoom: (from: number, to: number) => void;
  marks?: Mark[];
  onMark?: (from: number, to: number) => void;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const dragging = useRef(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const descId = useId();
  const [plotWidth, setPlotWidth] = useState(800);

  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    setPlotWidth(el.clientWidth || 800);
    const obs = new ResizeObserver(([entry]) => setPlotWidth(entry.contentRect.width || 800));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const [lastKey, setLastKey] = useState(viewKey);
  if (lastKey !== viewKey) {
    setLastKey(viewKey);
    setActive(null);
    setDrag(null);
  }

  const hasBars = Boolean(bars);
  const geom = useMemo(() => {
    const vals = points.flatMap(p => (compare && p.previous !== undefined ? [p.value, p.previous] : [p.value]));
    const scale = niceScale(Math.min(...vals, 0), Math.max(...vals, 0), metric.unit);
    const xOf = (i: number) => (points.length <= 1 ? VIEW_W / 2 : hasBars ? ((i + 0.5) / points.length) * VIEW_W : (i / (points.length - 1)) * VIEW_W);
    const yOf = (v: number) => VIEW_H - ((v - scale.min) / (scale.max - scale.min || 1)) * VIEW_H;
    const makeParts = (key: "value" | "previous") =>
      smoothParts(points.flatMap((p, i): [number, number][] => (p[key] === undefined ? [] : [[xOf(i), yOf(p[key])]])));
    const segments = makeParts("value");
    const splitAt = Math.max(0, (openFrom ?? points.length) - 1);
    const open =
      segments.length > splitAt + 1
        ? [`M${xOf(splitAt).toFixed(1)} ${yOf(points[splitAt].value).toFixed(1)}`, ...segments.slice(splitAt + 1)].join(" ")
        : "";
    const area = points.length
      ? `${segments.join(" ")} L${xOf(points.length - 1).toFixed(1)} ${VIEW_H} L${xOf(0).toFixed(1)} ${VIEW_H} Z`
      : "";
    return { scale, xOf, yOf, current: segments.slice(0, splitAt + 1).join(" "), open, previous: makeParts("previous").join(" "), area };
  }, [points, compare, metric.unit, openFrom, hasBars]);

  const band = useMemo(
    () => bars && buildBarPaths(compare ? bars : { ...bars, points: bars.points.map(({ total, parts }) => ({ total, parts })) }, plotWidth),
    [bars, compare, plotWidth],
  );

  const indexAt = useCallback(
    (clientX: number) => {
      const box = plotRef.current!.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - box.left) / (box.width || 1)));
      return hasBars ? Math.min(points.length - 1, Math.floor(ratio * points.length)) : Math.round(ratio * Math.max(0, points.length - 1));
    },
    [points.length, hasBars],
  );

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !points.length) return;
    const idx = indexAt(event.clientX);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    setDrag({ from: idx, to: idx });
    setActive(idx);
  };

  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!points.length) return;
    const idx = indexAt(event.clientX);
    setActive(idx);
    if (dragging.current) setDrag(prev => (prev ? { ...prev, to: idx } : prev));
  };

  const onUp = () => {
    if (!dragging.current) return;
    dragging.current = false;
    if (drag && Math.abs(drag.to - drag.from) >= 2) {
      onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to));
      setActive(null);
    }
    setDrag(null);
  };

  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!points.length) return;
    const last = points.length - 1;
    if (event.key === "Enter" && drag && Math.abs(drag.to - drag.from) >= 2) {
      event.preventDefault();
      onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to));
      setDrag(null);
      return;
    }
    if (event.key === "Escape" && (drag || active !== null)) {
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
      setActive(null);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const start = active ?? last;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.min(last, Math.max(0, start + (event.key === "ArrowRight" ? 1 : -1)));
    if (event.shiftKey) setDrag(prev => ({ from: prev?.from ?? start, to: next }));
    else setDrag(null);
    setActive(next);
  };

  const focus = active === null ? null : points[active] ?? null;
  const labelCount = Math.max(2, Math.min(7, Math.floor(plotWidth / 120)));
  const labelEvery = Math.max(1, Math.ceil(points.length / labelCount));
  const leftPct = (i: number) => (geom.xOf(i) / VIEW_W) * 100;
  const prevVal = compare ? focus?.previous : undefined;
  const delta = focus && prevVal ? ((focus.value - prevVal) / prevVal) * 100 : 0;
  const bar = active === null ? undefined : bars?.points[active];
  const barPrev = compare ? bar?.previous : undefined;
  const isOpen = active !== null && active >= (openFrom ?? points.length);
  const extraText = active === null ? null : about?.(active);
  const splitParts =
    bars && bar && bars.parts.length > 1
      ? bars.parts.flatMap((label, k) => (bar.parts[k] ? [{ label, k, value: bar.parts[k] }] : []))
      : [];

  return (
    <div className={styles.plot} data-bars={bars ? "" : undefined} data-marks={marks?.length ? "" : undefined}>
      {marks?.length && onMark ? <Marks marks={marks} points={points} width={plotWidth} left={i => (leftPct(i) / 100) * plotWidth} onMark={onMark} /> : null}
      <div className={styles.yAxes} aria-hidden="true">
        <div className={styles.yAxis}>
          {[...geom.scale.ticks].reverse().map(t => (
            <span key={t}>{metric.axis(t)}</span>
          ))}
        </div>
        {band && (
          <div className={styles.yBars}>
            {band.ticks.map(tick => (
              <span key={tick.value} style={{ top: `${tick.top}%` }}>{bars!.axis(tick.value)}</span>
            ))}
          </div>
        )}
      </div>

      <div
        ref={plotRef}
        className={styles.chartArea}
        tabIndex={0}
        role="img"
        aria-describedby={descId}
        aria-label={`${metric.label}${bars ? ` and ${bars.label.toLowerCase()}` : ""} over time. Arrow keys inspect a point; hold Shift to select a range, then Enter to zoom.`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={event => {
          if (event.pointerType === "mouse" && !dragging.current) setActive(null);
        }}
        onKeyDown={onKey}
        onBlur={() => {
          setActive(null);
          setDrag(null);
        }}
      >
        <div className={styles.linePlot}>
          <div className={styles.grid} aria-hidden="true">
            {geom.scale.ticks.map(t => <span key={t} />)}
          </div>
          <svg className={styles.svg} viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" aria-hidden="true">
            {geom.area && <path className={styles.area} d={geom.area} />}
            {compare && geom.previous && <path className={styles.previous} d={geom.previous} />}
            {geom.current && <path className={styles.line} d={geom.current} />}
            {geom.open && <path className={styles.line} data-open="" d={geom.open} />}
          </svg>
          {points.length === 1 && <span className={styles.dot} style={{ left: "50%", top: `${(geom.yOf(points[0].value) / VIEW_H) * 100}%` }} aria-hidden="true" />}
          {prevVal !== undefined && active !== null && (
            <span className={styles.dotPrevious} style={{ left: `${leftPct(active)}%`, top: `${(geom.yOf(prevVal) / VIEW_H) * 100}%` }} aria-hidden="true" />
          )}
          {focus && active !== null && (
            <span className={styles.dot} style={{ left: `${leftPct(active)}%`, top: `${(geom.yOf(focus.value) / VIEW_H) * 100}%` }} aria-hidden="true" />
          )}
        </div>

        {band && (
          <div className={styles.barPlot} aria-hidden="true">
            <span className={styles.barTop} />
            <span className={styles.barZero} style={{ top: `${band.zero}%` }} />
            {band.empty ? (
              <span className={styles.barEmpty}>Nothing in this period</span>
            ) : (
              <svg className={styles.svg} viewBox={`0 0 ${plotWidth} ${BAR_H}`} preserveAspectRatio="none">
                {band.parts.map((path, k) => (path ? <path key={k} className={styles.barPart} data-part={k} d={path} /> : null))}
                {band.marks && <path className={styles.barMark} d={band.marks} />}
              </svg>
            )}
          </div>
        )}

        {drag && drag.from !== drag.to && (
          <span
            className={styles.selection}
            style={{
              left: `${leftPct(Math.min(drag.from, drag.to))}%`,
              width: `${leftPct(Math.max(drag.from, drag.to)) - leftPct(Math.min(drag.from, drag.to))}%`,
            }}
            aria-hidden="true"
          />
        )}

        {focus && active !== null && (
          <>
            <span className={styles.crosshair} style={{ left: `${leftPct(active)}%` }} aria-hidden="true" />
            <div className={styles.tooltip} data-side={leftPct(active) > 55 ? "left" : "right"} style={{ left: `${leftPct(active)}%` }}>
              <span className={styles.tooltipDate}>
                {focus.long}
                {isOpen && ", not over yet"}
              </span>
              <span className={styles.tooltipRow}>
                <i className={styles.swatch} />
                {metric.label}
                <b>{metric.format(focus.value)}</b>
              </span>
              {prevVal !== undefined && (
                <span className={styles.tooltipRow}>
                  <i className={styles.swatchPrevious} />
                  {before}
                  <b>{metric.format(prevVal)}</b>
                </span>
              )}
              {prevVal !== undefined && prevVal > 0 && metric.unit !== "percent" && (
                <span className={styles.tooltipDelta} data-good={delta >= 0 !== Boolean(metric.lowerIsBetter) ? "" : undefined}>
                  {delta >= 0 ? "+" : ""}
                  {delta.toFixed(1)}% on the {before.toLowerCase()}
                </span>
              )}
              {splitParts.map(part => (
                <span key={part.k} className={styles.tooltipRow}>
                  <i className={styles.barSwatch} data-part={part.k} />
                  {part.label}
                  <b>{bars!.format(part.value)}</b>
                </span>
              ))}
              {bar && splitParts.length !== 1 && (
                <span className={styles.tooltipRow}>
                  <i className={styles.barSwatch} data-part={splitParts.length ? "none" : 0} />
                  {bars!.label}
                  <b>{bars!.format(bar.total)}</b>
                </span>
              )}
              {barPrev !== undefined && (
                <span className={styles.tooltipRow}>
                  <i className={styles.swatchPrevious} />
                  {before}
                  <b>{bars!.format(barPrev)}</b>
                </span>
              )}
              {extraText && <span className={styles.tooltipDate}>{extraText}</span>}
            </div>
          </>
        )}

        <span id={descId} className={styles.srOnly} role="status">
          {focus
            ? `${focus.long}${isOpen ? ", not over yet" : ""}: ${bars ? `${metric.label} ` : ""}${metric.format(focus.value)}${prevVal !== undefined ? `, ${before.toLowerCase()} ${metric.format(prevVal)}` : ""}${bar ? `. ${bars!.label} ${bars!.format(bar.total)}${barPrev !== undefined ? `, ${before.toLowerCase()} ${bars!.format(barPrev)}` : ""}` : ""}${extraText ? `. ${extraText}` : ""}`
            : ""}
        </span>
      </div>

      <div className={styles.xAxis} aria-hidden="true">
        {points.map((p, i) => {
          if (i % labelEvery !== 0 && i !== points.length - 1) return null;
          if (i !== points.length - 1 && points.length - 1 - i < labelEvery * 0.6) return null;
          const pct = leftPct(i);
          return (
            <span key={i} style={{ left: `${pct}%`, transform: `translateX(${pct < 4 ? 0 : pct > 96 ? -100 : -50}%)` }}>
              {p.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
