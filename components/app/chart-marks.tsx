"use client";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { several } from "@/lib/format.ts";
import { gather, type Mark, type MarkKind } from "./series-math.ts";
import styles from "./series-chart.module.css";

const KINDS: Record<MarkKind, { one: string; many: string; shape: string }> = {
  note: { one: "note", many: "notes", shape: "M8 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z" },
  release: { one: "release or commit", many: "releases and commits", shape: "M4 4h8v8H4Z" },
  mention: { one: "mention", many: "mentions", shape: "M8 2.5 13.5 8 8 13.5 2.5 8Z" },
  site: { one: "new site", many: "new sites", shape: "M8 3 13.5 12.5h-11Z" },
  unusual: { one: "unusual day", many: "unusual days", shape: "M6.7 2.5h2.6v6.6H6.7ZM6.7 10.9h2.6v2.6H6.7Z" },
};
const SHOWN = 3;

/**
 * What happened, in a row above a chart: pointing at one tells the first of it, and a click opens the days it stands for.
 * `width` is that of the plot in pixels, and `left` says where a point lies in it. It stands beside the plot and not in it,
 * because whoever hears a chart hears it as one picture, in which nothing can be pressed.
 */
export function Marks({ marks, points, width, left, onMark }: { marks: Mark[]; points: { long: string }[]; width: number; left: (at: number) => number; onMark: (from: number, to: number) => void }) {
  const groups = gather(marks.filter(mark => mark.at >= 0 && mark.at < points.length), left);
  return <div className={styles.marks}>{groups.map(({ from, to, left: x, kind, count, lines, mixed }) => {
    const { one, many, shape } = KINDS[kind], when = from === to ? points[from].long : `${points[from].long} to ${points[to].long}`, what = mixed ? `${count} things that happened` : several(count, one, many), more = count - Math.min(SHOWN, lines.length);
    return <Tooltip key={from} content={<span className={styles.told}><span className={styles.when}>{when}</span>{lines.slice(0, SHOWN).map((line, i) => <span key={i} className={styles.told1}>{line}</span>)}{more > 0 && lines.length > 0 && <span className={styles.when}>and {more} more</span>}</span>}>
      <button type="button" className={styles.mark} data-kind={kind} style={{ left: `${Math.min(100, Math.max(0, (x / width) * 100))}%` }} aria-label={`${when}: ${what}`} onClick={() => onMark(from, to)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={shape} /></svg>{count > 1 && <span aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </button>
    </Tooltip>;
  })}</div>;
}
