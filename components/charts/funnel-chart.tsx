"use client";

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import styles from "./funnel-chart.module.css";

export interface FunnelStage {
  key: string;
  label: string;
  value?: number;
}

export interface FunnelChartProps {
  stages: FunnelStage[];
  label: string;
  unit?: string | [one: string, many: string];
  flow?: boolean;
  height?: number;
  formatValue?: (value: number) => string;
  activeIndex?: number | null;
  onActiveChange?: (index: number | null) => void;
  emptyLabel?: string;
  className?: string;
}

const PAD = 10;
const fmtFull = new Intl.NumberFormat("en-US");
const fmtPct = (value: number) => `${value >= 10 || value === 0 ? Math.round(value) : value.toFixed(1)}%`;

function buildFunnelPath(counts: number[], width: number, height: number): string {
  const n = counts.length;
  if (!n || width <= 0) return "";
  const peak = Math.max(1e-9, ...counts);
  const avail = Math.max(12, height - PAD * 2);
  const mid = height / 2;
  const col = width / n;

  const topPts: [number, number][] = [];
  const botPts: [number, number][] = [];

  for (let i = 0; i < n; i++) {
    const half = ((counts[i] / peak) * avail) / 2;
    const xStart = i * col;
    const xEnd = (i + 1) * col;
    const inset = col * 0.24;
    if (i === 0) {
      topPts.push([xStart, mid - half]);
      botPts.push([xStart, mid + half]);
    }
    topPts.push([xStart + inset, mid - half], [xEnd - inset, mid - half]);
    botPts.push([xStart + inset, mid + half], [xEnd - inset, mid + half]);
    if (i === n - 1) {
      topPts.push([xEnd, mid - half]);
      botPts.push([xEnd, mid + half]);
    }
  }

  const curveJoin = (pts: [number, number][], startCmd: "M" | "L") => {
    let d = `${startCmd}${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      if (Math.abs(y1 - y0) < 0.01) {
        d += ` L${x1.toFixed(1)} ${y1.toFixed(1)}`;
      } else {
        const xm = (x0 + x1) / 2;
        d += ` C${xm.toFixed(1)} ${y0.toFixed(1)} ${xm.toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
      }
    }
    return d;
  };

  return `${curveJoin(topPts, "M")} ${curveJoin([...botPts].reverse(), "L")} Z`;
}

