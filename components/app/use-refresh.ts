"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useTransition } from "react";

/**
 * When the page was last loaded again, and how many of its parts wait for that right now. One time for all of them, because one
 * load brings every part up to date. A button rests for as long as anything loads, so seven cards that each kept their own time
 * would keep every button on the page at rest.
 */
let last = 0, loading = 0;

/** Next.js leaves for the browser's own error page when it cannot have a page again, and takes along what somebody is typing. So the app is asked first whether it is there: on a train, or during an update, the page stays as it is. */
const reachable = () => fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then(answer => answer.ok, () => false);
/** Loads the page again after something went wrong, unless it went wrong because nothing can be reached. */
export function useReload() {
  const router = useRouter();
  return useCallback(async () => { if (await reachable()) router.refresh(); }, [router]);
}

/** Loads the page again so many milliseconds after the last time while something on it is on the move, and never with null. Rests while the tab is hidden or the app out of reach, and catches up when somebody comes back to it, or the network does. */
export function useRefresh(every: number | null) {
  const router = useRouter(), [busy, start] = useTransition();
  useEffect(() => { if (!busy) return; loading++; return () => { loading--; last = Date.now(); }; }, [busy]);
  useEffect(() => {
    if (every === null) return;
    let gone = false;
    const from = Date.now(), load = async () => { last = Date.now(); loading++; const there = await reachable(); loading--; last = Date.now(); if (there && !gone) start(() => router.refresh()); };
    const timer = setInterval(() => { if (!document.hidden && !loading && Date.now() - Math.max(last, from) >= every) load(); }, 500);
    const back = () => { if (!document.hidden && !loading && Date.now() - last > 1_000) load(); };
    document.addEventListener("visibilitychange", back); addEventListener("online", back);
    return () => { gone = true; clearInterval(timer); document.removeEventListener("visibilitychange", back); removeEventListener("online", back); };
  }, [every, router]);
}
