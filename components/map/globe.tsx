"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useReducedMotion } from "motion/react";
import { MinusSignIcon, PauseIcon, PlayIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { useTheme } from "@/components/app/providers";
import { count, country } from "@/lib/format.ts";
import { Tip, dotSize, shadeOf, type MapDot, type MapRow } from "./country-map";
import { inSight, isIn, middleOf, onBall, outlines, turner, under, type Spot, type Turn } from "./shapes.ts";
import styles from "./map.module.css";

/** A ring on the ball, with the direction of its middle and how far it reaches from there. Most rings are wholly in sight or wholly not, and need no cutting. */
interface Ring { code: string; spots: Spot[]; middle: Spot; reach: number }
let cut: Ring[] | undefined;
const rings = () => (cut ??= [...outlines()].flatMap(([code, all]) => all.map(points => {
  const spots = points.map(onBall), sum = spots.reduce(([x, y, z], [a, b, c]) => [x + a, y + b, z + c] as Spot, [0, 0, 0] as Spot), size = Math.hypot(...sum) || 1, middle = sum.map(value => value / size) as Spot;
  return { code, spots, middle, reach: Math.sqrt(1 - Math.min(...spots.map(([x, y, z]) => x * middle[0] + y * middle[1] + z * middle[2])) ** 2) };
})));

interface Look { water: string; edge: string; rim: string; dot: string; shades: string[] }
const SPEED = 4, FRAME = 1000 / 30, PULSE = 1_600, NEAREST = 5, START: Turn = { lon: 10, lat: 24 };
const tilt = (lat: number) => Math.max(-80, Math.min(80, lat));

/** Where most of the visitors are, so the globe opens there. */
function towards(dots: MapDot[]): Turn {
  const sum = dots.reduce(([x, y, z], dot) => { const [a, b, c] = onBall([dot.lon, dot.lat]); return [x + a * dot.n, y + b * dot.n, z + c * dot.n]; }, [0, 0, 0]);
  if (Math.hypot(...sum) < 1e-6) return START;
  return { lon: (Math.atan2(sum[1], sum[0]) * 180) / Math.PI, lat: Math.max(-35, Math.min(35, (Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) * 180) / Math.PI)) };
}

