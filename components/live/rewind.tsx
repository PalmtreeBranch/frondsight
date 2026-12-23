"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PauseIcon, PlayIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { ui } from "@/components/app/ui";
import { clock, several } from "@/lib/format.ts";
import type { LiveMoment } from "@/lib/query/live.ts";
import styles from "./live.module.css";

const PACE = 700;

/** The last eight hours as a row of bars that can be gone through, by hand or by itself. The last bar is now. */
export function Rewind({ steps, now, at, timezone, onChange }: { steps: LiveMoment[]; /** Visitors at this moment. */ now: number; /** The moment that is shown, or null for now. */ at: string | null; timezone: string; onChange: (at: string | null) => void }) {
  const [playing, setPlaying] = useState(false), strip = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), last = steps.length;
  const found = at === null ? last : steps.findIndex(step => step.at === at), index = found < 0 ? 0 : found, most = Math.max(...steps.map(step => step.visitors), now, 1);
  const go = (to: number) => onChange(to >= last ? null : steps[Math.max(0, to)].at), said = (i: number) => (i >= last ? `Now, ${several(now, "visitor")}` : `${clock(steps[i].at, timezone)}, ${several(steps[i].visitors, "visitor")}`);
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => { if (index + 1 >= last) setPlaying(false); go(index + 1); }, PACE);
    return () => clearTimeout(timer);
  }); // Every step starts the wait for the next one.
  const pick = (event: PointerEvent) => { const box = strip.current!.getBoundingClientRect(), to = Math.max(0, Math.min(last, Math.floor(((event.clientX - box.left) / box.width) * (last + 1)))); if (to !== index) go(to); };
  return <div className={styles.rewind}>
    <Button variant="secondary" size="sm" iconOnly aria-label={playing ? "Stop playing" : "Play the last eight hours"} onClick={() => { if (!playing && index >= last) go(0); setPlaying(!playing); }}><Icon icon={playing ? PauseIcon : PlayIcon} /></Button>
    <div className={styles.past}>
      <div ref={strip} className={styles.strip} onPointerDown={event => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); setPlaying(false); pick(event); input.current?.focus({ preventScroll: true }); }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event); }}>
        {[...steps.map(step => step.visitors), now].map((n, i) => <span key={i < last ? steps[i].at : "now"} data-on={i === index ? "" : undefined} data-now={i === last ? "" : undefined}><i style={{ height: `${(n / most) * 100}%` }} /></span>)}
        <input ref={input} type="range" min={0} max={last} step={1} value={index} aria-label="Go back in the last eight hours" aria-valuetext={said(index)} onChange={event => { setPlaying(false); go(Number(event.target.value)); }} />
      </div>
      <div className={styles.hours} aria-hidden="true">{steps.map((step, i) => (new Date(step.at).getUTCMinutes() === new Date(steps[0].at).getUTCMinutes() && i % 8 === 0 && last - i > 3 ? <span key={step.at} style={{ left: `${((i + .5) / (last + 1)) * 100}%` }} data-first={i === 0 ? "" : undefined}>{clock(step.at, timezone)}</span> : null))}<span data-last="">Now</span></div>
    </div>
  </div>;
}

/** Visitors in each of the last thirty minutes. The pointer or the arrow keys pick a minute and say it. */
export function Minutes({ minutes }: { minutes: number[] }) {
  const [active, setActive] = useState<number | null>(null), describedBy = useId(), most = Math.max(...minutes, 1), last = minutes.length - 1;
  const said = active === null ? "" : `${active === last ? "This minute" : `${last - active} min ago`}: ${several(minutes[active], "visitor")}`;
  const onKey = (event: KeyboardEvent) => {
    const next = { ArrowLeft: Math.max(0, (active ?? last + 1) - 1), ArrowRight: Math.min(last, (active ?? last - 1) + 1), Home: 0, End: last }[event.key];
    if (event.key === "Escape" && active !== null) { event.preventDefault(); event.stopPropagation(); setActive(null); } else if (next !== undefined) { event.preventDefault(); setActive(next); }
  };
  return <div className={styles.minutes}>
    <div className={styles.strip} role="img" tabIndex={0} aria-label="Visitors in each of the last 30 minutes. Arrow keys read out one minute after the other." aria-describedby={describedBy} onKeyDown={onKey} onBlur={() => setActive(null)}
      onPointerMove={event => { const box = event.currentTarget.getBoundingClientRect(); setActive(Math.max(0, Math.min(last, Math.floor(((event.clientX - box.left) / box.width) * minutes.length)))); }} onPointerLeave={() => setActive(null)}>
      {minutes.map((n, i) => <span key={i} data-on={i === active ? "" : undefined}><i style={{ height: `${(n / most) * 100}%` }} /></span>)}
    </div>
    <span className={ui.hint} aria-hidden="true">{said || "The last 30 minutes"}</span>
    <span id={describedBy} className={ui.unseen} role="status">{said}</span>
  </div>;
}
