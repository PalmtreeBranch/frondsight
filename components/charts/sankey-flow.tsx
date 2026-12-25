"use client";

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import styles from "./sankey-flow.module.css";

export interface SankeyNode {
  id: string;
  label: string;
  column?: number;
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface SankeyFlowProps {
  nodes: SankeyNode[];
  links: SankeyLink[];
  label: string;
  columns?: string[];
  unit?: string | [one: string, many: string];
  totalLabel?: string;
  formatValue?: (value: number) => string;
  height?: number;
  particles?: boolean;
  defaultParticles?: boolean;
  particleToggle?: boolean;
  emptyLabel?: string;
  className?: string;
}

interface PlacedNode {
  id: string;
  label: string;
  column: number;
  value: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface PlacedLink {
  id: string;
  source: string;
  target: string;
  value: number;
  sy: number;
  ty: number;
  w: number;
}

type Focus = { kind: "node" | "link"; id: string } | null;

const NODE_W = 10;
const NODE_GAP = 14;
const TOP_PAD = 6;
const fmtNum = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const fmtPct = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });
const keyOf = (link: SankeyLink) => `${link.source}>${link.target}`;

function layoutSankey(nodes: SankeyNode[], links: SankeyLink[], width: number, height: number) {
  const valid = links.filter(l => l.value > 0 && nodes.some(n => n.id === l.source) && nodes.some(n => n.id === l.target));
  const inSum = new Map<string, number>();
  const outSum = new Map<string, number>();
  for (const link of valid) {
    outSum.set(link.source, (outSum.get(link.source) ?? 0) + link.value);
    inSum.set(link.target, (inSum.get(link.target) ?? 0) + link.value);
  }

  const colMap = new Map<string, number>();
  const depthOf = (id: string, seen = new Set<string>()): number => {
    const explicit = nodes.find(n => n.id === id)?.column;
    if (explicit !== undefined) return explicit;
    if (colMap.has(id)) return colMap.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = valid.filter(l => l.target === id).map(l => depthOf(l.source, seen) + 1);
    const depth = parents.length ? Math.max(...parents) : 0;
    colMap.set(id, depth);
    return depth;
  };
  for (const n of nodes) colMap.set(n.id, depthOf(n.id));

  const colCount = Math.max(1, ...[...colMap.values()].map(c => c + 1));
  const valueOf = (id: string) => Math.max(inSum.get(id) ?? 0, outSum.get(id) ?? 0);
  const byCol = Array.from({ length: colCount }, (_, col) => nodes.filter(n => colMap.get(n.id) === col && valueOf(n.id) > 0));
  const plotH = Math.max(80, height - TOP_PAD * 2);
  const nonEmptyCols = byCol.filter(list => list.length > 0);
  const scale = nonEmptyCols.length
    ? Math.min(...nonEmptyCols.map(list => (plotH - (list.length - 1) * NODE_GAP) / Math.max(1e-9, list.reduce((s, n) => s + valueOf(n.id), 0))))
    : 1;
  const colStep = colCount > 1 ? (width - NODE_W) / (colCount - 1) : 0;

  const boxes = new Map<string, PlacedNode>();
  byCol.forEach((list, col) => {
    const totalH = list.reduce((s, n) => s + valueOf(n.id) * scale, 0) + Math.max(0, list.length - 1) * NODE_GAP;
    let y = TOP_PAD + (plotH - totalH) / 2;
    for (const node of list) {
      const h = Math.max(2, valueOf(node.id) * scale);
      boxes.set(node.id, { id: node.id, label: node.label, column: col, value: valueOf(node.id), x0: col * colStep, x1: col * colStep + NODE_W, y0: y, y1: y + h });
      y += h + NODE_GAP;
    }
  });

  const mid = (b: PlacedNode) => (b.y0 + b.y1) / 2;
  const resolveOverlaps = (list: SankeyNode[]) => {
    const items = list.map(n => boxes.get(n.id)!);
    let top = TOP_PAD;
    for (const b of items) {
      const h = b.y1 - b.y0;
      if (b.y0 < top) { b.y0 = top; b.y1 = top + h; }
      top = b.y1 + NODE_GAP;
    }
    let bottom = height - TOP_PAD;
    for (const b of [...items].reverse()) {
      const h = b.y1 - b.y0;
      if (b.y1 > bottom) { b.y1 = bottom; b.y0 = bottom - h; }
      bottom = b.y0 - NODE_GAP;
    }
  };

  for (let pass = 0, alpha = 0.85; pass < 5; pass++, alpha *= 0.7) {
    for (const [dir, cols] of [[1, byCol.slice(1)], [-1, byCol.slice(0, -1).reverse()]] as const) {
      for (const list of cols) {
        for (const node of list) {
          const box = boxes.get(node.id)!;
          const adjacent = valid.filter(l => (dir === 1 ? l.target === node.id : l.source === node.id));
          const weight = adjacent.reduce((s, l) => s + l.value, 0);
          if (!weight) continue;
          const targetY = adjacent.reduce((s, l) => s + mid(boxes.get(dir === 1 ? l.source : l.target)!) * l.value, 0) / weight;
          const shift = (targetY - mid(box)) * alpha;
          box.y0 += shift;
          box.y1 += shift;
        }
        resolveOverlaps(list);
      }
    }
  }

  const bands: PlacedLink[] = [];
  const outOff = new Map<string, number>();
  const inOff = new Map<string, number>();
  const byTarget = [...valid].sort((a, b) => mid(boxes.get(a.target)!) - mid(boxes.get(b.target)!) || mid(boxes.get(a.source)!) - mid(boxes.get(b.source)!));
  const bandMap = new Map<string, PlacedLink>();
  for (const link of byTarget) {
    const src = boxes.get(link.source)!;
    const y = outOff.get(link.source) ?? 0;
    const w = Math.max(1, link.value * scale);
    outOff.set(link.source, y + w);
    const placed: PlacedLink = { id: keyOf(link), source: link.source, target: link.target, value: link.value, sy: src.y0 + y, ty: 0, w };
    bands.push(placed);
    bandMap.set(placed.id, placed);
  }
  const bySource = [...valid].sort((a, b) => mid(boxes.get(a.source)!) - mid(boxes.get(b.source)!));
  for (const link of bySource) {
    const tgt = boxes.get(link.target)!;
    const y = inOff.get(link.target) ?? 0;
    const placed = bandMap.get(keyOf(link))!;
    placed.ty = tgt.y0 + y;
    inOff.set(link.target, y + placed.w);
  }

  return { boxes, bands, bandMap, colCount, colStep };
}

