"use client";
import { useEffect, useState } from "react";

interface Polled<T> {
  data?: T; failed: boolean; /** The session has ended, so trying again will not help. */ signedOut?: boolean; /** The address names something that somebody has deleted since. */ gone?: boolean;
  /** When `data` was read, by the clock of this device. */ at?: number;
  /** `data` still is the answer to the question before this one. Only with `keep`. */ old?: boolean;
}

/**
 * Reads a route now and then again every few seconds, and rests while the tab is hidden. Without a number it does not read
 * at all. With `keep` the last answer stays until the one from a new address is there, so that a page does not jump.
 */
export function usePolling<T>(url: string, every: number | null, { keep = false }: { keep?: boolean } = {}): Polled<T> {
  const [state, setState] = useState<Polled<T> & { url: string; /** Where `data` came from. */ of?: string }>({ url, failed: false });
  useEffect(() => {
    if (every === null) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      let signedOut = false, gone = false;
      if (!document.hidden) {
        try {
          const response = await fetch(url);
          signedOut = response.status === 401; gone = response.status === 410;
          if (!response.ok) throw new Error(String(response.status));
          const data = await response.json();
          if (!stopped) setState({ url, of: url, data, at: Date.now(), failed: false });
        } catch { if (!stopped) setState(current => ({ ...current, url, failed: true, signedOut, gone })); }
      }
      if (!stopped && !signedOut) timer = setTimeout(read, every);
    };
    const wake = () => { if (!document.hidden) { clearTimeout(timer); read(); } };
    read();
    document.addEventListener("visibilitychange", wake);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [url, every]);
  const about = state.url === url, mine = state.of === url, shown = mine || keep ? { data: state.data, at: state.at } : {};
  return { ...shown, old: shown.data !== undefined && !mine, failed: about && state.failed, signedOut: about && state.signedOut, gone: about && state.failed && state.gone };
}
