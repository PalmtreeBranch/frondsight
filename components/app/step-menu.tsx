"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { MoreHorizontalIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { carry } from "@/lib/href.ts";
import type { Step } from "@/lib/way.ts";
import { Panel, pop } from "./panel";
import styles from "./way.module.css";

/** Where a page or an event leads: to everybody who did the same, to what came before and after, and to a funnel. */
export function StepMenu({ siteId, step: { name, title, path, source, amount }, singles, funnels }: { siteId: string; step: Pick<Step, "name" | "title" | "path" | "source" | "amount">; /** Visits may be looked at one by one. */ singles: boolean; /** They may make one. */ funnels: boolean }) {
  const [open, setOpen] = useState(false), search = useSearchParams(), page = name === "$pageview";
  if (page && !path) return <span />;
  // What a server or a payment provider told of belongs to no visit of its own, so the visits of everybody who ever did it are meant.
  const same: Record<string, string> = page ? { page: path! } : source === "browser" ? { event: name } : { reached: amount !== null && amount > 0 ? "paid" : name }, what = page ? path! : name, unit: Record<string, string> = source === "browser" ? {} : { unit: "account" };
  const to = (place: string, own: Record<string, string>) => carry(`/${siteId}/${place}`, search, own, "time");
  const links: [string, string][] = [...(page ? [] : [[`Open the event`, to(`events/${encodeURIComponent(name)}`, {})] as [string, string]]), ...(singles ? [["Everybody who did this", to("visits", same)] as [string, string]] : []),
    ["What came before", to("journeys", { ...unit, end: what })], ["What came after", to("journeys", { ...unit, start: what })], ...(funnels ? [["Start a funnel here", to("funnels/new", { start: what })] as [string, string]] : [])];
  return <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild><Button variant="ghost" size="sm" iconOnly aria-label={`More about ${title}`}><Icon icon={MoreHorizontalIcon} /></Button></PopoverTrigger>
    <Panel align="end" aria-label={title}><nav className={pop} aria-label={title}><ul className={styles.menu}>{links.map(([label, href]) => <li key={label}><Link href={href} prefetch={false}>{label}</Link></li>)}</ul></nav></Panel></Popover>;
}