function ribbonPath(x0: number, x1: number, sy: number, ty: number, w: number): string {
  const xm = (x0 + x1) / 2;
  return `M${x0.toFixed(1)},${sy.toFixed(1)} C${xm.toFixed(1)},${sy.toFixed(1)} ${xm.toFixed(1)},${ty.toFixed(1)} ${x1.toFixed(1)},${ty.toFixed(1)} L${x1.toFixed(1)},${(ty + w).toFixed(1)} C${xm.toFixed(1)},${(ty + w).toFixed(1)} ${xm.toFixed(1)},${(sy + w).toFixed(1)} ${x0.toFixed(1)},${(sy + w).toFixed(1)} Z`;
}

function connectedTo(focus: Focus, bands: PlacedLink[]) {
  const litNodes = new Set<string>();
  const litLinks = new Set<string>();
  if (!focus) return { litNodes, litLinks };

  if (focus.kind === "link") {
    const seed = bands.find(b => b.id === focus.id);
    if (!seed) return { litNodes, litLinks };
    litLinks.add(seed.id);
    litNodes.add(seed.source);
    litNodes.add(seed.target);
    return { litNodes, litLinks };
  }

  litNodes.add(focus.id);
  // Walk downstream and upstream along connected ribbons.
  const down = [focus.id];
  while (down.length) {
    const cur = down.pop()!;
    for (const b of bands) {
      if (b.source === cur && !litLinks.has(b.id)) {
        litLinks.add(b.id);
        litNodes.add(b.target);
        down.push(b.target);
      }
    }
  }
  const up = [focus.id];
  while (up.length) {
    const cur = up.pop()!;
    for (const b of bands) {
      if (b.target === cur && !litLinks.has(b.id)) {
        litLinks.add(b.id);
        litNodes.add(b.source);
        up.push(b.source);
      }
    }
  }
  return { litNodes, litLinks };
}

