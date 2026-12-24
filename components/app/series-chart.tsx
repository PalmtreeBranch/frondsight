"use client";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { IN_ORDER, paint, type Color } from "@/lib/colors.ts";
import { Marks } from "./chart-marks";
import { apart, barPaths, linePaths, scaleOf, together, type Box, type Mark, type SeriesPoint } from "./series-math.ts";
import { Table, ui } from "./ui";
import { written, type Unit } from "./written.ts";
import styles from "./series-chart.module.css";

export type { Mark, MarkKind, SeriesPoint } from "./series-math.ts";
/** Without a colour it gets the next of the eight in their order. Whoever gives one gives it for good, so that no filter paints a line anew. A name of app/theme.css, such as "--money-first", works too. */
export interface Series { key: string; name: string; color?: Color | `--${string}` }
/** A line down the plot where the counting changes: "Only totals by day before this". */
export interface Seam { at: number; text: string }
/** A line across the plot that the others are held against: "Your plan: 500,000". */
export interface Limit { value: number; text: string }
/** Another number for each point, which one scale cannot hold as well. It is told and stands in the table, and it is not drawn. */
export interface Aside { name: string; values: (number | null)[] }

const colorOf = (series: Series, i: number) => (series.color?.startsWith("--") ? `var(${series.color})` : paint((series.color as Color) ?? IN_ORDER[i % IN_ORDER.length]));
const sign = (text: string, value: number) => (value > 0 ? `+${text}` : value < 0 ? text.replace("-", "−") : text);

/**
 * Up to eight lines, or bars in parts, on one scale. What is less than nothing hangs below the line. The names above switch each
 * part off and on, the pointer or the arrow keys read out a point, and "Table" writes the same as numbers. A click or Enter gives
 * the point to `onPick`, and dragging (or Shift with the arrows, then Enter) gives a stretch to `onZoom`.
 */
