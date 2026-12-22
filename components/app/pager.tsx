"use client";
import { Button } from "@/components/arc/button/button";
import { count } from "@/lib/format.ts";
import { useQuery } from "./controls";
import { cx, ui } from "./ui";
export function Pager({ page, perPage, total }: { page: number; perPage: number; total: number }) {
  const { set } = useQuery();
  if (total <= perPage) return null;
  return <nav className={cx(ui.row, ui.between)} aria-label="Pages"><span className={ui.hint}>{count((page - 1) * perPage + 1)} to {count(Math.min(total, page * perPage))} of {count(total)}</span>
    <div className={ui.row}><Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => set({ page: page > 2 ? String(page - 1) : null })}>Previous</Button><Button variant="secondary" size="sm" disabled={page * perPage >= total} onClick={() => set({ page: String(page + 1) })}>Next</Button></div></nav>;
}
