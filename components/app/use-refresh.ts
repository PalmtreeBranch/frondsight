"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Loads the page again every so many milliseconds while something on it is on the move, and never with null. Rests while the tab is hidden, and catches up when somebody comes back to it. */
export function useRefresh(every: number | null) {
  const router = useRouter();
  useEffect(() => {
    if (every === null) return;
    const look = () => { if (!document.hidden) router.refresh(); }, timer = setInterval(look, every);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [every, router]);
}
