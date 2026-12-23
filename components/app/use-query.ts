"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, useTransition } from "react";

/**
 * Where the last press leads, until that page is there. Whatever shows or changes the address goes by this, so a press is seen
 * at once and the next one goes on from there: ten quick ones are all kept.
 */
interface Ahead { path: string; query: string }
let ahead: Ahead | null = null;
const listeners = new Set<() => void>(), LONGEST = 20_000;
let timer: ReturnType<typeof setTimeout> | undefined;
function goTo(next: Ahead | null) {
  if (next === ahead) return;
  ahead = next; clearTimeout(timer);
  // A page that never comes must not leave an address on the screen that its numbers do not follow.
  if (next) timer = setTimeout(() => goTo(null), LONGEST);
  listeners.forEach(tell => tell());
}
function subscribe(tell: () => void) {
  if (!listeners.size) window.addEventListener("popstate", dropped);
  listeners.add(tell);
  return () => { listeners.delete(tell); if (!listeners.size) window.removeEventListener("popstate", dropped); };
}
/** Whoever goes back does not want what was asked for before that. */
const dropped = () => goTo(null);
const now = () => ahead, none = () => null;
/** Whether another address of this page is on its way. */
export const waitsFor = (path: string) => ahead?.path === path;

export type Changes = Record<string, string | string[] | null | undefined>;
/** The parameters with some of them changed. Null takes one away, and a list gives it several times. */
export function changed(search: URLSearchParams | string, changes: Changes): URLSearchParams {
  const next = new URLSearchParams(search);
  for (const [key, value] of Object.entries(changes)) { next.delete(key); for (const item of Array.isArray(value) ? value : [value]) if (item) next.append(key, item); }
  return next;
}

/** The address bar holds the state of every report, so a view can be shared, saved and gone back to. */
export function useQuery() {
  const router = useRouter(), pathname = usePathname(), there = useSearchParams(), [busy, start] = useTransition(), next = useSyncExternalStore(subscribe, now, none), mine = useRef<Ahead | null>(null);
  const waiting = next?.path === pathname ? next : null, search = useMemo(() => new URLSearchParams(waiting ? waiting.query : there.toString()), [waiting, there]);
  useEffect(() => { if (ahead && (ahead.path !== pathname || ahead.query === there.toString())) goTo(null); }, [pathname, there]);
  useEffect(() => { if (!busy && mine.current && ahead === mine.current) goTo(null); }, [busy]);
  const set = useCallback((changes: Changes, options: { replace?: boolean } = {}) => {
    const query = changed(ahead?.path === pathname ? ahead.query : window.location.search, changes).toString(), url = query ? `${pathname}?${query}` : pathname;
    goTo(mine.current = { path: pathname, query });
    start(() => { if (options.replace) router.replace(url, { scroll: false }); else router.push(url, { scroll: false }); });
  }, [router, pathname]);
  return { search, set, pending: busy || waiting !== null };
}
