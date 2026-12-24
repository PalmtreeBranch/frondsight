"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useReducedMotion } from "motion/react";
import { MinusSignIcon, PauseIcon, PlayIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { useTheme } from "@/components/app/providers";
import { count, country } from "@/lib/format.ts";
import { Tip, dotSize, shadeOf, type MapDot, type MapRow } from "./country-map";
import { Crowd, type Mover, type Standing } from "./crowd";
import { inSight, isIn, middleOf, onBall, outlines, turner, under, type Spot, type Turn } from "./shapes.ts";
import styles from "./map.module.css";

/** A ring on the ball, with the direction of its middle and how far it reaches from there. Most rings are wholly in sight or wholly not, and need no cutting. */
interface Ring { code: string; spots: Spot[]; middle: Spot; reach: number }
let cut: Ring[] | undefined;
const rings = () => (cut ??= [...outlines()].flatMap(([code, all]) => all.map(points => {
  const spots = points.map(onBall), sum = spots.reduce(([x, y, z], [a, b, c]) => [x + a, y + b, z + c] as Spot, [0, 0, 0] as Spot), size = Math.hypot(...sum) || 1, middle = sum.map(value => value / size) as Spot;
  return { code, spots, middle, reach: Math.sqrt(1 - Math.min(...spots.map(([x, y, z]) => x * middle[0] + y * middle[1] + z * middle[2])) ** 2) };
})));

interface Look { water: string; edge: string; rim: string; dot: string; on: string; shades: string[] }
const SPEED = 4, FRAME = 1000 / 30, PULSE = 1_600, NEAREST = 5, START: Turn = { lon: 10, lat: 24 };
const NONE: string[] = [];
const tilt = (lat: number) => Math.max(-80, Math.min(80, lat));

/** Where most of the visitors are, so the globe opens there. */
function towards(dots: MapDot[]): Turn {
  const sum = dots.reduce(([x, y, z], dot) => { const [a, b, c] = onBall([dot.lon, dot.lat]); return [x + a * dot.n, y + b * dot.n, z + c * dot.n]; }, [0, 0, 0]);
  if (Math.hypot(...sum) < 1e-6) return START;
  return { lon: (Math.atan2(sum[1], sum[0]) * 180) / Math.PI, lat: Math.max(-35, Math.min(35, (Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) * 180) / Math.PI)) };
}

