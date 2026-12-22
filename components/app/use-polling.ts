"use client";
import { useEffect, useState } from "react";

interface Polled<T> { data?: T; failed: boolean; /** The session has ended, so trying again will not help. */ signedOut?: boolean }

/** Reads a route now and then again every few seconds, and rests while the tab is hidden. Without a number it does not read at all. */
export function usePolling<T>(url: string, every: number | null): Polled<T> {
  const [state, setState] = useState<Polled<T> & { url: string }>({ url, failed: false });
  useEffect(() => {
    if (every === null) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      let signedOut = false;
      if (!document.hidden) {
        try {
          const response = await fetch(url);
          signedOut = response.status === 401;
          if (!response.ok) throw new Error(String(response.status));
          const data = await response.json();
          if (!stopped) setState({ url, data, failed: false });
        } catch { if (!stopped) setState(current => ({ url, data: current.url === url ? current.data : undefined, failed: true, signedOut })); }
      }
      if (!stopped && !signedOut) timer = setTimeout(read, every);
    };
    const wake = () => { if (!document.hidden) { clearTimeout(timer); read(); } };
    read();
    document.addEventListener("visibilitychange", wake);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [url, every]);
  return state.url === url ? state : { failed: false };
}
