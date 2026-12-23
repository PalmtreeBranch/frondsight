"use client";
import { useState } from "react";
import type { Result } from "@/app/actions/run";
import { Switch } from "@/components/arc/switch/switch";
import { useAct } from "./act";
import styles from "./saved-switch.module.css";

/**
 * A switch that is saved at once. It shows what was chosen right away and goes back when that could not be saved. It is never
 * disabled meanwhile, because a disabled one loses the focus of whoever works with the keyboard. Without a label, "On" or
 * "Off" stands beside it, and what it is about has to stand near it.
 */
export function SavedSwitch({ label, name = label, on, save, done, failed }: { label?: string; /** What it is about, where the label alone does not say it. */ name?: string; on: boolean; save: (on: boolean) => Promise<Result<object>>; done?: (on: boolean) => void; /** With nothing: a new try begins. */ failed: (error?: string) => void }) {
  const { busy, act } = useAct(), [chosen, setChosen] = useState(on), shown = busy ? chosen : on;
  return <Switch className={label ? undefined : styles.state} label={label ?? (shown ? "On" : "Off")} aria-label={name} aria-busy={busy || undefined} checked={shown} onCheckedChange={next => { if (busy) return; setChosen(next); failed(); act(() => save(next), () => done?.(next), failed); }} />;
}