/** The world as a ball that turns by itself until somebody takes hold of it. It draws only while it can be seen, and only when something changed. A country that is `picked` has a line around it. */
export function Globe({ label, dots, rows = [], people, unit = "visitors", picked = NONE, onPick, onPerson, tools = true }: { label: string; dots: MapDot[]; rows?: MapRow[]; /** Everybody with a face, whoever did something last first. */ people?: Standing[]; unit?: string; picked?: string[]; onPick?: (country: string) => void; onPerson?: (visit: string) => void; tools?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), probe = useRef<HTMLElement>(null), calm = useReducedMotion() ?? false, { theme } = useTheme();
  const [turning, setTurning] = useState(true), [near, setNear] = useState(1), [tip, setTip] = useState<{ left: string; top: string; code?: string; name: string; said: string; /** Whose face it is about. */ visit?: string } | null>(null), [size, setSize] = useState(0);
  const [turn] = useState(() => ({ ...towards(dots) })), held = useRef<{ x: number; y: number; from: Turn } | null>(null), pulses = useRef(new Map<string, { of: string; at: number }>()), stale = useRef(true), look = useRef<Look>(null), crowd = useRef<Mover>(null), over = useRef(false);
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
    if (picked.length) {
      context.beginPath();
      for (const ring of rings()) if (picked.includes(ring.code) && turned(ring.middle)[2] > -ring.reach) { inSight(ring.spots.map(turned)).forEach(([x, y], i) => (i ? context.lineTo(middle + x * radius, middle - y * radius) : context.moveTo(middle + x * radius, middle - y * radius))); context.closePath(); }
      context.lineWidth = 1.4; context.strokeStyle = colours.on; context.stroke();
    }
    context.beginPath(); context.arc(middle, middle, radius, 0, 2 * Math.PI); context.lineWidth = 1; context.strokeStyle = colours.rim; context.stroke();
    crowd.current?.move(turned, middle, radius);
    let busy = false;
    for (const { dot, x, y, depth } of placed(dots, turned)) {
      if (depth <= 0) continue;
      const across = middle + x * radius, down = middle - y * radius, wide = dotSize(dot.n) / 2, pulse = pulses.current.get(dot.id), part = pulse ? (now - pulse.at) / PULSE : 1;
      if (part < 1 && !calm) { busy = true; context.globalAlpha = 1 - part; context.beginPath(); context.arc(across, down, wide * (1 + 2.4 * (1 - (1 - part) ** 3)), 0, 2 * Math.PI); context.lineWidth = 2; context.strokeStyle = colours.dot; context.stroke(); context.globalAlpha = 1; }
      context.beginPath(); context.arc(across, down, wide + 1.5, 0, 2 * Math.PI); context.fillStyle = colours.edge; context.fill();
      context.beginPath(); context.arc(across, down, wide, 0, 2 * Math.PI); context.fillStyle = colours.dot; context.fill();
    }
    return busy;
  }, [dots, rows, near, size, turn, calm, picked]);

  // Colours come from the page, so the globe follows the theme.
  useEffect(() => {
    const node = probe.current!, read = (colour: string) => { node.style.color = colour; return getComputedStyle(node).color; };
    look.current = { water: read("var(--water)"), edge: read("var(--edge)"), rim: read("var(--border-strong)"), dot: read("var(--accent)"), on: read("var(--foreground)"), shades: Array.from({ length: 21 }, (_, i) => read(`color-mix(in oklab, var(--accent) ${i * 5}%, var(--land))`)) };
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
  }, [dots, rows, near, people, picked]);
  useEffect(() => {
    let asked = 0, last = 0, seen = true;
    const frame = (now: number) => {
      asked = requestAnimationFrame(frame);
      if (!seen || now - last < FRAME - 4) return;
      const passed = Math.min(100, now - last); last = now;
      // It waits while somebody points at it, or they would never hit a face.
      if (moves && !held.current && !over.current) { turn.lon -= (SPEED * passed) / 1000; stale.current = true; }
      if (stale.current) { stale.current = false; if (paint(now)) stale.current = true; }
    };
    const observer = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; });
    observer.observe(canvas.current!); asked = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(asked); observer.disconnect(); };
  }, [paint, moves, turn]);

  const stop = () => setTurning(false), go = (lon: number, lat: number) => { stop(); setTip(null); turn.lon += lon; turn.lat = tilt(turn.lat + lat); stale.current = true; };
  const closer = (by: number) => { setTip(null); setNear(now => { const next = Math.min(NEAREST, now * by); return next < 1.02 ? 1 : next; }); };
  /** Shows what is below the pointer, and says which country that is. */
  const point = (event: PointerEvent): string | undefined => {
    const box = canvas.current!.getBoundingClientRect(), radius = (size / 2 - 2) * near, x = event.clientX - box.left, y = event.clientY - box.top, percent = (value: number) => `${(value / size) * 100}%`;
    const hit = placed(dots, turner(turn)).filter(spot => spot.depth > 0).map(spot => ({ ...spot, left: size / 2 + spot.x * radius, top: size / 2 - spot.y * radius })).map(spot => ({ ...spot, away: Math.hypot(spot.left - x, spot.top - y) - dotSize(spot.dot.n) / 2 })).filter(spot => spot.away < 8).sort((a, b) => a.away - b.away)[0];
    if (hit) { setTip({ left: percent(hit.left), top: percent(hit.top), name: hit.dot.name, said: hit.dot.said ?? "" }); return hit.dot.code; }
    const place = rows.length ? under((x - size / 2) / radius, (size / 2 - y) / radius, turn) : null, row = place && rows.find(item => item.value > 0 && outlines().has(item.country) && isIn(place, outlines().get(item.country)!));
    setTip(row ? { left: percent(x), top: percent(y), code: row.country, name: country(row.country), said: row.said } : null);
    return row?.country;
  };
  const onKey = (event: KeyboardEvent) => {
    const does = { ArrowLeft: () => go(-10, 0), ArrowRight: () => go(10, 0), ArrowUp: () => go(0, 10), ArrowDown: () => go(0, -10), "+": () => closer(1.6), "=": () => closer(1.6), "-": () => closer(1 / 1.6), " ": () => setTurning(!turning), Home: () => { const to = towards(dots); go(to.lon - turn.lon, to.lat - turn.lat); } }[event.key];
    if (does) { event.preventDefault(); does(); }
  };
  const most = [...rows].sort((a, b) => b.value - a.value)[0];

  return <figure className={styles.map}>
    <i ref={probe} hidden />
    <div className={styles.stage} data-ball onPointerEnter={event => { over.current = event.pointerType === "mouse"; }} onPointerLeave={() => { over.current = false; }}>
      <div className={styles.globe} role="img" tabIndex={0} aria-label={`${label}. The arrow keys turn the globe.${dots.length ? ` ${dots.length === 1 ? "One place" : `${count(dots.length)} places`} on it.` : ""}`} onKeyDown={onKey}
        onPointerDown={event => { if (event.button) return; held.current = { x: event.clientX, y: event.clientY, from: { ...turn } }; }}
        onPointerMove={event => {
          const hold = held.current;
          if (!hold) { const code = point(event); if (code && onPick) event.currentTarget.dataset.does = ""; else delete event.currentTarget.dataset.does; return; }
          const x = event.clientX - hold.x, y = event.clientY - hold.y, degrees = 180 / Math.PI / ((size / 2) * near);
          if (event.currentTarget.dataset.held === undefined) { if (Math.hypot(x, y) < 4) return; event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.dataset.held = ""; stop(); setTip(null); }
          turn.lon = hold.from.lon - x * degrees; turn.lat = tilt(hold.from.lat + y * degrees); stale.current = true;
        }}
        onPointerUp={event => { const moved = event.currentTarget.dataset.held !== undefined; held.current = null; delete event.currentTarget.dataset.held; if (moved || event.button) return; if (event.pointerType === "touch") stop(); const code = point(event); if (code && onPick) { setTip(null); onPick(code); } }}
        onPointerCancel={event => { held.current = null; delete event.currentTarget.dataset.held; }} onPointerLeave={event => { if (event.pointerType !== "touch") setTip(null); }}>
        <canvas ref={canvas} className={styles.ball} aria-hidden="true" />
      </div>
      {people && people.length > 0 && size > 0 && <Crowd ref={crowd} dots={dots} people={people} radius={(size / 2 - 2) * near} said={size < 420 ? 3 : 6} onPerson={onPerson && (visit => { setTip(null); onPerson(visit); })} onHover={found => {
        if (!found) return setTip(null);
        const { dot } = found.group, [x, y] = turner(turn)(onBall([dot.lon, dot.lat])), radius = (size / 2 - 2) * near;
        setTip({ left: `${50 + (50 * x * radius) / (size / 2)}%`, top: `${50 - (50 * y * radius) / (size / 2)}%`, visit: found.person.id, name: found.person.name, said: [dots.find(one => one.id === found.person.at)?.name, found.person.did].filter(Boolean).join(": ") });
      }} />}
      {tip && (!tip.visit || people?.some(one => one.id === tip.visit)) && <Tip {...tip} wide={size} />}
    </div>
    {tools && <div className={styles.foot}>
      {most && most.value > 0 && <span className={styles.legend}><i aria-hidden="true" />{count(most.value)} {most.value === 1 ? unit.replace(/s$/, "") : unit}</span>}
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
