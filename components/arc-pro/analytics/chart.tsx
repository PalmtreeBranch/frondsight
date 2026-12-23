"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { animate, AnimatePresence, motion, useReducedMotion } from "motion/react";
import { motionTokensV2 as motionTokens } from "@/components/arc/lib/motion-tokens";
import styles from "./analytics.module.css";

/** How a metric is named and written. The screens supply these, so the chart knows nothing about the data. */
export interface Metric { key: string; label: string; unit: "count" | "percent" | "seconds" | "money"; lowerIsBetter?: boolean; format: (value: number) => string; axis: (value: number) => string }

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");
export const instant = { duration: 0 } as const;

/* ------------------------------------------------------------------ Counting values */

/** Counts a number to its new value with tabular numerals; reduced motion swaps it instantly. */
export function CountValue({ value, format }: { value: number; format: (value: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const formatRef = useRef(format);
  const [initial] = useState(() => format(value));
  const reduce = useReducedMotion();
  useEffect(() => { formatRef.current = format; });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (reduce || shown.current === value) { shown.current = value; node.textContent = formatRef.current(value); return; }
    const controls = animate(shown.current, value, {
      duration: motionTokens.duration.standard,
      ease: motionTokens.ease.standard,
      onUpdate: v => { shown.current = v; node.textContent = formatRef.current(v); },
    });
    return () => controls.stop();
  }, [value, reduce]);
  return <span ref={ref}>{initial}</span>;
}

/* ------------------------------------------------------------------ Edge fades */

/** Marks a scroller's cut edges with data attributes so CSS can fade them, without re-rendering. */
export function useEdgeFade<T extends HTMLElement>(axis: "y" | "x" = "y") {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      if (axis === "y") {
        element.toggleAttribute("data-fade-start", element.scrollTop > 1);
        element.toggleAttribute("data-fade-end", element.scrollTop + element.clientHeight < element.scrollHeight - 1);
      } else {
        element.toggleAttribute("data-fade-start", element.scrollLeft > 1);
        element.toggleAttribute("data-fade-end", element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
      }
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    const mutations = new MutationObserver(update);
    mutations.observe(element, { childList: true, subtree: true });
    return () => { element.removeEventListener("scroll", update); observer.disconnect(); mutations.disconnect(); };
  }, [axis]);
  return ref;
}

/* ------------------------------------------------------------------ Chart helpers */

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 14_400, 28_800, 86_400];

/** Round numbers for the axis: whole ones for counts, clock ones for time, and never more than 100% for a share. */
export function niceScale(min: number, max: number, unit: Metric["unit"]) {
  const lo = min < 0 ? min : unit === "percent" ? Math.max(0, min - (max - min) * .8) : 0, raw = (max - lo || 1) / 3;
  const mag = Math.max(unit === "count" ? 1 : 0, 10 ** Math.floor(Math.log10(raw)));
  const step = (unit === "seconds" ? TIME_STEPS : (unit === "count" && mag === 1 ? [1, 2, 3, 4, 5, 10] : [1, 2, 2.5, 5, 10]).map(m => m * mag)).find(s => s >= raw * .9999) ?? raw;
  const ticks = [Math.floor(lo / step + 1e-9) * step], fewest = unit === "count" && max < 3 ? Math.max(2, Math.ceil(max) + 1) : 4;
  while (ticks.length < fewest || ticks[ticks.length - 1] < max - step * 1e-6) ticks.push(ticks[0] + step * ticks.length);
  if (unit === "percent" && max <= 1 && ticks[ticks.length - 1] > 1.0001) return { min: 0, max: 1, ticks: [0, .25, .5, .75, 1] };
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

/** Monotone cubic path: smooth without overshooting past the real data points. */
export const smoothPath = (pts: [number, number][]) => smoothParts(pts).join(" ");
/** The same path with one part per point, so it can be cut where the numbers are not final yet. */
function smoothParts(pts: [number, number][]): string[] {
  if (pts.length < 3) return pts.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1));
  const n = pts.length;
  const slope = pts.slice(1).map(([x, y], i) => (y - pts[i][1]) / (x - pts[i][0]));
  const tangent = pts.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const a = slope[i - 1], b = slope[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  const parts = [`M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`];
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], h = (x1 - x0) / 3;
    parts.push(`C${(x0 + h).toFixed(1)} ${(y0 + tangent[i] * h).toFixed(1)} ${(x1 - h).toFixed(1)} ${(y1 - tangent[i + 1] * h).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`);
  }
  return parts;
}

export interface ChartPoint { label: string; long: string; value: number; /** Missing where the earlier period was over already. */ previous?: number }

