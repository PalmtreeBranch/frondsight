"use client";
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { niceScale } from "@/components/arc-pro/analytics/chart";
import { money, short } from "@/lib/format.ts";
import { KINDS, type Kind } from "@/lib/query/recurring-math.ts";
import styles from "./flow-chart.module.css";

export interface FlowPoint { label: string; long: string; values: Record<Kind, number> }
/** From the middle outwards: what came grows up, and what went hangs down. */
const UP: Kind[] = ["new", "returned", "upgraded"], DOWN: Kind[] = ["lost", "downgraded"], ALL = [...UP, ...[...DOWN].reverse()];
const sum = (point: FlowPoint, kinds: Kind[]) => kinds.reduce((all, kind) => all + Math.abs(point.values[kind]), 0);
const signed = (value: number, currency: string) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${money(Math.round(Math.abs(value)), currency)}`;

/** What was added and what was lost, slot by slot. The pointer, a finger or the arrow keys pick one and read it out. */
export function FlowChart({ label, points, currency, openFrom }: { label: string; points: FlowPoint[]; currency: string; /** The first slot that is not over yet. */ openFrom?: number }) {
  const describedBy = useId(), area = useRef<HTMLDivElement>(null), [active, setActive] = useState<number | null>(null);
  const { min, max, ticks } = niceScale(-Math.max(...points.map(point => sum(point, DOWN)), 0), Math.max(...points.map(point => sum(point, UP)), 0), "money"), whole = max - min || 1, top = (value: number) => ((max - value) / whole) * 100;
  const shown = ALL.filter(kind => points.some(point => point.values[kind])), every = Math.max(1, Math.ceil(points.length / 6)), last = points.length - 1, focus = active === null ? null : points[active];
  const pick = (event: PointerEvent<HTMLDivElement>) => { const box = area.current!.getBoundingClientRect(); setActive(Math.min(last, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * points.length)))); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && active !== null) { event.preventDefault(); event.stopPropagation(); return setActive(null); }
    const next = { ArrowLeft: Math.max(0, (active ?? last + 1) - 1), ArrowRight: Math.min(last, (active ?? last - 1) + 1), Home: 0, End: last }[event.key];
    if (next !== undefined) { event.preventDefault(); setActive(next); }
  };
  const rows = focus ? ALL.filter(kind => focus.values[kind]).map(kind => ({ kind, value: focus.values[kind] })) : [], together = rows.reduce((all, row) => all + row.value, 0), when = focus && `${focus.long}${active! >= (openFrom ?? points.length) ? ", not over yet" : ""}`;
  const stack = (point: FlowPoint, kinds: Kind[], side: "up" | "down") => { const size = sum(point, kinds); return size > 0 && <span className={styles.stack} data-side={side} style={{ [side === "up" ? "bottom" : "top"]: `${side === "up" ? 100 - top(0) : top(0)}%`, height: `${(size / whole) * 100}%` }}>{kinds.filter(kind => point.values[kind]).map(kind => <i key={kind} data-kind={kind} style={{ flexGrow: Math.abs(point.values[kind]) }} />)}</span>; };
  return <figure className={styles.flow}>
    <figcaption className={styles.legend}>{shown.map(kind => <span key={kind}><i data-kind={kind} aria-hidden="true" />{KINDS[kind].label}</span>)}</figcaption>
    <div className={styles.plot}>
      <div className={styles.values} aria-hidden="true">{ticks.map(tick => <span key={tick} style={{ top: `${top(tick)}%` }}>{short(tick).replace("-", "−")}</span>)}</div>
      <div ref={area} className={styles.area} role="img" tabIndex={0} aria-label={`${label}. Arrow keys read out one point after the other.`} aria-describedby={describedBy} onPointerMove={pick} onPointerDown={pick} onPointerLeave={event => { if (event.pointerType === "mouse") setActive(null); }} onKeyDown={onKey} onBlur={() => setActive(null)}>
        {ticks.map(tick => <span key={tick} className={styles.line} data-zero={tick === 0 ? "" : undefined} style={{ top: `${top(tick)}%` }} aria-hidden="true" />)}
        <div className={styles.slots} aria-hidden="true">{points.map((point, i) => <span key={i} className={styles.slot} data-active={i === active ? "" : undefined}>{stack(point, UP, "up")}{stack(point, DOWN, "down")}</span>)}</div>
        {focus && <div className={styles.tooltip} data-side={active! + .5 > points.length / 2 ? "left" : "right"} style={{ left: `${((active! + .5) / points.length) * 100}%` }} aria-hidden="true">
          <span className={styles.when}>{when}</span>
          {rows.map(({ kind, value }) => <span key={kind} className={styles.row}><i data-kind={kind} />{KINDS[kind].label}<b>{signed(value, currency)}</b></span>)}
          {rows.length > 1 && <span className={styles.row} data-sum="">Together<b>{signed(together, currency)}</b></span>}
          {!rows.length && <span className={styles.row}>Nothing changed</span>}
        </div>}
        <span id={describedBy} className={styles.unseen} role="status">{focus ? `${when}: ${rows.length ? rows.map(({ kind, value }) => `${KINDS[kind].label} ${signed(value, currency)}`).join(", ") : "nothing changed"}` : ""}</span>
      </div>
      <div className={styles.dates} aria-hidden="true">{points.map((point, i) => (i % every === 0 && (i === 0 || last - i >= every * .5) ? <span key={i} data-first={i === 0 ? "" : undefined} data-odd={(i / every) % 2 ? "" : undefined} style={{ left: `${((i + .5) / points.length) * 100}%` }}>{point.label}</span> : null))}</div>
    </div>
  </figure>;
}
