"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";

/**
 * Where the last press leads, until that page is there. Whatever shows or changes the address goes by this, so a press is seen
 * at once and the next one goes on from there: ten quick ones are all kept.
 *
 * The server hears of fewer. An arrow that is pressed again and again is asked for when the presses are over. And while one
 * page is on its way only the last press is kept: it is asked for when that page is there, or when it has taken too long, and
 * then the server is told that nobody waits for that one any more.
 */
interface Ahead { path: string; query: string }
let ahead: Ahead | null = null;
/** The page that is on its way, and since when. */
interface Asked extends Ahead { at: number }
let asked: Asked | null = null;
/** What is to be asked for next, and not before `ready`. */
let next: { ready: number; replace: boolean; ask: () => void } | null = null;
/** When a page was asked for the last time. Presses that follow each other quickly are one series, whatever was pressed. */
let last = -Infinity;
const listeners = new Set<() => void>(), PAUSE = 300, PATIENCE = 2_000, LONGEST = 60_000;
let timer: ReturnType<typeof setTimeout> | undefined, later: ReturnType<typeof setTimeout> | undefined;

/** Lists that come after the figures of a page which is there already, with the address that their page was asked for under. */
const parts = new Map<object, string>();

const addressOf = ({ path, query }: Ahead) => (query ? `${path}?${query}` : path);
/** The order in which an address names things says nothing. */
const inOrder = (query: string) => { const search = new URLSearchParams(query); search.sort(); return search.toString(); };
const same = (a: Ahead | null, b: Ahead | null) => a === b || (!!a && !!b && a.path === b.path && inOrder(a.query) === inOrder(b.query));
function goTo(to: Ahead | null) {
  if (to === ahead) return;
  ahead = to; clearTimeout(timer);
  // A page that never comes must not leave an address on the screen that its numbers do not follow.
  if (to) timer = setTimeout(() => { asked = null; goTo(null); }, LONGEST);
  listeners.forEach(tell => tell());
}
/** Next goes on receiving a page that another press has replaced, so the server would work it out to its end. A shared page belongs to nobody in particular. */
function left(address: string) {
  if (!address.startsWith("/share/")) fetch(`/api/app/${address.split(/[/?]/)[1]}/leave`, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) }).catch(() => {});
}
/** Neither the page that is on its way is wanted any more, nor what is still to come of the one that is there. */
function leave() {
  const addresses = new Set(parts.values());
  if (asked) addresses.add(addressOf(asked));
  asked = null; parts.clear(); addresses.forEach(left);
}
function plan() {
  clearTimeout(later);
  if (!next) return;
  // Somebody has come back to what is on its way already.
  if (asked && same(asked, ahead)) { next = null; return; }
  // Or to what is there.
  if (!asked && same(ahead, { path: window.location.pathname, query: window.location.search })) { next = null; goTo(null); return; }
  const wait = Math.max(next.ready, asked ? asked.at + PATIENCE : 0) - Date.now();
  if (wait > 0) { later = setTimeout(plan, wait); return; }
  const { ask } = next;
  next = null;
  leave();
  ask();
}
const came = () => { asked = null; plan(); };
/** Somebody goes on to another page. */
export function goesOn() { clearTimeout(later); next = null; leave(); }
const here = () => window.location.pathname + window.location.search;
/** The last link that somebody followed, and where that was. */
let went: { at: number; from: string } | null = null;
function followed(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (link && !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !link.getAttribute("target") && !link.hasAttribute("download") && !link.getAttribute("href")!.startsWith("#")) { went = { at: Date.now(), from: here() }; goesOn(); }
}
// Before anything on the page listens, because a link can be followed while the page still wakes up.
if (typeof document !== "undefined") document.addEventListener("click", followed, true);
/** Whether another page is on its way, by a press or by a link. Whoever writes something into the address then makes Next forget where it was going. */
export const onItsWay = () => ahead !== null || (went !== null && went.from === here() && Date.now() - went.at < LONGEST);
/** Whoever goes back does not want what was asked for before that. */
const back = () => { goesOn(); goTo(null); };
function subscribe(tell: () => void) {
  if (!listeners.size) window.addEventListener("popstate", back);
  listeners.add(tell);
  return () => { listeners.delete(tell); if (!listeners.size) window.removeEventListener("popstate", back); };
}
const now = () => ahead, none = () => null;
/** Says for as long as it is on its way that a part of a page is. */
export function usePart(coming: boolean, address: string): void {
  useEffect(() => { if (!coming || !address) return; const part = {}; parts.set(part, address); return () => { parts.delete(part); }; }, [coming, address]);
}
/** Whether another address of this page is on its way. */
export const waitsFor = (path: string) => ahead?.path === path;

export type Changes = Record<string, string | string[] | null | undefined>;
/** The parameters with some of them changed. Null takes one away, and a list gives it several times. */
export function changed(search: URLSearchParams | string, changes: Changes): URLSearchParams {
  const result = new URLSearchParams(search);
  for (const [key, value] of Object.entries(changes)) { result.delete(key); for (const item of Array.isArray(value) ? value : [value]) if (item) result.append(key, item); }
  return result;
}

export interface SetOptions { /** The way back leads to where one was before. */ replace?: boolean; /** One of several presses that follow each other, such as an arrow. */ series?: boolean }
/** The address bar holds the state of every report, so a view can be shared, saved and gone back to. */
export function useQuery() {
  const router = useRouter(), pathname = usePathname(), there = useSearchParams(), [busy, start] = useTransition(), [answered, setAnswered] = useState<Asked | null>(null), shown = useSyncExternalStore(subscribe, now, none);
  const waiting = shown?.path === pathname ? shown : null, search = useMemo(() => new URLSearchParams(waiting ? waiting.query : there.toString()), [waiting, there]);
  useEffect(() => {
    const here = { path: pathname, query: there.toString() };
    if (asked && (asked.path !== pathname || same(asked, here))) came();
    // With nothing on its way, the page went by a link, and the address is what it says.
    if (ahead && (ahead.path !== pathname || same(ahead, here) || (!asked && !next))) goTo(null);
  }, [pathname, there]);
  useEffect(() => {
    // The page that came may have been followed by the next one already, which is still on its way.
    if (!answered || asked !== answered) return;
    // The address was the same already, or the page did not come.
    came();
    if (!asked && !next) goTo(null);
  }, [answered]);
  const set = useCallback((changes: Changes, { replace = false, series = false }: SetOptions = {}) => {
    const query = changed(ahead?.path === pathname ? ahead.query : window.location.search, changes).toString(), to = { path: pathname, query }, at = Date.now();
    // The arrow keys choose as they move along a row of tabs.
    const quick = series || at - last < PATIENCE || window.event?.type === "keydown", over = replace && next?.replace !== false;
    goTo(to);
    next = { ready: at + (quick ? PAUSE : 0), replace: over, ask: () => {
      const mine: Asked = asked = { ...to, at: Date.now() };
      last = mine.at;
      start(() => { setAnswered(mine); if (over) router.replace(addressOf(to), { scroll: false }); else router.push(addressOf(to), { scroll: false }); });
    } };
    plan();
  }, [router, pathname]);
  return { search, set, pending: busy || waiting !== null };
}
