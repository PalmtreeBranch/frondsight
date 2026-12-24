"use client";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { count, money, several } from "@/lib/format.ts";
import type { ActiveDay } from "@/lib/query/timeline.ts";
import { useQuery } from "./controls";
import { cx, ui } from "./ui";
import styles from "./way.module.css";

const named = (day: string, how: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...how }).format(new Date(`${day}T12:00:00Z`));
/** Four steps. By quarters of the largest day one very busy day would make all others look the same, so it goes by the ranks of the days. */
function stepsOf(days: ActiveDay[]): (day: ActiveDay) => number {
  const sizes = [...new Set(days.map(({ events, pages }) => events + pages).filter(Boolean))].sort((a, b) => a - b);
  return ({ events, pages }) => { const size = events + pages; return size ? Math.ceil(((sizes.indexOf(size) + 1) / sizes.length) * 4) : 0; };
}

/** The last half year, a square for each day. One that is pressed leaves only that day in the timeline. The arrow keys go from day to day. */
export function HalfYear({ days, day, currency, goal, children }: { days: ActiveDay[]; day: string | null; currency: string; /** What the dot stands for. */ goal: string; children: ReactNode }) {
  const { set } = useQuery(), box = useRef<HTMLDivElement>(null), chosen = days.findIndex(one => one.date === day), [at, setAt] = useState(chosen < 0 ? days.length - 1 : chosen), [over, setOver] = useState<number | null>(null), stepOf = stepsOf(days);
  const words = ({ date, events, pages, paid, goal: reached }: ActiveDay) => `${named(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}: ${[events && several(events, "event"), pages && several(pages, "page view"), reached && goal, paid !== null && `${paid < 0 ? "got back" : "paid"} ${money(Math.abs(paid), currency)}`].filter(Boolean).join(", ") || "nothing"}`;
  const move = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7, Home: -at, End: days.length - 1 - at }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    const next = at + by;
    if (next >= 0 && next < days.length) { setAt(next); box.current?.querySelectorAll("button")[next]?.focus(); }
  };
  const months = days.filter((_, i) => i % 7 === 0).map(({ date }) => named(date, { month: "short" })), shown = over ?? (chosen < 0 ? null : chosen);
  return <section className={ui.card} aria-label="The last 26 weeks"><h2 className={ui.cardTitle} style={{ marginBottom: 12 }}>The last 26 weeks</h2><div className={styles.half}>
    <div>
      <div className={styles.months} aria-hidden="true">{months.map((month, i) => <span key={i}>{month !== months[i - 1] && (i > 0 || month === months[2]) ? month : ""}</span>)}</div>
      <div ref={box} className={styles.days} role="group" aria-label="Days, moved through with the arrow keys" onKeyDown={move} onMouseLeave={() => setOver(null)}>
        {days.map((one, i) => <button key={one.date} type="button" tabIndex={i === at ? 0 : -1} aria-label={words(one)} aria-pressed={one.date === day} data-step={stepOf(one) || undefined} data-goal={one.goal || undefined} data-paid={one.paid !== null || undefined}
          onMouseEnter={() => setOver(i)} onFocus={() => { setAt(i); setOver(i); }} onBlur={() => setOver(null)} onClick={() => set({ day: one.date === day ? null : one.date }, { replace: true })} />)}
      </div>
      <p className={styles.said} aria-hidden="true">{shown === null ? "Choose a day to see only that one below." : words(days[shown])}</p>
      <div className={styles.key} aria-hidden="true"><span>Less {[0, 1, 2, 3, 4].map(step => <i key={step} data-step={step || undefined} />)} more</span><span><i data-goal="" /> {goal.charAt(0).toUpperCase() + goal.slice(1)}</span><span><i data-paid="" /> Payment</span></div>
    </div>
    <div>{children}</div>
  </div></section>;
}