export function SankeyFlow({
  nodes,
  links,
  label,
  columns,
  unit = "",
  totalLabel = "the total",
  formatValue = value => fmtNum.format(value),
  height = 340,
  emptyLabel = "No flows yet",
  className,
}: SankeyFlowProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [focus, setFocus] = useState<Focus>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    setWidth(el.clientWidth || 720);
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 720));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const gutter = 116;
  const chartW = Math.max(160, width - gutter);
  const layout = useMemo(() => layoutSankey(nodes, links, chartW, height), [nodes, links, chartW, height]);
  const empty = layout.bands.length === 0;

  const slots = useMemo(
    () => new Map(nodes.filter(n => layout.boxes.get(n.id)?.column === 0).slice(0, 4).map((n, i) => [n.id, i] as const)),
    [layout, nodes],
  );
  const { litNodes, litLinks } = useMemo(() => connectedTo(focus, layout.bands), [focus, layout.bands]);

  const orderedNodes = useMemo(
    () => [...layout.boxes.values()].sort((a, b) => a.column - b.column || a.y0 - b.y0),
    [layout.boxes],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (empty) return;
    if (event.key === "Escape" && focus) {
      event.preventDefault();
      setFocus(null);
      return;
    }
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const idx = focus?.kind === "node" ? orderedNodes.findIndex(n => n.id === focus.id) : -1;
    const nextIdx =
      event.key === "Home" ? 0
      : event.key === "End" ? orderedNodes.length - 1
      : event.key === "ArrowRight" || event.key === "ArrowDown" ? Math.min(orderedNodes.length - 1, idx + 1)
      : Math.max(0, idx < 0 ? 0 : idx - 1);
    const chosen = orderedNodes[nextIdx];
    if (chosen) {
      setPointer(null);
      setFocus({ kind: "node", id: chosen.id });
    }
  };

  const noun = (v: number) => (typeof unit === "string" ? unit : unit[v === 1 ? 0 : 1]);
  const withUnit = (v: number) => `${formatValue(v)} ${noun(v)}`.trim();
  const firstTotal = [...layout.boxes.values()].filter(b => b.column === 0).reduce((s, b) => s + b.value, 0) || 1;
  const nameOf = (id: string) => nodes.find(n => n.id === id)?.label ?? id;

  let tip: { title: string; value: string; note: string; rows: [string, string][] } | null = null;
  if (focus) {
    if (focus.kind === "node") {
      const box = layout.boxes.get(focus.id);
      if (box) {
        const out = layout.bands.filter(b => b.source === box.id).sort((a, b) => b.value - a.value);
        const into = layout.bands.filter(b => b.target === box.id).sort((a, b) => b.value - a.value);
        const list = out.length ? out : into;
        tip = {
          title: box.label,
          value: withUnit(box.value),
          note: `${fmtPct.format(box.value / firstTotal)} of ${totalLabel}`,
          rows: list.slice(0, 4).map(b => [`${out.length ? "to" : "from"} ${nameOf(out.length ? b.target : b.source)}`, fmtPct.format(b.value / (box.value || 1))]),
        };
      }
    } else {
      const band = layout.bandMap.get(focus.id);
      if (band) {
        const src = layout.boxes.get(band.source)!;
        const tgt = layout.boxes.get(band.target)!;
        tip = {
          title: `${src.label} to ${tgt.label}`,
          value: withUnit(band.value),
          note: `${fmtPct.format(band.value / (src.value || 1))} of ${src.label}, ${fmtPct.format(band.value / (tgt.value || 1))} of ${tgt.label}`,
          rows: [],
        };
      }
    }
  }

  const localPos = (event: PointerEvent) => {
    const rect = plotRef.current?.getBoundingClientRect();
    return rect ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : null;
  };

  return (
    <figure className={[styles.figure, className].filter(Boolean).join(" ")} aria-label={label}>
      {!!columns?.length && !empty && (
        <div className={styles.stages} aria-hidden="true">
          {columns.map((name, at) => (
            <span key={name} className={styles.stage} style={{ left: at * layout.colStep }}>{name}</span>
          ))}
        </div>
      )}

      {empty ? (
        <p className={styles.empty}>{emptyLabel}</p>
      ) : (
        <div
          ref={plotRef}
          className={styles.plot}
          style={{ height }}
          data-focused={focus ? "" : undefined}
          role="group"
          tabIndex={0}
          aria-roledescription="flow diagram"
          aria-label={`${label}. Arrow keys move between nodes, Escape clears.`}
          onKeyDown={onKeyDown}
          onBlur={() => setFocus(null)}
          onPointerMove={event => {
            if (event.pointerType === "mouse" && focus) setPointer(localPos(event));
          }}
          onPointerLeave={() => {
            setFocus(null);
            setPointer(null);
          }}
        >
          <svg className={styles.svg} width="100%" height={height} aria-hidden="true">
            <g>
              {layout.bands.map(band => {
                const src = layout.boxes.get(band.source)!;
                const tgt = layout.boxes.get(band.target)!;
                return (
                  <path
                    key={band.id}
                    className={styles.band}
                    data-slot={slots.get(band.source)}
                    data-lit={litLinks.has(band.id) ? "" : undefined}
                    d={ribbonPath(src.x1, tgt.x0, band.sy, band.ty, band.w)}
                    onPointerEnter={event => {
                      setPointer(localPos(event));
                      setFocus({ kind: "link", id: band.id });
                    }}
                  />
                );
              })}
            </g>
            <g>
              {[...layout.boxes.values()].map(box => (
                <rect
                  key={box.id}
                  className={styles.node}
                  data-slot={slots.get(box.id)}
                  data-lit={litNodes.has(box.id) ? "" : undefined}
                  x={box.x0}
                  y={box.y0}
                  width={NODE_W}
                  height={Math.max(2, box.y1 - box.y0)}
                  rx={2.5}
                  onPointerEnter={event => {
                    setPointer(localPos(event));
                    setFocus({ kind: "node", id: box.id });
                  }}
                />
              ))}
            </g>
          </svg>

          <div className={styles.labels} aria-hidden="true">
            {[...layout.boxes.values()].map(box => {
              const h = box.y1 - box.y0;
              if (h < 12) return null;
              const maxW = box.column === layout.colCount - 1 ? gutter - 10 : Math.max(40, layout.colStep - NODE_W - 14);
              return (
                <div
                  key={box.id}
                  className={styles.nodeLabel}
                  style={{ left: box.x1 + 7, top: (box.y0 + box.y1) / 2, maxWidth: maxW }}
                >
                  <span className={styles.nodeName}>{box.label}</span>
                  {h >= 28 && <span className={styles.nodeValue}>{formatValue(box.value)}</span>}
                </div>
              );
            })}
          </div>

          {tip && (
            <div
              className={styles.tooltip}
              style={{
                left: Math.min(Math.max((pointer?.x ?? width / 2) + 14, 8), Math.max(8, width - 220)),
                top: Math.min(Math.max((pointer?.y ?? 20) - 10, 8), Math.max(8, height - 110)),
              }}
              aria-hidden="true"
            >
              <span className={styles.tipTitle}>{tip.title}</span>
              <span className={styles.tipValue}>{tip.value}</span>
              <span className={styles.tipNote}>{tip.note}</span>
              {tip.rows.map(([name, share]) => (
                <span key={name} className={styles.tipRow}>
                  <span>{name}</span>
                  <span>{share}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <p className={styles.srOnly} aria-live="polite" aria-atomic="true">
        {tip ? `${tip.title}, ${tip.value}. ${tip.note}.` : ""}
      </p>
      {!empty && (
        <div className={styles.srOnly}>
          <table>
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Value</th>
                <th scope="col">Share of source</th>
              </tr>
            </thead>
            <tbody>
              {layout.bands.map(band => (
                <tr key={band.id}>
                  <th scope="row">{nameOf(band.source)}</th>
                  <td>{nameOf(band.target)}</td>
                  <td>{withUnit(band.value)}</td>
                  <td>{fmtPct.format(band.value / (layout.boxes.get(band.source)?.value || 1))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

export default SankeyFlow;