/** The world as a ball that turns by itself until somebody takes hold of it. It draws only while it can be seen, and only when something changed. */
export function Globe({ label, dots, rows = [], unit = "visitors", tools = true }: { label: string; dots: MapDot[]; rows?: MapRow[]; unit?: string; tools?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), probe = useRef<HTMLElement>(null), calm = useReducedMotion() ?? false, { theme } = useTheme();
  const [turning, setTurning] = useState(true), [near, setNear] = useState(1), [tip, setTip] = useState<{ left: string; top: string; code?: string; name: string; said: string } | null>(null), [size, setSize] = useState(0);
  const [turn] = useState(() => ({ ...towards(dots) })), held = useRef<{ x: number; y: number; from: Turn } | null>(null), pulses = useRef(new Map<string, { of: string; at: number }>()), stale = useRef(true), look = useRef<Look>(null);
  const moves = turning && !calm;

  const paint = useCallback((now: number) => {
    const node = canvas.current, colours = look.current, context = node?.getContext("2d");
    if (!node || !colours || !context || !size) return;
    const dense = node.width / size, middle = size / 2, radius = (size / 2 - 2) * near, turned = turner(turn), most = Math.max(...rows.map(row => row.value), 0), shade = new Map(rows.filter(row => row.value > 0).map(row => [row.country, Math.round(shadeOf(row.value, most) / 5)]));
    context.setTransform(dense, 0, 0, dense, 0, 0); context.clearRect(0, 0, size, size); context.lineJoin = "round";
    context.beginPath(); context.arc(middle, middle, radius, 0, 2 * Math.PI); context.fillStyle = colours.water; context.fill();
    const groups = new Map<number, Ring[]>();
    for (const ring of rings()) { const at = shade.get(ring.code) ?? 0; groups.set(at, [...(groups.get(at) ?? []), ring]); }
    for (const [at, group] of [...groups].sort(([a], [b]) => a - b)) {
      context.beginPath();
      for (const ring of group) {
        const depth = turned(ring.middle)[2];
        if (depth <= -ring.reach) continue;
        const spots = ring.spots.map(turned), points: (Spot | [number, number])[] = depth >= ring.reach ? spots : inSight(spots);
        points.forEach(([x, y], i) => (i ? context.lineTo(middle + x * radius, middle - y * radius) : context.moveTo(middle + x * radius, middle - y * radius)));
        context.closePath();
      }
      context.fillStyle = colours.shades[at]; context.fill("evenodd"); context.lineWidth = .7; context.strokeStyle = colours.edge; context.stroke();
    }
    context.beginPath(); context.arc(middle, middle, radius, 0, 2 * Math.PI); context.lineWidth = 1; context.strokeStyle = colours.rim; context.stroke();
    let busy = false;
    for (const { dot, x, y, depth } of placed(dots, turned)) {
      if (depth <= 0) continue;
      const across = middle + x * radius, down = middle - y * radius, wide = dotSize(dot.n) / 2, pulse = pulses.current.get(dot.id), part = pulse ? (now - pulse.at) / PULSE : 1;
      if (part < 1 && !calm) { busy = true; context.globalAlpha = 1 - part; context.beginPath(); context.arc(across, down, wide * (1 + 2.4 * (1 - (1 - part) ** 3)), 0, 2 * Math.PI); context.lineWidth = 2; context.strokeStyle = colours.dot; context.stroke(); context.globalAlpha = 1; }
      context.beginPath(); context.arc(across, down, wide + 1.5, 0, 2 * Math.PI); context.fillStyle = colours.edge; context.fill();
      context.beginPath(); context.arc(across, down, wide, 0, 2 * Math.PI); context.fillStyle = colours.dot; context.fill();
    }
    return busy;
  }, [dots, rows, near, size, turn, calm]);

  // Colours come from the page, so the globe follows the theme.
  useEffect(() => {
    const node = probe.current!, read = (colour: string) => { node.style.color = colour; return getComputedStyle(node).color; };
    look.current = { water: read("var(--water)"), edge: read("var(--edge)"), rim: read("var(--border-strong)"), dot: read("var(--accent)"), shades: Array.from({ length: 21 }, (_, i) => read(`color-mix(in oklab, var(--accent) ${i * 5}%, var(--land))`)) };
    stale.current = true;
  }, [theme]);
  useEffect(() => {
    const node = canvas.current!, observer = new ResizeObserver(([entry]) => { const wide = Math.round(entry.contentRect.width), dense = Math.min(2, devicePixelRatio || 1); if (!wide) return; node.width = node.height = Math.round(wide * dense); setSize(wide); stale.current = true; });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const now = performance.now(), known = pulses.current;
    for (const dot of dots) if (dot.fresh && known.get(dot.id)?.of !== dot.fresh) known.set(dot.id, { of: dot.fresh, at: now });
    for (const id of known.keys()) if (!dots.some(dot => dot.id === id)) known.delete(id);
    stale.current = true;
  }, [dots, rows, near]);
  useEffect(() => {
    let asked = 0, last = 0, seen = true;
    const frame = (now: number) => {
      asked = requestAnimationFrame(frame);
      if (!seen || now - last < FRAME - 4) return;
      const passed = Math.min(100, now - last); last = now;
      if (moves && !held.current) { turn.lon -= (SPEED * passed) / 1000; stale.current = true; }
      if (stale.current) { stale.current = false; if (paint(now)) stale.current = true; }
    };
    const observer = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; });
    observer.observe(canvas.current!); asked = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(asked); observer.disconnect(); };
  }, [paint, moves, turn]);

  const stop = () => setTurning(false), go = (lon: number, lat: number) => { stop(); setTip(null); turn.lon += lon; turn.lat = tilt(turn.lat + lat); stale.current = true; };
  const closer = (by: number) => { setTip(null); setNear(now => { const next = Math.min(NEAREST, now * by); return next < 1.02 ? 1 : next; }); };
  const point = (event: PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect(), radius = (size / 2 - 2) * near, x = event.clientX - box.left, y = event.clientY - box.top, percent = (value: number) => `${(value / size) * 100}%`;
    const hit = placed(dots, turner(turn)).filter(spot => spot.depth > 0).map(spot => ({ ...spot, left: size / 2 + spot.x * radius, top: size / 2 - spot.y * radius })).map(spot => ({ ...spot, away: Math.hypot(spot.left - x, spot.top - y) - dotSize(spot.dot.n) / 2 })).filter(spot => spot.away < 8).sort((a, b) => a.away - b.away)[0];
    if (hit) return setTip({ left: percent(hit.left), top: percent(hit.top), name: hit.dot.name, said: hit.dot.said ?? "" });
    const place = rows.length ? under((x - size / 2) / radius, (size / 2 - y) / radius, turn) : null, row = place && rows.find(item => item.value > 0 && outlines().has(item.country) && isIn(place, outlines().get(item.country)!));
    setTip(row ? { left: percent(x), top: percent(y), code: row.country, name: country(row.country), said: row.said } : null);
  };
  const onKey = (event: KeyboardEvent) => {
    const does = { ArrowLeft: () => go(-10, 0), ArrowRight: () => go(10, 0), ArrowUp: () => go(0, 10), ArrowDown: () => go(0, -10), "+": () => closer(1.6), "=": () => closer(1.6), "-": () => closer(1 / 1.6), " ": () => setTurning(!turning), Home: () => { const to = towards(dots); go(to.lon - turn.lon, to.lat - turn.lat); } }[event.key];
    if (does) { event.preventDefault(); does(); }
  };
  const most = [...rows].sort((a, b) => b.value - a.value)[0];

  return <figure className={styles.map}>
    <i ref={probe} hidden />
    <div className={styles.stage}>
      <div className={styles.globe} role="img" tabIndex={0} aria-label={`${label}. The arrow keys turn the globe.${dots.length ? ` ${dots.length === 1 ? "One place" : `${count(dots.length)} places`} on it.` : ""}`} onKeyDown={onKey}
        onPointerDown={event => { if (event.button) return; held.current = { x: event.clientX, y: event.clientY, from: { ...turn } }; }}
        onPointerMove={event => {
          const hold = held.current;
          if (!hold) return point(event);
          const x = event.clientX - hold.x, y = event.clientY - hold.y, degrees = 180 / Math.PI / ((size / 2) * near);
          if (event.currentTarget.dataset.held === undefined) { if (Math.hypot(x, y) < 4) return; event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.dataset.held = ""; stop(); setTip(null); }
          turn.lon = hold.from.lon - x * degrees; turn.lat = tilt(hold.from.lat + y * degrees); stale.current = true;
        }}
        onPointerUp={event => { const moved = event.currentTarget.dataset.held !== undefined; held.current = null; delete event.currentTarget.dataset.held; if (!moved && event.pointerType === "touch") { stop(); point(event); } }}
        onPointerCancel={event => { held.current = null; delete event.currentTarget.dataset.held; }} onPointerLeave={event => { if (event.pointerType !== "touch") setTip(null); }}>
        <canvas ref={canvas} className={styles.ball} aria-hidden="true" />
      </div>
      {tip && <Tip {...tip} wide={size} />}
    </div>
    {tools && <div className={styles.foot}>
      {most && most.value > 0 && <span className={styles.legend}><i aria-hidden="true" />{count(most.value)} {unit}</span>}
      <span className={styles.tools}>
        {!calm && <button type="button" className={styles.tool} aria-label={turning ? "Stop turning" : "Let it turn"} onClick={() => setTurning(!turning)}><Icon icon={turning ? PauseIcon : PlayIcon} size={14} /></button>}
        <button type="button" className={styles.tool} aria-label="Zoom out" disabled={near === 1} onClick={() => closer(1 / 1.6)}><Icon icon={MinusSignIcon} size={14} /></button>
        <button type="button" className={styles.tool} aria-label="Zoom in" disabled={near >= NEAREST} onClick={() => closer(1.6)}><Icon icon={PlusSignIcon} size={14} /></button>
      </span>
    </div>}
  </figure>;
}

/** Large dots first, so that a small one is never hidden below a large one. */
const placed = (dots: MapDot[], turned: (spot: Spot) => Spot) => [...dots].sort((a, b) => b.n - a.n).map(dot => { const [x, y, depth] = turned(onBall([dot.lon, dot.lat])); return { dot, x, y, depth }; });

/** A dot for each country, for sites that do not know more than that. */
export const dotsOf = (rows: MapRow[]): MapDot[] => rows.flatMap(row => { const middle = row.value > 0 ? middleOf(row.country) : null; return middle ? [{ id: row.country, lon: middle[0], lat: middle[1], n: row.value, name: country(row.country), said: row.said }] : []; });
