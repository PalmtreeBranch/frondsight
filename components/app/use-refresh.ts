"use client";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

/**
 * When the page was last loaded again, and how many of its parts wait for that right now. One time for all of them, because one
 * load brings every part up to date. A button rests for as long as anything loads, so seven cards that each kept their own time
 * would keep every button on the page at rest.
 */
let last = 0, loading = 0;

/** Loads the page again so many milliseconds after the last time while something on it is on the move, and never with null. Rests while the tab is hidden, and catches up when somebody comes back to it. */
export function useRefresh(every: number | null) {
  const router = useRouter(), [busy, start] = useTransition();
  useEffect(() => { if (!busy) return; loading++; return () => { loading--; last = Date.now(); }; }, [busy]);
  useEffect(() => {
    if (every === null) return;
    const from = Date.now(), load = () => { last = Date.now(); start(() => router.refresh()); };
    const timer = setInterval(() => { if (!document.hidden && !loading && Date.now() - Math.max(last, from) >= every) load(); }, 500);
    const back = () => { if (!document.hidden && !loading && Date.now() - last > 1_000) load(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [every, router]);
}