export function FunnelChart({
  stages,
  label,
  unit = "",
  height = 220,
  formatValue,
  activeIndex,
  onActiveChange,
  emptyLabel = "No data",
  className,
}: FunnelChartProps) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [ownActive, setOwnActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    setWidth(el.clientWidth || 720);
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 720));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const n = stages.length;
  const counts = useMemo(() => stages.map(s => Math.max(0, s.value ?? 0)), [stages]);
  const empty = n === 0 || counts[0] <= 0;
  const vertical = width > 0 && width < 440;

  const active = activeIndex !== undefined ? activeIndex : ownActive;
  const current = active !== null && active >= 0 && active < n ? active : null;
  const setActive = (next: number | null) => {
    if (activeIndex === undefined) setOwnActive(next);
    if (next !== current) onActiveChange?.(next);
  };

  const fmt = (v: number) => (formatValue ? formatValue(v) : fmtFull.format(Math.round(v)));
  const noun = (v: number) => (typeof unit === "string" ? unit : unit[v === 1 ? 0 : 1]);
  const withUnit = (v: number) => `${fmt(v)} ${noun(v)}`.trim();
  const fromPrev = (k: number) => (k === 0 ? 100 : counts[k - 1] > 0 ? (counts[k] / counts[k - 1]) * 100 : 0);
  const fromStart = (k: number) => (counts[0] > 0 ? (counts[k] / counts[0]) * 100 : 0);

  const pathD = useMemo(() => (empty || vertical ? "" : buildFunnelPath(counts, width, height)), [counts, empty, vertical, width, height]);
  const colW = n > 0 ? width / n : 0;

  const stageAt = (clientX: number) => {
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect || empty || !n) return null;
    const idx = Math.floor(((clientX - rect.left) / (rect.width || 1)) * n);
    return Math.max(0, Math.min(n - 1, idx));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (vertical) return;
    if (event.pointerType === "mouse" || event.buttons) setActive(stageAt(event.clientX));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (empty) return;
    if (event.key === "Escape" && current !== null) {
      event.preventDefault();
      setActive(null);
      return;
    }
    const base = current ?? -1;
    const moves: Record<string, number> = {
      ArrowRight: base + 1,
      ArrowDown: base + 1,
      ArrowLeft: base < 0 ? 0 : base - 1,
      ArrowUp: base < 0 ? 0 : base - 1,
      Home: 0,
      End: n - 1,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(n - 1, moves[event.key])));
  };

  const stage = current !== null ? stages[current] : null;
  const announce =
    stage && current !== null
      ? `${stage.label}, ${withUnit(counts[current])}, ${fmtPct(fromPrev(current))} of the previous step, ${fmtPct(fromStart(current))} of the first`
      : "";

  return (
    <figure className={[styles.figure, className].filter(Boolean).join(" ")} aria-label={label}>
      {empty ? (
        <p className={styles.empty}>{emptyLabel}</p>
      ) : vertical ? (
        <div ref={areaRef} className={styles.verticalList} role="group" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}>
          {stages.map((item, k) => (
            <div
              key={item.key}
              className={styles.verticalRow}
              data-on={current === k ? "" : undefined}
              onPointerEnter={() => setActive(k)}
              onClick={() => setActive(k)}
            >
              <div className={styles.verticalTop}>
                <span className={styles.stageLabel}>{item.label}</span>
                <span className={styles.stageValue}>{fmt(counts[k])}</span>
              </div>
              <div className={styles.verticalBarTrack}>
                <div className={styles.verticalBarFill} style={{ width: `${fromStart(k)}%` }} />
              </div>
              <span className={styles.stageRate}>
                {k === 0 ? "Start" : `${fmtPct(fromStart(k))} of start · ${fmtPct(100 - fromPrev(k))} dropped`}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div
          ref={areaRef}
          className={styles.area}
          role="group"
          tabIndex={0}
          aria-roledescription="funnel chart"
          aria-label={`${label}. Use arrow keys to move between steps.`}
          onPointerMove={onPointerMove}
          onPointerDown={event => setActive(stageAt(event.clientX))}
          onPointerLeave={event => { if (event.pointerType === "mouse") setActive(null); }}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          <div className={styles.header} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }} aria-hidden="true">
            {stages.map((item, k) => (
              <div key={item.key} className={styles.stage} data-on={current === k ? "" : undefined}>
                <span className={styles.stageLabel} title={item.label}>{item.label}</span>
                <span className={styles.stageValue}>{fmt(counts[k])}</span>
                <span className={styles.stageRate}>{k === 0 ? "Start" : `${fmtPct(fromStart(k))} of start`}</span>
              </div>
            ))}
          </div>

          <div className={styles.plotWrap}>
            <svg className={styles.svg} width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
              {Array.from({ length: Math.max(0, n - 1) }, (_, k) => (
                <line key={k} className={styles.divider} x1={(k + 1) * colW} y1={0} x2={(k + 1) * colW} y2={height} />
              ))}
              {current !== null && <rect className={styles.highlightCol} x={current * colW} y={0} width={colW} height={height} rx={6} />}
              <path className={styles.band} d={pathD} />
            </svg>

            {stage && current !== null && (
              <div
                className={styles.tooltip}
                style={{
                  left: `${Math.min(Math.max(((current + 0.5) / n) * 100, 14), 86)}%`,
                  transform: "translateX(-50%)",
                }}
                aria-hidden="true"
              >
                <span className={styles.tipTitle}>{stage.label}</span>
                <span className={styles.tipValue}>{withUnit(counts[current])}</span>
                <span className={styles.tipMeta}>
                  {current > 0 ? `${fmtPct(fromPrev(current))} kept from ${stages[current - 1].label.toLowerCase()}` : "Entry step"}
                </span>
              </div>
            )}
          </div>

          <div className={styles.drops} aria-hidden="true">
            {stages.slice(1).map((item, k) => (
              <span key={item.key} className={styles.drop} style={{ left: `${((k + 1) / n) * 100}%` }}>
                ↓ {fmtPct(100 - fromPrev(k + 1))}
              </span>
            ))}
          </div>
        </div>
      )}

      <p className={styles.srOnly} aria-live="polite" aria-atomic="true">{announce}</p>
      {!empty && (
        <div className={styles.srOnly}>
          <table>
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Total</th>
                <th scope="col">Kept from previous</th>
                <th scope="col">Of first step</th>
              </tr>
            </thead>
            <tbody>
              {stages.map((item, k) => (
                <tr key={item.key}>
                  <th scope="row">{item.label}</th>
                  <td>{withUnit(counts[k])}</td>
                  <td>{fmtPct(fromPrev(k))}</td>
                  <td>{fmtPct(fromStart(k))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

export default FunnelChart;
