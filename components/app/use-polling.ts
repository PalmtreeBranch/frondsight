"use client";
import { useEffect, useState } from "react";

/** Reads a route now and then again every few seconds, and rests while the tab is hidden. */
export function usePolling<T>(url: string, every: number): { data?: T; failed: boolean } {
  const [state, setState] = useState<{ url: string; data?: T; failed: boolean }>({ url, failed: false });
  useEffect(() => {
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      if (!document.hidden) {
        try {
          const response = await fetch(url);
          if (!response.ok) throw new Error(String(response.status));
          const data = await response.json();
          if (!stopped) setState({ url, data, failed: false });
        } catch { if (!stopped) setState(current => ({ url, data: current.url === url ? current.data : undefined, failed: true })); }
      }
      if (!stopped) timer = setTimeout(read, every);
    };
    const wake = () => { if (!document.hidden) { clearTimeout(timer); read(); } };
    read();
    document.addEventListener("visibilitychange", wake);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [url, every]);
  return state.url === url ? state : { failed: false };
}
