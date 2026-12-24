"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReloadIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { ui } from "./ui";

const MINUTE = 60_000, /** After so long the button says how old the numbers are. */ OLD = 5 * MINUTE, /** And after so long they are read anew when somebody comes back to them. */ STALE = 10 * MINUTE;
const clock = (at: number) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(at);

/**
 * Reads the numbers of the page again and leaves everything else as it is: what the chart draws, tabs, order, and what somebody
 * is writing. Whoever comes back to a page that they left open, after a while or on another day, gets new numbers by itself.
 * `now` is when the server made the page, and its time is told by the clock of whoever looks.
 */
export function Refresh({ now }: { now: string }) {
  const router = useRouter(), [busy, start] = useTransition(), [from, setFrom] = useState<{ now: string; at: number } | null>(null), [old, setOld] = useState(false), read = useRef(() => {});
  useEffect(() => { read.current = () => start(() => router.refresh()); });
  useEffect(() => {
    const at = Date.now(), age = () => Date.now() - at, day = new Date(at).toDateString();
    // The clock is only read in the browser, or the page of the server would say another time.
    setFrom({ now, at }); setOld(false); // eslint-disable-line react-hooks/set-state-in-effect
    const timer = setInterval(() => setOld(age() > OLD), MINUTE / 2), back = () => { if (!document.hidden && (age() > STALE || new Date().toDateString() !== day)) read.current(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [now]);
  const said = from && `As of ${clock(from.at)}`;
  return <Button variant="secondary" size="sm" iconOnly={!old} className={busy ? ui.pending : undefined} aria-busy={busy || undefined} aria-label={said ? `Refresh. ${said}` : "Refresh"} title={said ? `Refresh. ${said}` : "Refresh"} onClick={() => read.current()}><Icon icon={ReloadIcon} />{old && said}</Button>;
}
