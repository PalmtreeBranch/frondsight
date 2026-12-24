"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { paint, type Color } from "@/lib/colors.ts";
import { colorsOf, drawnOf, MOST_LINES, type EventLine } from "@/lib/event-lines.ts";
import { useToast } from "./providers";
import { SeriesChart } from "./series-chart";
import { ui } from "./ui";
import styles from "./event-lines.module.css";

/** In the address in place of names, when somebody took every line away. */
const NONE = "$none";
interface Lines { drawn: Map<string, Color>; toggle: (name: string) => void }
const LinesContext = createContext<Lines>({ drawn: new Map(), toggle: () => {} });

/**
 * One chart for the events of the list, and the ticks in the list that choose its lines. All curves are on the page already, so a
 * tick asks nobody. The choice stands in the address as `line`, and holds while somebody sorts, searches or changes the period.
 * Whoever comes back to the page gets it as it was when the server was last asked, so the address itself goes first.
 */
export function EventLines({ lines, asked, points, openFrom, children }: { /** The events of the list, the most frequent first. */ lines: EventLine[]; /** The names in the address. */ asked: string[]; points: { label: string; long: string }[]; openFrom?: number; children: ReactNode }) {
  const search = useSearchParams(), [ticked, setTicked] = useState<string[] | null>(() => { const there = search.getAll("line"), named = there.length ? there : asked; return named.length ? named.filter(name => name !== NONE) : null; }), pathname = usePathname(), toast = useToast();
  const shown = useMemo(() => drawnOf(lines, ticked), [lines, ticked]), drawn = useMemo(() => colorsOf(shown), [shown]);
  useEffect(() => {
    const wanted = ticked && (ticked.length ? ticked : [NONE]), there = search.getAll("line");
    if (!wanted || (there.length === wanted.length && there.every((name, i) => name === wanted[i]))) return;
    const next = new URLSearchParams(window.location.search); next.delete("line");
    for (const name of wanted) next.append("line", name);
    window.history.replaceState(null, "", `${pathname}?${next}`);
  }, [ticked, search, pathname]);
  const toggle = (name: string) => {
    if (drawn.has(name)) return setTicked((ticked ?? shown.map(line => line.name)).filter(other => other !== name));
    if (shown.length >= MOST_LINES) return toast("Eight lines are the most", "Take one away first.");
    setTicked([...(ticked ?? shown.map(line => line.name)), name]);
  };
  return <LinesContext.Provider value={{ drawn, toggle }}>
    <div className={ui.card}>{shown.length ? <SeriesChart key={shown.map(line => line.name).join("\n")} kind="lines" label="Events" unit="count" total="Together" openFrom={openFrom} series={shown.map(({ name, title }) => ({ key: name, name: title, color: drawn.get(name) }))} points={points.map((point, i) => ({ ...point, values: shown.map(line => line.trend[i] ?? 0) }))} />
      : <p className={ui.muted}>Tick an event in the list to draw it here.</p>}</div>
    {children}
  </LinesContext.Provider>;
}

/** The tick of one event, in the colour of its line. */
export function LineTick({ name, title }: { name: string; title: string }) {
  const { drawn, toggle } = useContext(LinesContext), color = drawn.get(name);
  return <span className={styles.tick} style={color && ({ "--mine": paint(color) } as React.CSSProperties)}><Checkbox aria-label={`Draw ${title}`} checked={!!color} onCheckedChange={() => toggle(name)} /></span>;
}
