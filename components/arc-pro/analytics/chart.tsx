"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { animate, AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/arc/button/button";
import { motionTokensV2 as motionTokens } from "@/components/arc/lib/motion-tokens";
import { Marks } from "@/components/app/chart-marks";
import type { Mark } from "@/components/app/series-math.ts";
import styles from "./analytics.module.css";

/** How a metric is named and written. The screens supply these, so the chart knows nothing about the data. */
export interface Metric { key: string; label: string; unit: "count" | "number" | "percent" | "seconds" | "money" | "times"; lowerIsBetter?: boolean; format: (value: number) => string; axis: (value: number) => string }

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

/** Round numbers for the axis: whole ones for counts, clock ones for time, and never more than 100% for a share. `steps` is about how many there are. */
export function niceScale(min: number, max: number, unit: Metric["unit"], steps = 3) {
  const lo = min < 0 ? min : unit === "percent" ? Math.max(0, min - (max - min) * .8) : 0, raw = (max - lo || 1) / steps;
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
export function smoothParts(pts: [number, number][]): string[] {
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

export interface ChartPoint { label: string; long: string; value: number; /** Nobody can know it here. It is drawn at the bottom and said to be unknown. */ unknown?: boolean; /** Its days have no number at all, so the line stops before it. */ gap?: boolean; /** Missing where the earlier period was over already. */ previous?: number }

/** What stands as bars beneath the line, on a scale of its own. The parts of a bar stack from the bottom up, and what is less than nothing hangs down. */
export interface ChartBars { label: string; unit: Metric["unit"]; format: (value: number) => string; axis: (value: number) => string; parts: string[]; points: { total: number; parts: number[]; previous?: number }[] }

/** A line in the box of a point. `brief` ones stand beside the pointer as well, because the picture does not show them. */
export interface Fact { key: string; label: string; value: string; /** Null when nothing is known of the time before. */ was: string | null; brief: boolean }

const W = 1000;
const H = 240;
const BAND = 72;

/** The top of the bars: the next round number, and a whole one for things that are counted. */
export function roundTop(max: number, unit: Metric["unit"]) {
  if (max <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(max) + 1e-9), top = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(step => step * mag).find(step => step >= max * .9999) ?? max;
  return unit === "count" ? Math.max(1, Math.ceil(top)) : top;
}

/** One path for each part, and one for the marks of the earlier period, all in pixels of a band that is `width` wide. */
function barPaths(bars: ChartBars, width: number) {
  const slot = width / bars.points.length, wide = Math.min(24, slot > 6 ? slot - 2 : slot * .7), all = bars.points.flatMap(point => [point.total, ...point.parts, point.previous ?? 0]);
  const highest = Math.max(0, ...bars.points.map(point => point.parts.reduce((sum, part) => sum + Math.max(0, part), 0)), ...bars.points.map(point => point.previous ?? 0)), bottom = Math.min(0, ...all), top = highest || !bottom ? roundTop(highest, bars.unit) : 0;
  const y = (value: number) => ((top - value) / (top - bottom)) * BAND, zero = y(0), parts = bars.parts.map(() => ""), n = (value: number) => value.toFixed(1);
  let marks = "";
  bars.points.forEach((point, i) => {
    const middle = (i + .5) * slot, x0 = middle - wide / 2, x1 = middle + wide / 2, last = point.parts.findLastIndex(part => part > 0);
    let up = zero;
    point.parts.forEach((part, k) => {
      if (!part) return;
      // Next to nothing is drawn as something. Between two parts there is a gap, as long as there is room for one.
      const high = Math.max(1.5, Math.abs(part) / (top - bottom) * BAND), sign = part > 0 ? 1 : -1, from = part > 0 ? up - (up < zero && high > 4 ? 2 : 0) : zero, to = part > 0 ? up - high : zero + high, r = part < 0 || k === last ? Math.min(4, wide / 2, Math.abs(from - to)) : 0;
      parts[k] += `M${n(x0)} ${n(from)}V${n(to + sign * r)}${r ? `Q${n(x0)} ${n(to)} ${n(x0 + r)} ${n(to)}` : ""}H${n(x1 - r)}${r ? `Q${n(x1)} ${n(to)} ${n(x1)} ${n(to + sign * r)}` : ""}V${n(from)}Z`;
      if (part > 0) up = to;
    });
    if (point.previous) marks += `M${n(x0 - 1)} ${n(y(point.previous))}H${n(x1 + 1)}`;
  });
  return { parts, marks, ticks: [...new Set([top, 0, ...(zero < BAND * .75 ? [bottom] : [])])].map(value => ({ value, top: (y(value) / BAND) * 100 })), zero: (zero / BAND) * 100, empty: !all.some(Boolean) };
}

/**
 * The main chart: an area for the current period and a dashed line for the earlier one, which `before` names. Hover or arrow keys inspect a
 * point; dragging across the plot (or Shift with the arrows, then Enter) selects some to zoom into, and a click (or Enter alone)
 * opens a box with all `facts` of the point, which stays until it is closed, so that a picture can be taken. From there, or with a
 * double click, the page goes to that point alone, where `only` says so. The line is dotted from
 * the point `openFrom`, where the numbers can still change. `bars` stand beneath it in a band of their own, so that neither
 * needs a second axis.
 */
export function MainChart({ points, metric, bars, facts, compare, before, viewKey, openFrom, onZoom, only, onNote, onDay, remark, marks, onMark, turns = [], none }: { /** Said in place of the line when no point has a number. */ none?: string; /** Where it is counted in another way from one point on, and what is said there. */ turns?: { at: number; text: string }[]; points: ChartPoint[]; metric: Metric; bars?: ChartBars; facts?: (index: number) => Fact[]; compare: boolean; before: string; viewKey: string; openFrom?: number; onZoom: (from: number, to: number) => void; /** The button that leads to one point alone, when that is possible. */ only?: string; /** Opens everything about the days of a point. */ onDay?: (index: number) => void; /** What was unusual about a point, in a sentence. */ remark?: (index: number) => string | undefined; onNote?: (index: number) => void; /** What happened, in a row above the plot. */ marks?: Mark[]; onMark?: (from: number, to: number) => void }) {
  const reduce = useReducedMotion();
  const [active, setActive] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [held, setHeld] = useState<number | null>(null), box = useRef<HTMLDivElement>(null), whole = useRef<HTMLDivElement>(null);
  const dragging = useRef(false), began = useRef(0);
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
  if (lastKey !== viewKey) { setLastKey(viewKey); setActive(null); setDrag(null); setHeld(null); }
  const close = useCallback(() => { setHeld(null); plotRef.current?.focus({ preventScroll: true }); }, []);
  // On a phone it stands below the chart, which may be out of sight.
  useEffect(() => { if (held !== null) box.current?.scrollIntoView({ block: "nearest" }); }, [held]);
  // A click beside the chart closes the box. Within it, a click on another point opens the box of that one.
  useEffect(() => {
    if (held === null) return;
    const beside = (event: PointerEvent) => { if (!whole.current?.contains(event.target as Node)) setHeld(null); };
    document.addEventListener("pointerdown", beside);
    return () => document.removeEventListener("pointerdown", beside);
  }, [held]);

  const chart = useMemo(() => {
    const values = points.flatMap(p => (compare && p.previous !== undefined ? [p.value, p.previous] : [p.value]));
    const scale = niceScale(Math.min(...values), Math.max(...values), metric.unit);
    // With bars, a point stands over the middle of its bar.
    const x = (i: number) => (points.length === 1 ? W / 2 : bars ? ((i + .5) / points.length) * W : (i / (points.length - 1)) * W);
    const y = (v: number) => H - ((v - scale.min) / (scale.max - scale.min || 1)) * H;
    const line = (key: "value" | "previous") => smoothParts(points.flatMap((p, i): [number, number][] => (p[key] === undefined ? [] : [[x(i), y(p[key])]])));
    // Stretches of points that have a number, the first and the last one of each.
    const runs = points.reduce<[number, number][]>((all, { gap }, i) => { const last = all.at(-1); if (gap) return all; if (last && last[1] === i - 1) last[1] = i; else all.push([i, i]); return all; }, []);
    const parts = points.map(() => ""), areas: string[] = [];
    for (const [first, last] of runs) {
      smoothParts(points.slice(first, last + 1).map(({ value }, i) => [x(first + i), y(value)])).forEach((part, i) => { parts[first + i] = part; });
      // Alone between two gaps, a number has no line that leads to it.
      if (first === last && points.length > 1) parts[first] = `M${(x(first) - 3).toFixed(1)} ${y(points[first].value).toFixed(1)}h6`;
      areas.push(`${parts.slice(first, last + 1).join(" ")} L${x(last).toFixed(1)} ${H} L${x(first).toFixed(1)} ${H} Z`);
    }
    const cut = Math.max(0, (openFrom ?? points.length) - 1);
    const open = parts.length > cut + 1 && !points[cut].gap ? [`M${x(cut).toFixed(1)} ${y(points[cut].value).toFixed(1)}`, ...parts.slice(cut + 1)].join(" ") : "";
    return { scale, x, y, current: parts.slice(0, cut + 1).join(" "), open, previous: line("previous").join(" "), area: areas.join(" ") };
  }, [points, compare, metric.unit, openFrom, !bars]); // eslint-disable-line react-hooks/exhaustive-deps
  const band = useMemo(() => bars && barPaths(compare ? bars : { ...bars, points: bars.points.map(({ total, parts }) => ({ total, parts })) }, plotWidth), [bars, compare, plotWidth]);

  const indexAt = useCallback((clientX: number) => {
    const box = plotRef.current!.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return bars ? Math.min(points.length - 1, Math.floor(ratio * points.length)) : Math.round(ratio * (points.length - 1));
  }, [points.length, !bars]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const i = indexAt(event.clientX);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true; began.current = event.clientX;
    setDrag({ from: i, to: i });
    setActive(i);
  };
  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const i = indexAt(event.clientX);
    setActive(i);
    if (dragging.current) setDrag(current => current && { ...current, to: i });
  };
  const onUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    // Two points that lie far apart are meant as well. Close together it may have been a hand that shook.
    if (drag && (Math.abs(drag.to - drag.from) >= 2 || (drag.to !== drag.from && Math.abs(event.clientX - began.current) >= 24))) { onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)); setActive(null); setHeld(null); }
    // A second click on the point closes its box again.
    else if (facts) { const i = indexAt(event.clientX); setHeld(held === i ? null : i); }
    setDrag(null);
  };
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const last = points.length - 1;
    if (event.key === "Enter" && drag && drag.to !== drag.from) { event.preventDefault(); onZoom(Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)); setDrag(null); return; }
    if (event.key === "Enter" && facts && active !== null) { event.preventDefault(); const at = active; setHeld(at); requestAnimationFrame(() => box.current?.querySelector("button")?.focus({ preventScroll: true })); return; }
    if (event.key === "Escape" && (drag || active !== null || held !== null)) { event.preventDefault(); event.stopPropagation(); setDrag(null); setActive(null); setHeld(null); return; }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const from = active ?? last;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.min(last, Math.max(0, from + (event.key === "ArrowRight" ? 1 : -1)));
    if (event.shiftKey) setDrag(current => ({ from: current?.from ?? from, to: next }));
    else setDrag(null);
    setActive(next);
  };

  // While a box is open the pointer moves over the chart without another one beside it.
  const spot = held !== null && held < points.length ? held : active, focus = spot === null ? null : points[spot];
  // About one date label per 120px, so labels never collide on narrow frames.
  const labelCount = Math.max(2, Math.min(7, Math.floor(plotWidth / 120)));
  const labelEvery = Math.max(1, Math.ceil(points.length / labelCount));
  const left = (i: number) => (chart.x(i) / W) * 100;
  const strange = spot === null ? undefined : remark?.(spot);
  const rescale = reduce ? instant : motionTokens.spring.smooth;
  const was = compare ? focus?.previous : undefined, delta = focus && !focus.unknown && was ? ((focus.value - was) / was) * 100 : 0;
  const bar = spot === null ? undefined : bars?.points[spot], barWas = compare ? bar?.previous : undefined, open = spot !== null && spot >= (openFrom ?? points.length), told = spot === null ? [] : facts?.(spot) ?? [], more = told.filter(fact => fact.brief), earlier = told.some(fact => fact.was !== null);
  /** With more than one part, each that is something gets a line, and the whole comes last. */
  const split = bars && bar && bars.parts.length > 1 ? bars.parts.flatMap((label, k) => (bar.parts[k] ? [{ label, k, value: bar.parts[k] }] : [])) : [];

  return <div ref={whole} className={styles.plot} data-bars={bars ? "" : undefined} data-marks={marks ? "" : undefined}>
    {marks?.length && onMark ? <Marks marks={marks} points={points} width={plotWidth} left={i => (left(i) / 100) * plotWidth} onMark={onMark} /> : null}
    <div className={styles.yAxes} aria-hidden="true">
      <div className={styles.yAxis}>{[...chart.scale.ticks].reverse().map(t => <span key={t}>{metric.axis(t)}</span>)}</div>
      {band && <div className={styles.yBars}>{band.ticks.map(tick => <span key={tick.value} style={{ top: `${tick.top}%` }}>{bars!.axis(tick.value)}</span>)}</div>}
    </div>
    <div ref={plotRef} className={styles.chartArea} tabIndex={0} role="img" aria-describedby={descId}
      aria-label={`${metric.label}${bars ? ` and ${bars.label.toLowerCase()}` : ""} over time. Arrow keys inspect a point${facts ? " and Enter opens all of its numbers" : ""}; hold Shift to select a range, then Enter to zoom.`}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { dragging.current = false; setDrag(null); }}
      onPointerLeave={event => { if (event.pointerType === "mouse" && !dragging.current) setActive(null); }}
      onDoubleClick={event => { if (only) { const i = indexAt(event.clientX); setActive(null); setHeld(null); onZoom(i, i); } }}
      onKeyDown={onKey} onBlur={() => { setActive(null); setDrag(null); }}>
      <div className={styles.linePlot}>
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
        {turns.map(({ at, text }) => <span key={at} className={styles.turn} data-side={left(at) > 50 ? "left" : "right"} style={{ left: `${left(at - .5)}%` }} aria-hidden="true"><span>{text}</span></span>)}
        {points.length === 1 && !points[0].gap && <span className={styles.dot} style={{ left: "50%", top: `${(chart.y(points[0].value) / H) * 100}%` }} aria-hidden="true" />}
        {none && points.every(({ gap }) => gap) && <span className={styles.barEmpty}>{none}</span>}
        {was !== undefined && <span className={styles.dotPrevious} style={{ left: `${left(spot!)}%`, top: `${(chart.y(was) / H) * 100}%` }} aria-hidden="true" />}
        {focus && !focus.gap && <span className={styles.dot} style={{ left: `${left(spot!)}%`, top: `${(chart.y(focus.value) / H) * 100}%` }} aria-hidden="true" />}
      </div>
      {band && <div className={styles.barPlot} aria-hidden="true">
        <span className={styles.barTop} /><span className={styles.barZero} style={{ top: `${band.zero}%` }} />
        {band.empty ? <span className={styles.barEmpty}>Nothing in this period</span> : <svg className={styles.svg} viewBox={`0 0 ${plotWidth} ${BAND}`} preserveAspectRatio="none">
          {band.parts.map((path, k) => path && <path key={k} className={styles.barPart} data-part={k} d={path} />)}
          {band.marks && <path className={styles.barMark} d={band.marks} />}
        </svg>}
      </div>}
      {drag && drag.from !== drag.to && <span className={styles.selection} style={{ left: `${left(Math.min(drag.from, drag.to))}%`, width: `${left(Math.max(drag.from, drag.to)) - left(Math.min(drag.from, drag.to))}%` }} aria-hidden="true" />}
      {focus && <>
        <span className={styles.crosshair} style={{ left: `${left(spot!)}%` }} aria-hidden="true" />
        {held === null && <div className={styles.tooltip} data-side={left(spot!) > 55 ? "left" : "right"} style={{ left: `${left(spot!)}%` }}>
          <span className={styles.tooltipDate}>{focus.long}{open && ", not over yet"}</span>
          <span className={styles.tooltipRow}><i className={styles.swatch} />{metric.label}<b>{focus.unknown ? "–" : metric.format(focus.value)}</b></span>
          {was !== undefined && <span className={styles.tooltipRow}><i className={styles.swatchPrevious} />{before}<b>{metric.format(was)}</b></span>}
          {was !== undefined && was > 0 && metric.unit !== "percent" && <span className={styles.tooltipDelta} data-good={delta >= 0 !== !!metric.lowerIsBetter ? "" : undefined}>{delta >= 0 ? "+" : ""}{delta.toFixed(1)}% on the {before.toLowerCase()}</span>}
          {split.map(part => <span key={part.k} className={styles.tooltipRow}><i className={styles.barSwatch} data-part={part.k} />{part.label}<b>{bars!.format(part.value)}</b></span>)}
          {bar && split.length !== 1 && <span className={styles.tooltipRow}>{split.length ? <i className={styles.barSwatch} data-part="none" /> : <i className={styles.barSwatch} data-part={0} />}{bars!.label}<b>{bars!.format(bar.total)}</b></span>}
          {barWas !== undefined && <span className={styles.tooltipRow}><i className={styles.swatchPrevious} data-mark="" />{before}<b>{bars!.format(barWas)}</b></span>}
          {more.map(fact => <span key={fact.key} className={styles.tooltipRow}><i className={styles.swatchNone} />{fact.label}<b>{fact.value}</b></span>)}
          {strange && <span className={styles.remark}>{strange}</span>}
          {facts && <span className={styles.tooltipHint}>Click to keep this open</span>}
        </div>}
      </>}
      <span id={descId} className={styles.srOnly} role="status">{focus ? `${focus.long}${open ? ", not over yet" : ""}: ${bars ? `${metric.label} ` : ""}${focus.unknown ? "not known" : metric.format(focus.value)}${was !== undefined ? `, ${before.toLowerCase()} ${metric.format(was)}` : ""}${bar ? `. ${bars!.label} ${bars!.format(bar.total)}${barWas !== undefined ? `, ${before.toLowerCase()} ${bars!.format(barWas)}` : ""}` : ""}${more.map(fact => `. ${fact.label} ${fact.value}`).join("")}${strange ? `. ${strange}` : ""}` : ""}</span>
    </div>
    {held !== null && focus && <div className={styles.dayLayer}><div ref={box} className={styles.dayBox} role="group" aria-label={focus.long} data-side={left(held) > 55 ? "left" : "right"} style={{ "--at": `${left(held)}%` } as CSSProperties} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className={styles.dayHead}><strong>{focus.long}{open && ", not over yet"}</strong></div>
      {strange && <p className={styles.remark}>{strange}</p>}
      <table className={styles.dayFacts}>{earlier && <thead><tr><td /><th scope="col">Now</th><th scope="col">{before}</th></tr></thead>}<tbody>{told.map(fact => <tr key={fact.key}><th scope="row">{fact.label}</th><td>{fact.value}</td>{earlier && <td>{fact.was ?? "–"}</td>}</tr>)}</tbody></table>
      <div className={styles.dayFoot}>
        {only && <Button size="sm" variant="secondary" onClick={() => { const at = held; setHeld(null); setActive(null); onZoom(at, at); }}>{only}</Button>}
        {onDay && <Button size="sm" variant="ghost" onClick={() => onDay(held)}>Notes</Button>}
        {onNote && <Button size="sm" variant="ghost" onClick={() => onNote(held)}>Add a note</Button>}
        <Button size="sm" variant="ghost" onClick={close}>Close</Button>
      </div>
    </div></div>}
    <div className={styles.xAxis} aria-hidden="true">
      {points.map((p, i) => {
        if (i % labelEvery !== 0 && i !== points.length - 1) return null;
        if (i !== points.length - 1 && points.length - 1 - i < labelEvery * .6) return null;
        const pct = left(i);
        return <span key={i} style={{ left: `${pct}%`, transform: `translateX(${pct < 4 ? 0 : pct > 96 ? -100 : -50}%)` }}>{p.label}</span>;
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
