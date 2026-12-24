"use client";
import { useEffect, useState, type ComponentProps } from "react";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { Button } from "@/components/arc/button/button";
import type { Mark as Noted } from "@/lib/query/marks.ts";
import type { UnusualDay } from "@/lib/query/unusual.ts";
import { NotesBox } from "./box";
import { MARK } from "./kinds.ts";

/** A chart with what happened above it, and the days unlike others. A mark opens its days, so does the box of any point, and an editor can write something down. */
export function NotedBoard({ notes: { siteId, timezone, currency, editable, marks, unusual, today, filtered }, tools, ...board }: ComponentProps<typeof MetricBoard> & { notes: { siteId: string; timezone: string; currency: string; editable: boolean; marks: Noted[]; /** The days unlike others. They come later where looking for them takes longer than the figures. */ unusual?: UnusualDay[] | Promise<UnusualDay[]>; today: string; /** Only some visitors are shown, and what is unusual is known of all of them together. */ filtered?: boolean } }) {
  const [open, setOpen] = useState<{ from: string; to: string; writing?: true } | null>(null);
  const [came, setCame] = useState<{ of: unknown; days: UnusualDay[] } | null>(null), waits = !!unusual && !Array.isArray(unusual), strange = waits ? (came?.of === unusual ? came.days : []) : (unusual as UnusualDay[] | undefined) ?? [];
  useEffect(() => { if (!unusual || Array.isArray(unusual)) return; let gone = false; unusual.then(days => { if (!gone) setCame({ of: unusual, days }); }, () => {}); return () => { gone = true; }; }, [unusual]);
  const show = (first: number, last: number) => { const hit = [...marks, ...strange.map(({ point, day }) => ({ point, from: day, to: day }))].filter(({ point }) => point >= first && point <= last).sort((a, b) => a.point - b.point); if (hit.length) setOpen({ from: hit[0].from, to: hit.at(-1)!.to }); };
  // The one that explains the figure stands first. The room above the chart is kept while they are on their way, so that nothing jumps.
  const all = [...strange.map(({ point, text }) => ({ at: point, kind: "unusual" as const, count: 1, lines: [text] })), ...marks.map(({ point, kind, count, lines }) => ({ at: point, kind: MARK[kind], count, lines }))];
  return <>
    <MetricBoard {...board} marks={all.length || waits ? all : undefined} onMark={show} remark={index => strange.find(({ point }) => point === index)?.text} onDay={(from, to) => setOpen({ from, to })} onNote={editable ? (from, to) => setOpen({ from, to, writing: true }) : undefined}
      tools={<>{editable && <Button variant="ghost" size="sm" onClick={() => setOpen({ from: today, to: today, writing: true })}>Add a note</Button>}{tools}</>} />
    {open && <NotesBox key={`${open.from} ${open.to}`} siteId={siteId} timezone={timezone} currency={currency} editable={editable} filtered={filtered} {...open} onClose={() => setOpen(null)} />}
  </>;
}
