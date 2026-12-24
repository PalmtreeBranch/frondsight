"use client";
import { useState, type ComponentProps } from "react";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { Button } from "@/components/arc/button/button";
import type { Mark as Noted } from "@/lib/query/marks.ts";
import { NotesBox } from "./box";
import { MARK } from "./kinds.ts";

/** A chart with what happened above it. A mark opens its days, and an editor can write something down. */
export function NotedBoard({ notes: { siteId, timezone, currency, editable, marks, today }, tools, ...board }: ComponentProps<typeof MetricBoard> & { notes: { siteId: string; timezone: string; currency: string; editable: boolean; marks: Noted[]; today: string } }) {
  const [open, setOpen] = useState<{ from: string; to: string; writing?: true } | null>(null);
  const show = (first: number, last: number) => { const hit = marks.filter(({ point }) => point >= first && point <= last); if (hit.length) setOpen({ from: hit[0].from, to: hit.at(-1)!.to }); };
  return <>
    <MetricBoard {...board} marks={marks.map(({ point, kind, count, lines }) => ({ at: point, kind: MARK[kind], count, lines }))} onMark={show} onNote={editable ? (from, to) => setOpen({ from, to, writing: true }) : undefined}
      tools={<>{editable && <Button variant="ghost" size="sm" onClick={() => setOpen({ from: today, to: today, writing: true })}>Add a note</Button>}{tools}</>} />
    {open && <NotesBox key={`${open.from} ${open.to}`} siteId={siteId} timezone={timezone} currency={currency} editable={editable} {...open} onClose={() => setOpen(null)} />}
  </>;
}
