"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Kbd } from "@/components/arc/kbd/kbd";
import { Switch } from "@/components/arc/switch/switch";
import { RANGE_OPTIONS, type RangeKey } from "@/lib/query/range.ts";
import { ui } from "./ui";
import styles from "./period.module.css";
import { useRemembered } from "./use-remembered.ts";

const PERIODS: Record<string, RangeKey> = { t: "today", y: "yesterday", w: "7d", m: "30d", q: "90d", a: "all", n: "30m" };
/** What the picker of the period listens to. A page without one hears nothing. */
export const PERIOD_KEY = "frondsight-period";
/** All of them, as the list says them. Those of a button or a switch stand on it as `aria-keyshortcuts`, and press it. */
const KEYS: [string, string][] = [...Object.entries(PERIODS).map(([key, range]) => [key, RANGE_OPTIONS.find(option => option.key === range)!.label] as [string, string]), ["c", "Compare with the period before"], ["f", "Filter the page"], ["l", "Open Live"], ["?", "Show this list"]];
/** Whether somebody uses them. It stays on this device, because the keyboard does too. */
export const useKeysOn = () => useRemembered("keys", "on", ["on", "off"] as const);

const typing = (at: EventTarget | null) => at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));

/** The one place that listens to single keys on the pages of a site. Never while somebody writes, holds another key down, or has something open. */
export function Keys({ open, onOpenChange, onLive }: { open: boolean; onOpenChange: (open: boolean) => void; onLive: () => void }) {
  const [kept, keep] = useKeysOn(), on = kept === "on", now = useRef({ onOpenChange, onLive });
  useEffect(() => { now.current = { onOpenChange, onLive }; });
  useEffect(() => {
    if (!on) return;
    const pressed = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!KEYS.some(([name]) => name === key) || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.defaultPrevented || typing(event.target) || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      if (key === "?") now.current.onOpenChange(true);
      else if (key === "l") now.current.onLive();
      else if (PERIODS[key]) window.dispatchEvent(new CustomEvent(PERIOD_KEY, { detail: PERIODS[key] }));
      else document.querySelector<HTMLElement>(`[aria-keyshortcuts="${key.toUpperCase()}"]:not(:disabled)`)?.click();
    };
    document.addEventListener("keydown", pressed);
    return () => document.removeEventListener("keydown", pressed);
  }, [on]);
  const line = ([key, does]: [string, string]): ReactNode => <div key={key}><dt>{does}</dt><dd><Kbd>{key.toUpperCase()}</Kbd></dd></div>;
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent title="Keyboard shortcuts" description="They work on every page of a site, except while you write.">
    <div className={ui.form}>
      <dl className={styles.keys} data-off={on ? undefined : ""}>{KEYS.map(line)}</dl>
      <Switch label="Use these keys" checked={on} onCheckedChange={next => keep(next ? "on" : "off")} />
    </div>
  </DialogContent></Dialog>;
}
