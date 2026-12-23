"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { resolveRange } from "@/lib/query/range.ts";
import { gapText, type Gap } from "@/lib/usage/gaps.ts";
import { Notice } from "./notice";

type Period = Parameters<typeof gapText>[1];
const back = (days: number): Period => ({ from: new Date(Date.now() - days * 86_400_000), to: new Date() });

/** The time that a page of a site tells of, as the page itself works it out. Null where it shows nothing that was counted, and an alert says by itself what it could not see. */
function periodOf(path: string, search: URLSearchParams, timezone: string): Period | null {
  const [, , page, item, action] = path.split("/"), view = page === "sources" ? search.get("view") : null;
  if (page === "settings" || page === "alerts" || view === "spend" || view === "rules") return null;
  // These look back on as much every time, and nobody can choose.
  if (page === "live") return back(1);
  if (page === "accounts") return back(item ? 90 : 30);
  if (page === "retention") { const by = search.get("period"); return back(by === "day" ? 14 : by === "month" ? 12 * 31 : 12 * 7); }
  const range = resolveRange(Object.fromEntries(search), timezone), { from, to } = range;
  // When all time began, only the server knows.
  if (range.key === "all") return { from: new Date(0), to };
  // These hold it against nothing.
  return page === "journeys" || view === "links" || (page === "funnels" && (item === "new" || action === "edit")) ? { from, to } : range;
}

/** The days in the period of a report from which something was turned away. A number that is too low must not stand there without a word. */
export function GapNotice({ days, timezone }: { days: Gap[]; timezone: string }) {
  const period = periodOf(usePathname(), useSearchParams(), timezone), text = period && gapText(days, period);
  return text ? <Notice tone="warning" title={text} /> : null;
}