export function SeriesChart({ kind, label, series, points, unit, currency, total, signed, before = "Before", openFrom, expectedFrom, limit, aside, marks, onMark, seams, onPick, onZoom, table: beginsAsTable = false }: {
  kind: "lines" | "bars"; /** What it shows, for whoever hears it: "Revenue". */ label: string; series: Series[]; points: SeriesPoint[]; unit: Unit; currency?: string;
  /** What all parts of a bar make together: "Revenue". Lines are only added up when this is given. */ total?: string; /** With + and − in front, for what came and went. */ signed?: boolean; /** What the time before is called, when points have one. */ before?: string;
  /** The first point that is not over yet. */ openFrom?: number; /** The first one that has not come yet, so its values are only expected. */ expectedFrom?: number; limit?: Limit; aside?: Aside; marks?: Mark[]; onMark?: (from: number, to: number) => void; seams?: Seam[];
  onPick?: (at: number) => void; onZoom?: (from: number, to: number) => void; table?: boolean;
}) {
  const said = useId(), plot = useRef<HTMLDivElement>(null), pressed = useRef(false), [{ width, height }, setBox] = useState<Box>({ width: 800, height: 220 });
  const [off, setOff] = useState<string[]>([]), [active, setActive] = useState<number | null>(null), [drag, setDrag] = useState<{ from: number; to: number } | null>(null), [asTable, setAsTable] = useState(beginsAsTable);
  useEffect(() => {
    const element = plot.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => { const { width, height } = entry.contentRect; if (width && height) setBox({ width, height }); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [asTable]);

  const some = series.map((_, k) => k).filter(k => !off.includes(series[k].key)), shown = some.length ? some : series.map((_, k) => k), bars = kind === "bars", last = points.length - 1, open = openFrom ?? points.length;
  const { format: plain, axis } = written(unit, currency), format = (value: number) => (signed ? sign(plain(value), value) : plain(value)), scale = scaleOf(kind, points, shown, unit, limit?.value);
  const x = (i: number) => (bars || points.length === 1 ? ((i + .5) / points.length) * width : (i / last) * width), y = (value: number) => ((scale.max - value) / (scale.max - scale.min || 1)) * height, left = (i: number) => `${(x(i) / width) * 100}%`, top = (value: number) => `${(y(value) / height) * 100}%`;
  const drawn = bars ? barPaths(points, shown, scale, { width, height }, open) : null, lines = bars ? [] : shown.map(k => ({ k, now: linePaths(points.map(point => point.values[k]), x, y, open), was: linePaths(points.map(point => point.before?.[k]), x, y) }));
  const nothing = !points.some(({ values, before }) => shown.some(k => values[k] || before?.[k])), compared = points.some(point => point.before), summed = (bars || !!total) && series.length > 1;
  /** Names at the ends of the lines, so that nobody has to go by colour alone. */
  const ends = !bars && shown.length > 1 && !nothing ? shown.flatMap(k => { const at = points.findLastIndex(point => point.values[k] != null); return at < 0 ? [] : [{ k, top: y(points[at].values[k]!) }]; }) : [], tops = apart(ends.map(end => end.top), 15, height);

  const at = (event: PointerEvent) => { const box = plot.current!.getBoundingClientRect(), share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)); return bars ? Math.min(last, Math.floor(share * points.length)) : Math.round(share * last); };
  const wide = drag !== null && Math.abs(drag.to - drag.from) >= 1, zoom = () => { onZoom!(Math.min(drag!.from, drag!.to), Math.max(drag!.from, drag!.to)); setDrag(null); setActive(null); };
  const onDown = (event: PointerEvent<HTMLDivElement>) => { if (event.button) return; const i = at(event); pressed.current = true; event.currentTarget.setPointerCapture(event.pointerId); setActive(i); if (onZoom) setDrag({ from: i, to: i }); };
  const onMove = (event: PointerEvent<HTMLDivElement>) => { const i = at(event); setActive(i); if (pressed.current && onZoom) setDrag(now => now && { ...now, to: i }); };
  const onUp = (event: PointerEvent<HTMLDivElement>) => { if (!pressed.current) return; pressed.current = false; if (wide) return zoom(); setDrag(null); if (event.type === "pointerup") onPick?.(at(event)); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && (drag || active !== null)) { event.preventDefault(); event.stopPropagation(); setDrag(null); return setActive(null); }
    if (event.key === "Enter" && wide) { event.preventDefault(); return zoom(); }
    if ((event.key === "Enter" || event.key === " ") && active !== null && onPick) { event.preventDefault(); return onPick(active); }
    const next = { ArrowLeft: Math.max(0, (active ?? last + 1) - 1), ArrowRight: Math.min(last, (active ?? last - 1) + 1), Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setDrag(now => (event.shiftKey && onZoom ? { from: now?.from ?? active ?? last, to: next } : null)); setActive(next);
  };

  const focus = active === null ? null : points[active], when = (i: number) => `${points[i].long}${i >= (expectedFrom ?? points.length) ? ", expected" : i >= open ? ", not over yet" : ""}`, beside = active === null ? null : aside?.values[active] ?? null;
  const rows = focus ? shown.flatMap(k => (focus.values[k] == null || (summed && !focus.values[k] && !focus.before?.[k]) ? [] : [{ k, value: focus.values[k]!, was: focus.before?.[k] }])) : [], all = focus && summed ? together(focus.values, shown) : null, allBefore = focus && summed ? together(focus.before, shown) : null;
  const aloud = focus ? `${when(active!)}: ${[...rows.map(({ k, value, was }) => `${series[k].name} ${format(value)}${was != null ? `, ${before.toLowerCase()} ${format(was)}` : ""}`), ...(all !== null && rows.length > 1 ? [`${total ?? "Together"} ${format(all)}`] : []), ...(beside === null ? [] : [`${aside!.name} ${plain(beside)}`])].join("; ") || "nothing"}` : "";
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.min(8, Math.floor(width / 100))))), swatch = (k: number) => ({ "--mine": colorOf(series[k], k) }) as CSSProperties;

  return <figure className={styles.chart} data-kind={kind}>
    <figcaption className={styles.head}>
      {series.length > 1 && <div className={styles.legend} role="group" aria-label="What is shown">{series.map((one, k) => <button key={one.key} type="button" aria-pressed={shown.includes(k)} onClick={() => setOff(shown.includes(k) ? (shown.length > 1 ? series.filter((_, j) => j === k || !shown.includes(j)).map(({ key }) => key) : []) : off.filter(key => key !== one.key))}><i style={swatch(k)} aria-hidden="true" /><span>{one.name}</span></button>)}</div>}
      <button type="button" className={styles.turn} aria-pressed={asTable} onClick={() => { setAsTable(!asTable); setActive(null); setDrag(null); }}>Table</button>
    </figcaption>
    {asTable ? <div className={styles.numbers}><Table label={`${label}, as numbers`} head={[{ label: "When" }, ...shown.map(k => ({ label: series[k].name, num: true })), ...(summed && shown.length > 1 ? [{ label: total ?? "Together", num: true }] : []), ...(compared ? [{ label: before, num: true }] : []), ...(aside ? [{ label: aside.name, num: true }] : [])]}>
      {points.map((point, i) => { const whole = together(point.values, shown), was = together(point.before, shown); return <tr key={i}><td>{when(i)}</td>{shown.map(k => <td key={k} className={ui.num}>{point.values[k] == null ? "–" : format(point.values[k]!)}</td>)}{summed && shown.length > 1 && <td className={ui.num}>{whole === null ? "–" : format(whole)}</td>}{compared && <td className={ui.num}>{was === null ? "–" : bars || shown.length === 1 ? format(was) : shown.map(k => (point.before?.[k] == null ? "–" : format(point.before[k]!))).join(" / ")}</td>}{aside && <td className={ui.num}>{aside.values[i] == null ? "–" : plain(aside.values[i]!)}</td>}</tr>; })}
    </Table></div> : <div className={styles.frame} data-names={ends.length ? "" : undefined}>
      {marks?.length && onMark ? <Marks marks={marks} points={points} width={width} left={x} onMark={onMark} /> : null}
      <div className={styles.values} aria-hidden="true">{scale.ticks.map(tick => <span key={tick} style={{ top: top(tick) }}>{axis(tick).replace("-", "−")}</span>)}</div>
      <div ref={plot} className={styles.plot} role="img" tabIndex={0} aria-describedby={said} data-opens={onPick ? "" : undefined}
        aria-label={`${label} over time.${limit ? ` ${limit.text}.` : ""} The arrow keys read out one point after the other.${onPick ? " Enter opens it." : ""}${onZoom ? " Hold Shift to mark several, then Enter to see only those." : ""}`}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={event => { if (event.pointerType === "mouse" && !pressed.current) setActive(null); }} onKeyDown={onKey} onBlur={() => { setActive(null); setDrag(null); }}>
        {scale.ticks.map(tick => <span key={tick} className={styles.grid} data-zero={tick === 0 ? "" : undefined} style={{ top: top(tick) }} aria-hidden="true" />)}
        {limit && !nothing && <span className={styles.limit} style={{ top: top(limit.value) }} aria-hidden="true"><span>{limit.text}</span></span>}
        {bars && focus && <span className={styles.slot} style={{ left: `${(active! / points.length) * 100}%`, width: `${100 / points.length}%` }} aria-hidden="true" />}
        {nothing ? <span className={styles.empty}>Nothing in this period</span> : <svg className={styles.svg} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
          {drawn?.parts.map((part, i) => <g key={series[shown[i]].key} style={swatch(shown[i])}>{part.done && <path className={styles.bar} d={part.done} />}{part.open && <path className={styles.bar} data-open="" d={part.open} />}</g>)}
          {drawn?.before && <path className={styles.was} d={drawn.before} />}
          {lines.map(({ k, now, was }) => <g key={series[k].key} style={swatch(k)}>{(was.done || was.open) && <path className={styles.line} data-before="" d={was.done + was.open} />}{now.done && <path className={styles.line} d={now.done} />}{now.open && <path className={styles.line} data-open="" d={now.open} />}</g>)}
        </svg>}
        {lines.flatMap(({ k, now }) => now.alone.map(([px, py]) => <span key={`${k} ${px}`} className={styles.dot} style={{ ...swatch(k), left: `${(px / width) * 100}%`, top: `${(py / height) * 100}%` }} aria-hidden="true" />))}
        {seams?.map(seam => <span key={seam.at} className={styles.seam} data-side={x(seam.at) > width / 2 ? "left" : "right"} style={{ left: left(seam.at) }}><span>{seam.text}</span></span>)}
        {wide && <span className={styles.stretch} style={{ left: left(Math.min(drag.from, drag.to)), width: `${((x(Math.max(drag.from, drag.to)) - x(Math.min(drag.from, drag.to))) / width) * 100}%` }} aria-hidden="true" />}
        {focus && <>
          {!bars && <span className={styles.hair} style={{ left: left(active!) }} aria-hidden="true" />}
          {!bars && rows.map(({ k, value }) => <span key={k} className={styles.dot} style={{ ...swatch(k), left: left(active!), top: top(value) }} aria-hidden="true" />)}
          <div className={styles.box} data-side={x(active!) > width * .55 ? "left" : "right"} style={{ left: left(active!), "--at": `${x(active!)}px`, "--wide": `${width}px` } as CSSProperties} aria-hidden="true">
            <span className={styles.when}>{when(active!)}</span>
            {rows.map(({ k, value, was }) => <span key={k} className={styles.row}><i style={swatch(k)} /><span>{series[k].name}</span><b>{format(value)}</b>{was != null && !summed && <small>{format(was)} {before.toLowerCase()}</small>}</span>)}
            {!rows.length && <span className={styles.row}>{shown.every(k => focus.values[k] == null) ? "Not known" : "Nothing"}</span>}
            {all !== null && (rows.length > 1 || allBefore !== null) && <span className={styles.row} data-sum=""><span>{total ?? "Together"}</span><b>{format(all)}</b>{allBefore !== null && <small>{format(allBefore)} {before.toLowerCase()}</small>}</span>}
            {beside !== null && <span className={styles.row}><span>{aside!.name}</span><b>{plain(beside)}</b></span>}
          </div>
        </>}
        <span id={said} className={styles.unseen} role="status">{aloud}</span>
      </div>
      {ends.length > 0 && <div className={styles.names} aria-hidden="true">{ends.map(({ k }, i) => <span key={k} style={{ ...swatch(k), top: tops[i] }}><i />{series[k].name}</span>)}</div>}
      <div className={styles.dates} aria-hidden="true">{points.map((point, i) => (i % every === 0 && (i === 0 || last - i >= every * .5) ? <span key={i} data-first={i === 0 && !bars && last ? "" : undefined} style={{ left: left(i) }}>{point.label}</span> : null))}</div>
    </div>}
  </figure>;
}
