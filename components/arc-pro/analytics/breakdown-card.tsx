"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { useEffect, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { useQuery } from "@/components/app/controls";
import { count, flag, percent } from "@/lib/format.ts";
import { valueLabel } from "@/lib/labels.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { BreakdownKey, BreakdownRow } from "@/lib/query/web.ts";
import styles from "./analytics.module.css";

const COLUMN = { page: "Views", event: "Times" } as Record<string, string>;

/** One question per card: five answers, each a filter for the whole page, and the full list one click away. */
export function BreakdownCard({ siteId, title, tabs, first, empty }: { siteId: string; title: string; tabs: { key: BreakdownKey; label: string }[]; first: BreakdownRow[]; empty: string }) {
  const search = useSearchParams().toString(), [tab, setTab] = useState<BreakdownKey>(tabs[0].key), [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ id: string; rows?: BreakdownRow[]; failed?: boolean }>({ id: "" }), [all, setAll] = useState<{ id: string; rows?: BreakdownRow[]; failed?: boolean }>({ id: "" });
  const id = `${tab}?${search}`, own = tab !== tabs[0].key;
  const read = async (limit: number) => { const params = new URLSearchParams(search); params.set("by", tab); params.set("limit", String(limit)); const response = await fetch(`/api/app/${siteId}/breakdown?${params}`); if (!response.ok) throw new Error(); return response.json() as Promise<BreakdownRow[]>; };
  useEffect(() => {
    if (!own) return;
    let stopped = false;
    read(6).then(rows => { if (!stopped) setLoaded({ id, rows }); }, () => { if (!stopped) setLoaded({ id, failed: true }); });
    return () => { stopped = true; };
  }, [id, own]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = own ? (loaded.id === id ? loaded : { id }) : { id, rows: first };
  const rows = "rows" in state ? state.rows : undefined, failed = "failed" in state && state.failed;
  const showAll = () => { setOpen(true); if (all.id !== id || !all.rows) { setAll({ id }); read(500).then(list => setAll({ id, rows: list }), () => setAll({ id, failed: true })); } };

  return <section className={`${styles.card} ${styles.insight}`} aria-label={title}>
    <div className={styles.cardHead}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {tabs.length > 1 && <SegmentedControl className={styles.cardTabs} label={title} options={tabs.map(item => ({ value: item.key, label: item.label }))} value={tab} onValueChange={next => setTab(next as BreakdownKey)} />}
    </div>
    <div className={styles.insightCols} aria-hidden="true"><span>{tabs.find(item => item.key === tab)!.label}</span><span>Visitors</span><span>{COLUMN[tab] ?? "Share"}</span></div>
    <Rows rows={rows?.slice(0, 5)} failed={failed} by={tab} empty={empty} />
    {(rows?.length ?? 0) > 5 && <Button variant="ghost" size="sm" type="button" className={styles.cardFoot} aria-label={`Show all: ${title.toLowerCase()}`} onClick={showAll}>Show all</Button>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent title={title} description="Choose a row to filter the whole page by it.">
      <div className={styles.screen}><div className={styles.insight} style={{ border: 0, padding: 0, maxHeight: "min(60dvh, 560px)", overflowY: "auto" }}><Rows rows={all.id === id ? all.rows : undefined} failed={all.failed} by={tab} empty={empty} onPick={() => setOpen(false)} /></div></div>
    </DialogContent></Dialog>
  </section>;
}

function Rows({ rows, failed, by, empty, onPick }: { rows?: BreakdownRow[]; failed?: boolean; by: BreakdownKey; empty: string; onPick?: () => void }) {
  const { search, set } = useQuery(), [, start] = useTransition(), most = Math.max(...(rows ?? []).map(row => row.visitors), 1);
  if (failed) return <p className={styles.empty} role="alert">This list could not be read. Reload the page to try again.</p>;
  return <ul className={styles.list} aria-busy={!rows}>
    {!rows ? <li className={styles.empty}>Loading…</li> : !rows.length ? <li className={styles.empty}>{empty}</li> : rows.map(row => {
      const on = search.getAll(by).includes(row.value), label = by === "event" ? humanEvent(row.value) : valueLabel(by, row.value);
      return <li key={row.value}><button type="button" className={styles.listRow} aria-current={on ? "true" : undefined} aria-label={`${label}: ${count(row.visitors)} ${row.visitors === 1 ? "visitor" : "visitors"}. ${on ? "Remove this filter" : "Filter by this"}`} onClick={() => { onPick?.(); start(() => set({ [by]: on ? null : row.value })); }}>
        <span className={styles.bar} style={{ transform: `scaleX(${(row.visitors / most).toFixed(4)})` }} aria-hidden="true" />
        {by === "country" && flag(row.value) && <span className={styles.flag} aria-hidden="true">{flag(row.value)}</span>}
        <span className={styles.rowName} title={label}>{label}</span>
        <span className={styles.rowValue}>{count(row.visitors)}</span>
        <span className={styles.delta}>{row.extra !== undefined ? count(row.extra) : percent(row.share)}</span>
      </button></li>;
    })}
  </ul>;
}

export function BreakdownGrid({ children }: { children: React.ReactNode }) { return <div className={styles.screen}><div className={styles.insights}>{children}</div></div>; }