const W = 1000;
const H = 240;

/**
 * The main chart: an area for the current period and a dashed line for the earlier one, which `before` names. Hover or arrow keys inspect a
 * day; dragging across the plot (or Shift with the arrows, then Enter) selects days to zoom into. The line is dotted from
 * the point `openFrom`, where the numbers can still change.
 */
export function MainChart({ points, metric, compare, before, viewKey, openFrom, onZoom }: { points: ChartPoint[]; metric: Metric; compare: boolean; before: string; viewKey: string; openFrom?: number; onZoom: (from: number, to: number) => void }) {
  const reduce = useReducedMotion();
  const [active, setActive] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const dragging = useRef(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const descId = useId();
  const [plotWidth, setPlotWidth] = useState(800);
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setPlotWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A new view clears the inspected point. Adjusting state during render rather than in an effect.
  const [lastKey, setLastKey] = useState(viewKey);
  if (lastKey !== viewKey) { setLastKey(viewKey); setActive(null); setDrag(null); }

  const chart = useMemo(() => {
    const values = points.flatMap(p => (compare && p.previous !== undefined ? [p.value, p.previous] : [p.value]));
    const scale = niceScale(Math.min(...values), Math.max(...values), metric.unit);
    const x = (i: number) => (points.length === 1 ? W / 2 : (i / (points.length - 1)) * W);
    const y = (v: number) => H - ((v - scale.min) / (scale.max - scale.min || 1)) * H;
    const line = (key: "value" | "previous") => smoothParts(points.flatMap((p, i): [number, number][] => (p[key] === undefined ? [] : [[x(i), y(p[key])]]))), parts = line("value"), cut = Math.max(0, (openFrom ?? points.length) - 1);
    const open = parts.length > cut + 1 ? [`M${x(cut).toFixed(1)} ${y(points[cut].value).toFixed(1)}`, ...parts.slice(cut + 1)].join(" ") : "";
    return { scale, x, y, current: parts.slice(0, cut + 1).join(" "), open, previous: line("previous").join(" "), area: `${parts.join(" ")} L${W} ${H} L0 ${H} Z` };
  }, [points, compare, metric.unit, openFrom]);

  const indexAt = useCallback((clientX: number) => {
    const box = plotRef.current!.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return Math.round(ratio * (points.length - 1));
  }, [points.length]);

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const i = indexAt(event.clientX);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    setDrag({ from: i, to: i });
    setActive(i);
  };
  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const i = indexAt(event.clientX);
    setActive(i);
    if (dragging.current) setDrag(current => current && { ...current, to: i });
  };
  const onUp = () => {
    if (!dragging.current) return;
    dragging.current = false;
    if (drag && Math.abs(drag.to - drag.from) >= 2) { onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)); setActive(null); }
    setDrag(null);
  };
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const last = points.length - 1;
    if (event.key === "Enter" && drag && Math.abs(drag.to - drag.from) >= 2) { event.preventDefault(); onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)); setDrag(null); return; }
    if (event.key === "Escape" && (drag || active !== null)) { event.preventDefault(); event.stopPropagation(); setDrag(null); setActive(null); return; }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const from = active ?? last;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.min(last, Math.max(0, from + (event.key === "ArrowRight" ? 1 : -1)));
    if (event.shiftKey) setDrag(current => ({ from: current?.from ?? from, to: next }));
    else setDrag(null);
    setActive(next);
  };

  const focus = active === null ? null : points[active];
  // About one date label per 120px, so labels never collide on narrow frames.
  const labelCount = Math.max(2, Math.min(7, Math.floor(plotWidth / 120)));
  const labelEvery = Math.max(1, Math.ceil(points.length / labelCount));
  const left = (i: number) => (chart.x(i) / W) * 100;
  const rescale = reduce ? instant : motionTokens.spring.smooth;
  const was = compare ? focus?.previous : undefined, delta = focus && was ? ((focus.value - was) / was) * 100 : 0;

  return <div className={styles.plot}>
    <div className={styles.yAxis} aria-hidden="true">
      {[...chart.scale.ticks].reverse().map(t => <span key={t}>{metric.axis(t)}</span>)}
    </div>
    <div ref={plotRef} className={styles.chartArea} tabIndex={0} role="img" aria-describedby={descId}
      aria-label={`${metric.label} over time. Arrow keys inspect a point; hold Shift to select a range, then Enter to zoom.`}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onPointerLeave={event => { if (event.pointerType === "mouse" && !dragging.current) setActive(null); }}
      onKeyDown={onKey} onBlur={() => { setActive(null); setDrag(null); }}>
      <div className={styles.grid} aria-hidden="true">{chart.scale.ticks.map(t => <span key={t} />)}</div>
      <AnimatePresence initial={false}>
        <motion.svg key={viewKey} className={styles.svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true"
          initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : motionTokens.duration.standard, ease: motionTokens.ease.standard }}>
          {/* Compare rescales the axis, so the paths morph to the new scale in place instead of snapping. */}
          <motion.path className={styles.area} initial={false} animate={{ d: chart.area }} transition={rescale} />
          <motion.path className={styles.previous} initial={false} animate={{ d: chart.previous, opacity: compare ? 1 : 0 }} transition={rescale} />
          <motion.path className={styles.line} initial={false} animate={{ d: chart.current }} transition={rescale} />
          {chart.open && <motion.path className={styles.line} data-open="" initial={false} animate={{ d: chart.open }} transition={rescale} />}
        </motion.svg>
      </AnimatePresence>
      {drag && drag.from !== drag.to && <span className={styles.selection} style={{ left: `${left(Math.min(drag.from, drag.to))}%`, width: `${left(Math.max(drag.from, drag.to)) - left(Math.min(drag.from, drag.to))}%` }} aria-hidden="true" />}
      {points.length === 1 && <span className={styles.dot} style={{ left: "50%", top: `${(chart.y(points[0].value) / H) * 100}%` }} aria-hidden="true" />}
      {focus && <>
        <span className={styles.crosshair} style={{ left: `${left(active!)}%` }} aria-hidden="true" />
        {was !== undefined && <span className={styles.dotPrevious} style={{ left: `${left(active!)}%`, top: `${(chart.y(was) / H) * 100}%` }} aria-hidden="true" />}
        <span className={styles.dot} style={{ left: `${left(active!)}%`, top: `${(chart.y(focus.value) / H) * 100}%` }} aria-hidden="true" />
        <div className={styles.tooltip} data-side={left(active!) > 55 ? "left" : "right"} style={{ left: `${left(active!)}%` }}>
          <span className={styles.tooltipDate}>{focus.long}{active! >= (openFrom ?? points.length) && ", not over yet"}</span>
          <span className={styles.tooltipRow}><i className={styles.swatch} />{metric.label}<b>{metric.format(focus.value)}</b></span>
          {was !== undefined && <span className={styles.tooltipRow}><i className={styles.swatchPrevious} />{before}<b>{metric.format(was)}</b></span>}
          {was !== undefined && was > 0 && metric.unit !== "percent" && <span className={styles.tooltipDelta} data-good={delta >= 0 !== !!metric.lowerIsBetter ? "" : undefined}>{delta >= 0 ? "+" : ""}{delta.toFixed(1)}% on the {before.toLowerCase()}</span>}
        </div>
      </>}
      <span id={descId} className={styles.srOnly} role="status">{focus ? `${focus.long}${active! >= (openFrom ?? points.length) ? ", not over yet" : ""}: ${metric.format(focus.value)}${was !== undefined ? `, ${before.toLowerCase()} ${metric.format(was)}` : ""}` : ""}</span>
    </div>
    <div className={styles.xAxis} aria-hidden="true">
      {points.map((p, i) => {
        if (i % labelEvery !== 0 && i !== points.length - 1) return null;
        if (i !== points.length - 1 && points.length - 1 - i < labelEvery * .6) return null;
        const pct = left(i);
        return <span key={i} style={{ left: `${pct}%`, transform: `translateX(${i === 0 ? 0 : i === points.length - 1 ? -100 : -50}%)` }}>{p.label}</span>;
      })}
    </div>
  </div>;
}

/** A quiet trend for the detail panel. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const pts = values.map((v, i) => [values.length === 1 ? 150 : (i / (values.length - 1)) * 300, 72 - ((v - min) / (max - min || 1)) * 64] as [number, number]);
  const line = smoothPath(pts);
  return <svg className={styles.spark} viewBox="0 0 300 72" preserveAspectRatio="none" role="img" aria-label={label}>
    <path className={styles.area} d={`${line} L300 72 L0 72 Z`} />
    <path className={styles.line} d={line} />
  </svg>;
}

const watchArcVersion = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-arc-version"] });
  return () => observer.disconnect();
};
/** True unless <html> carries data-arc-version="1", so the overview can add its deeper v2 analytics without touching v1. */
export function useArcV2() {
  return useSyncExternalStore(watchArcVersion, () => document.documentElement.dataset.arcVersion !== "1", () => false);
}
