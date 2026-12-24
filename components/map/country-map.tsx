"use client";
import { memo, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { MinusSignIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { country, count, flag } from "@/lib/format.ts";
import { HEIGHT, WIDTH, dotAt, middleOf, shapes } from "./shapes.ts";
import styles from "./map.module.css";

export interface MapRow { country: string; value: number; /** What stands below the name: "412 visitors, 31%". */ said: string }
/** Somebody who is there now, or several at the same place. */
export interface MapDot { id: string; /** The country it is in. */ code?: string; lon: number; lat: number; n: number; name: string; said?: string; /** The last thing done here, when that was a moment ago. A new one makes the dot pulse once. */ fresh?: string }
interface View { x: number; y: number; near: number }
const WORLD: View = { x: 0, y: 0, near: 1 }, NEAREST = 12;

/** The square root keeps a country with few visitors visible next to one with many. */
export const shadeOf = (value: number, most: number) => Math.round(22 + 78 * Math.sqrt(Math.max(0, value) / (most || 1)));
export const dotSize = (n: number) => Math.min(26, Math.round(9 + 3 * Math.sqrt(n - 1)));
/** The whole world stays where it is. Nearer, any place can be brought to the middle, also one at the edge. */
const inside = ({ x, y, near }: View): View => { const wide = WIDTH / near / 2, high = HEIGHT / near / 2; return near === 1 ? WORLD : { near, x: Math.max(-wide, Math.min(WIDTH - wide, x)), y: Math.max(-high, Math.min(HEIGHT - high, y)) }; };

const Land = memo(function Land({ rows, does }: { rows: MapRow[]; does: boolean }) {
  const most = Math.max(...rows.map(row => row.value), 0), values = new Map(rows.map(row => [row.country, row.value]));
  return <>{shapes().map(({ code, path }) => {
    const value = values.get(code);
    return <path key={code} d={path} fillRule="evenodd" className={styles.country} data-code={code} data-counted={value ? "" : undefined} data-does={value && does ? "" : undefined} style={value ? { "--shade": `${shadeOf(value, most)}%` } as CSSProperties : undefined} />;
  })}</>;
});

/** Where the visitors are. The pointer, a finger or the arrow keys pick a country and read it out. Next to the list it is a second view, so every figure stands there too. */
export function CountryMap({ label, rows, dots = [], unit = "visitors", write = count, picked = [], onPick, tools = true }: { label: string; rows: MapRow[]; dots?: MapDot[]; /** What the shades stand for. */ unit?: string; /** How the ends of the legend are written, when they are not just counted. */ write?: (value: number) => string; picked?: string[]; onPick?: (code: string) => void; /** Without them it is only to be looked at. */ tools?: boolean }) {
  const describedBy = useId(), stage = useRef<HTMLDivElement>(null), held = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const [view, setView] = useState(WORLD), [active, setActive] = useState<string | null>(null), [wide, setWide] = useState(WIDTH);
  useEffect(() => { const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width || WIDTH)); observer.observe(stage.current!); return () => observer.disconnect(); }, []);
  // Pinching on a touchpad arrives as a wheel with the control key. Scrolling the page past the map stays what it is.
  useEffect(() => {
    const node = stage.current!, turn = (event: WheelEvent) => { if (!event.ctrlKey && !event.metaKey) return; event.preventDefault(); const box = node.getBoundingClientRect(); setView(now => closer(now, Math.exp(-event.deltaY / 180), (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height)); };
    node.addEventListener("wheel", turn, { passive: false });
    return () => node.removeEventListener("wheel", turn);
  }, []);

  const sorted = [...rows].filter(row => row.value > 0 && middleOf(row.country)).sort((a, b) => b.value - a.value), most = sorted[0]?.value ?? 0, byCode = new Map(shapes().map(shape => [shape.code, shape]));
  const scale = (wide / WIDTH) * view.near, small = sorted.filter(({ country: code }) => { const box = byCode.get(code)?.box; return !box || Math.max(box[2] - box[0], box[3] - box[1]) * scale < 7; });
  const at = (x: number, y: number) => ({ left: `${((x - view.x) / WIDTH) * view.near * 100}%`, top: `${((y - view.y) / HEIGHT) * view.near * 100}%` });
  const centre = (code: string) => dotAt(middleOf(code)!);
  const dot = dots.find(item => `dot:${item.id}` === active), row = dot ? undefined : sorted.find(item => item.country === active);
  const spot = dot ? dotAt([dot.lon, dot.lat]) : active && middleOf(active) ? centre(active) : null, name = dot ? dot.name : active ? country(active) : "", said = dot ? dot.said ?? "" : row?.said ?? "Nobody";

  const under = (event: PointerEvent) => (event.target as Element).closest<HTMLElement>("[data-code]")?.dataset.code ?? null;
  const step = (by: number) => { const list = [...dots.map(item => `dot:${item.id}`), ...sorted.map(item => item.country)]; if (list.length) setActive(list[((active === null ? (by > 0 ? -1 : 0) : list.indexOf(active)) + by + list.length) % list.length]); };
  // The first step goes to the place that was picked, or else to where most of them are. After that the middle stays the middle.
  const near = (by: number) => setView(now => { const best = spot ?? (now.near > 1 ? null : sorted[0] ? centre(sorted[0].country) : dots[0] ? dotAt([dots[0].lon, dots[0].lat]) : null), next = closer(now, by, .5, .5); return by > 1 && best ? inside({ near: next.near, x: best[0] - WIDTH / next.near / 2, y: best[1] - HEIGHT / next.near / 2 }) : next; });
  const onKey = (event: KeyboardEvent) => {
    const does = { ArrowRight: () => step(1), ArrowDown: () => step(1), ArrowLeft: () => step(-1), ArrowUp: () => step(-1), "+": () => near(1.8), "=": () => near(1.8), "-": () => near(1 / 1.8), Enter: () => row && onPick?.(row.country), " ": () => row && onPick?.(row.country) }[event.key];
    if (event.key === "Escape" && active !== null) { event.preventDefault(); event.stopPropagation(); return setActive(null); }
    if (does) { event.preventDefault(); does(); }
  };

  return <figure className={styles.map}>
    <div ref={stage} className={styles.stage} style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }} role="img" tabIndex={0} data-near={view.near > 1 ? "" : undefined}
      aria-label={`${label}. Arrow keys go from place to place, the largest first.${onPick ? " Enter filters the page by a country." : ""}`} aria-describedby={describedBy} onKeyDown={onKey} onBlur={() => setActive(null)}
      onPointerDown={event => { if (event.button || view.near === 1) return; held.current = { x: event.clientX, y: event.clientY, view, moved: false }; }}
      onPointerMove={event => {
        const hold = held.current;
        if (!hold) return setActive(under(event));
        const x = event.clientX - hold.x, y = event.clientY - hold.y;
        if (!hold.moved && Math.hypot(x, y) < 4) return;
        if (!hold.moved) { hold.moved = true; stage.current!.setPointerCapture(event.pointerId); stage.current!.dataset.held = ""; setActive(null); }
        setView(inside({ near: hold.view.near, x: hold.view.x - x / scale, y: hold.view.y - y / scale }));
      }}
      onPointerUp={event => { const hold = held.current; held.current = null; delete stage.current!.dataset.held; if (hold?.moved || event.pointerType !== "touch") return; setActive(under(event)); }}
      onPointerCancel={() => { held.current = null; delete stage.current!.dataset.held; }} onPointerLeave={event => { if (event.pointerType !== "touch" && !held.current) setActive(null); }}
      onClick={event => { const code = (event.target as Element).closest<HTMLElement>("[data-does]")?.dataset.code; if (code && !event.defaultPrevented) onPick?.(code); }}>
      <svg viewBox={`${view.x.toFixed(2)} ${view.y.toFixed(2)} ${(WIDTH / view.near).toFixed(2)} ${(HEIGHT / view.near).toFixed(2)}`} aria-hidden="true">
        <Land rows={rows} does={!!onPick} />
        {[...picked, ...(active && !dot ? [active] : [])].map(code => byCode.get(code) && <path key={code} d={byCode.get(code)!.path} className={styles.on} />)}
      </svg>
      <div className={styles.frame} aria-hidden="true">
        {small.map(item => <i key={item.country} className={styles.dot} data-code={item.country} data-does={onPick ? "" : undefined} data-on={picked.includes(item.country) || item.country === active ? "" : undefined} style={{ ...at(...centre(item.country)), "--shade": `${shadeOf(item.value, most)}%` } as CSSProperties} />)}
        {dots.map(item => <i key={`${item.id} ${item.fresh ?? ""}`} className={styles.dot} data-code={`dot:${item.id}`} data-fresh={item.fresh ? "" : undefined} style={{ ...at(...dotAt([item.lon, item.lat])), "--size": `${dotSize(item.n)}px` } as CSSProperties} />)}
      </div>
      {spot && <Tip {...at(...spot)} code={dot ? undefined : active!} name={name} said={said} wide={wide} />}
      <span id={describedBy} className={styles.unseen} role="status">{spot ? `${name}: ${said}` : ""}</span>
    </div>
    {tools && <div className={styles.foot}>
      {sorted.length > 1 && <span className={styles.legend}>{write(sorted.at(-1)!.value)}<i aria-hidden="true" />{write(most)} {most === 1 ? unit.replace(/s$/, "") : unit}</span>}
      <span className={styles.tools}>
        <button type="button" className={styles.tool} aria-label="Zoom out" disabled={view.near === 1} onClick={() => near(1 / 1.8)}><Icon icon={MinusSignIcon} size={14} /></button>
        <button type="button" className={styles.tool} aria-label="Zoom in" disabled={view.near >= NEAREST} onClick={() => near(1.8)}><Icon icon={PlusSignIcon} size={14} /></button>
      </span>
    </div>}
  </figure>;
}

/** Nearer or further away, around a point that keeps its place. It is given as shares of the width and the height. */
function closer(now: View, by: number, x: number, y: number): View {
  const near = Math.max(1, Math.min(NEAREST, now.near * by)) < 1.02 ? 1 : Math.min(NEAREST, now.near * by);
  return inside({ near, x: now.x + x * (WIDTH / now.near - WIDTH / near), y: now.y + y * (HEIGHT / now.near - HEIGHT / near) });
}

export function Tip({ left, top, code, name, said, wide }: { left: string; top: string; code?: string; name: string; said: string; wide: number }) {
  // Kept inside the map, and below the place when there is no room above it.
  return <div className={styles.tooltip} data-below={parseFloat(top) < 24 ? "" : undefined} style={{ left, top, "--at": `${(parseFloat(left) / 100) * wide}px`, "--wide": `${wide}px` } as CSSProperties} aria-hidden="true"><b>{code ? `${flag(code)} ${name}`.trim() : name}</b>{said && <span>{said}</span>}</div>;
}
