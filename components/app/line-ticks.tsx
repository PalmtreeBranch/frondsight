"use client";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Button } from "@/components/arc/button/button";
import styles from "./line-ticks.module.css";
import { useQuery } from "./use-query.ts";

/** Which rows are ticked, for all ticks of a table. The address holds them, so a link shows the same lines. */
const Ticks = createContext<{ ticked: string[]; full: boolean; most: number; turn: (value: string | null) => void } | null>(null);
export function LineTicks({ most, name = "line", gone = [], children }: { most: number; /** What the address calls them, on a page with two such tables. */ name?: string; /** What the address names and the table does not have, such as a channel after somebody went on to countries. */ gone?: string[]; children: ReactNode }) {
  const { search, set } = useQuery(), given = [...new Set(search.getAll(name))].filter(value => value && !gone.includes(value)).slice(0, most).join("\0");
  const ticks = useMemo(() => { const ticked = given ? given.split("\0") : []; return { ticked, most, full: ticked.length >= most, turn: (value: string | null) => set({ [name]: value === null ? null : ticked.includes(value) ? ticked.filter(one => one !== value) : [...ticked, value] }, { series: true }) }; }, [given, most, name, set]);
  return <Ticks value={ticks}>{children}</Ticks>;
}
/** In front of a row. */
export function LineTick({ value, name }: { value: string; name: string }) {
  const ticks = useContext(Ticks);
  if (!ticks) return null;
  const on = ticks.ticked.includes(value), full = ticks.full && !on;
  return <label className={styles.tick} title={full ? `${ticks.most} lines at most` : "Draw it over time"}><input type="checkbox" checked={on} disabled={full} aria-label={`Draw ${name} over time`} onChange={() => ticks.turn(value)} /></label>;
}
export function NoLines() {
  const ticks = useContext(Ticks);
  return ticks && <Button variant="ghost" size="sm" className={styles.away} onClick={() => ticks.turn(null)}>Take the lines away</Button>;
}
