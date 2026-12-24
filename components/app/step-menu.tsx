"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { MoreHorizontalIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { carry } from "@/lib/href.ts";
import type { Step } from "@/lib/way.ts";
import { TakeOutPayment } from "./take-out";
import { Panel, pop } from "./panel";
import styles from "./way.module.css";

/** Where a page or an event leads: to everybody who did the same, to what came before and after, and to a funnel. */
export function StepMenu({ siteId, step, singles, funnels, takes }: { siteId: string; step: Pick<Step, "id" | "name" | "title" | "path" | "source" | "amount" | "currency" | "trial">; /** Payments can be taken out. With `ask` it says who may do that. */ takes?: { ask?: ReactNode }; /** Visits may be looked at one by one. */ singles: boolean; /** They may make one. */ funnels: boolean }) {
  const { name, title, path, source, amount } = step, [open, setOpen] = useState(false), [taking, setTaking] = useState(false), chosen = useRef(false), search = useSearchParams(), page = name === "$pageview";
  if (page && !path) return <span />;
  // What a server or a payment provider told of belongs to no visit of its own, so the visits of everybody who ever did it are meant.
  const same: Record<string, string> = page ? { page: path! } : source === "browser" ? { event: name } : { reached: amount !== null && amount > 0 ? "paid" : name }, what = page ? path! : name, unit: Record<string, string> = source === "browser" ? {} : { unit: "account" };
  const to = (place: string, own: Record<string, string>) => carry(`/${siteId}/${place}`, search, own, "time");
  const links: [string, string][] = [...(page ? [] : [[`Open the event`, to(`events/${encodeURIComponent(name)}`, {})] as [string, string]]), ...(singles ? [["Everybody who did this", to("visits", same)] as [string, string]] : []),
    ["What came before", to("journeys", { ...unit, end: what })], ["What came after", to("journeys", { ...unit, start: what })], ...(funnels ? [["Start a funnel here", to("funnels/new", { start: what })] as [string, string]] : [])];
  // A refund goes with its payment. Only one that your own server sent stands for itself.
  const goes = !!takes && source !== "browser" && (!!step.trial || (amount !== null && (amount > 0 || (amount < 0 && source === "server"))));
  return <><Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild><Button variant="ghost" size="sm" iconOnly aria-label={`More about ${title}`}><Icon icon={MoreHorizontalIcon} /></Button></PopoverTrigger>
    {/* The question comes once the menu has given the focus back to its button, so that it goes back there too. */}
    <Panel align="end" aria-label={title} onCloseAutoFocus={() => { if (chosen.current) { chosen.current = false; setTimeout(() => setTaking(true)); } }}><nav className={pop} aria-label={title}><ul className={styles.menu}>{links.map(([label, href]) => <li key={label}><Link href={href} prefetch={false}>{label}</Link></li>)}{goes && <li><button type="button" onClick={() => { chosen.current = true; setOpen(false); }}>{source === "server" ? `Delete this ${step.trial ? "trial" : amount! < 0 ? "refund" : "payment"}` : "Stop counting it"}</button></li>}</ul></nav></Panel></Popover>
    {goes && <TakeOutPayment siteId={siteId} step={step} ask={takes.ask} open={taking} onOpenChange={setTaking} />}</>;
}
