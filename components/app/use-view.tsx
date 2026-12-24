"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { named, type Added } from "@/lib/href.ts";
import type { RangeKey } from "@/lib/query/range.ts";
import type { View, ViewChange } from "@/lib/remember.ts";
import { onItsWay } from "./use-query.ts";

/** What somebody chose is kept for them and this site, on every device: see lib/remember.ts. For how something looks on one device there is `useRemembered`. */
const Site = createContext<{ siteId: string; view: View } | null>(null);
/** What was chosen here since the page came, by site, which goes before what the server knew then. Outside of a site it stands under "" and is kept nowhere. */
const chosen = new Map<string, ViewChange>(), unsent = new Map<string, ViewChange>(), listeners = new Set<() => void>();
const PAUSE = 2_000;
let timer: ReturnType<typeof setTimeout> | undefined;

const both = (before: ViewChange | undefined, change: ViewChange): ViewChange => ({ ...before, ...change, tabs: { ...before?.tabs, ...change.tabs }, sorts: { ...before?.sorts, ...change.sorts } });
/** `keepalive`, because the page may be closing. What could not be sent goes along with the next choice. */
function send() {
  clearTimeout(timer);
  for (const [siteId, change] of [...unsent]) {
    unsent.delete(siteId);
    fetch(`/api/app/${siteId}/view`, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(change) }).catch(() => { unsent.set(siteId, both(change, unsent.get(siteId) ?? {})); });
  }
}
function keep(siteId: string, change: ViewChange) {
  chosen.set(siteId, both(chosen.get(siteId), change));
  if (siteId) { unsent.set(siteId, both(unsent.get(siteId), change)); clearTimeout(timer); timer = setTimeout(send, PAUSE); }
  listeners.forEach(tell => tell());
}
const watch = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };

/** Stands around the pages of a site. Where it is missing, as on a shared page, choices hold as long as the page is open. */
export function ViewProvider({ siteId, view, children }: { siteId: string; view: View; children: ReactNode }) {
  const pathname = usePathname();
  // Another page reads from the server what was chosen on this one.
  useEffect(() => send, [pathname]);
  useEffect(() => { const hidden = () => { if (document.visibilityState === "hidden") send(); }; document.addEventListener("visibilitychange", hidden); window.addEventListener("pagehide", send); return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", send); }; }, []);
  return <Site value={{ siteId, view }}>{children}</Site>;
}

/** For a choice that stands in the address as well, which is what the page goes by. */
export function useKeep(): (change: ViewChange) => void { const siteId = useContext(Site)?.siteId ?? ""; return useCallback((change: ViewChange) => keep(siteId, change), [siteId]); }

/** Null when somebody has gone back to how it was at first, and nothing when they chose nothing. */
function useChosen<Value>(of: (view: ViewChange | View) => Value | null | undefined): Value | null | undefined {
  const site = useContext(Site), first = site ? of(site.view) : undefined;
  return useSyncExternalStore(watch, () => { const own = of(chosen.get(site?.siteId ?? "") ?? {}); return own === undefined ? first : own; }, () => first);
}
type Plain = Exclude<keyof View, "tabs" | "sorts" | "stars">;
/** One choice: what it is, if anything was chosen, and how to choose. Null goes back to how it was at first. */
export function useView<Name extends Plain>(name: Name): [View[Name] | null | undefined, (value: View[Name] | null) => void] {
  const keepIt = useKeep();
  return [useChosen(view => view[name] as View[Name]), useCallback(value => keepIt({ [name]: value ?? null }), [keepIt, name])];
}
/** The open tab of a card, or the order of a table, by its name. */
export function useViewOf(kind: "tabs" | "sorts", table: string): [string | null | undefined, (value: string | null) => void] {
  const keepIt = useKeep();
  return [useChosen(view => view[kind]?.[table]), useCallback(value => keepIt({ [kind]: { [table]: value } }), [keepIt, kind, table])];
}

const NONE: RangeKey[] = [];
/** The periods that somebody has given a star. Null where nothing is kept, as on a shared page. */
export function useStars(): [RangeKey[], (stars: RangeKey[]) => void] | null {
  const inside = useContext(Site) !== null, keepIt = useKeep(), stars = useChosen(view => view.stars), choose = useCallback((next: RangeKey[]) => keepIt({ stars: next.length ? next : null }), [keepIt]);
  return inside ? [stars ?? NONE, choose] : null;
}

/** Writes into the address what the page filled in, so that a copied link shows the same to everybody. The server is not asked again. */
export function useNamed(added: Added): void {
  const inside = useContext(Site) !== null, said = JSON.stringify(added);
  useEffect(() => {
    if (!inside) return;
    const write = () => {
      // Another page brings its own. If it never comes, there is still time for this one.
      if (onItsWay()) { timer = setTimeout(write, 1_000); return; }
      const { pathname, search, hash } = window.location, next = named(search, JSON.parse(said));
      if (next.size !== new URLSearchParams(search).size) window.history.replaceState(null, "", `${pathname}?${next}${hash}`);
    };
    // While a page wakes up, the router does not listen yet and would write the old address again.
    let timer = setTimeout(write);
    return () => clearTimeout(timer);
  }, [inside, said]);
}
/** The same for a page that has no period to choose. */
export function Named({ added }: { added: Added }) { useNamed(added); return null; }

/** A link that is a choice at the same time, such as the heading that sorts a table. */
export function KeepLink({ keeps, ...link }: ComponentProps<typeof Link> & { keeps: ViewChange }) {
  const keepIt = useKeep();
  // One that opens elsewhere is a look at something else, and no choice for here.
  return <Link {...link} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) keepIt(keeps); }} />;
}
