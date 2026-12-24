/** Of how much of an element, 0 to 1, and for how many milliseconds. */
export interface Rule { share: number; after: number }
export interface Watch { /** Looks for elements that arrived since. */ look: () => void; /** A new page view, so each can count again. */ anew: () => void }

/** How often parts of one page view count at most. A long list with a mark on every row would send hundreds. */
const MOST = 50;

/** Calls `found` once in a page view for each element that somebody had in sight. An element that is larger than the window is measured against the window. */
export function watch(what: string, rule: (element: HTMLElement) => Rule, found: (element: HTMLElement) => void): Watch {
  if (!("IntersectionObserver" in window)) return { look() {}, anew() {} };
  const waits = new Map<Element, ReturnType<typeof setTimeout>>();
  let counted = new Set<Element>();
  const drop = (element: Element) => { clearTimeout(waits.get(element)); waits.delete(element); };
  const sight = new IntersectionObserver(list => {
    for (const { target, isIntersecting, intersectionRect: part, boundingClientRect: all } of list) {
      const { share, after } = rule(target as HTMLElement), enough = share * Math.min(all.width, innerWidth) * Math.min(all.height, innerHeight);
      // The browser rounds, so a part of exactly that size can come out a hair too small.
      if (!isIntersecting || part.width * part.height < enough * 0.999) drop(target);
      else if (!waits.has(target)) waits.set(target, setTimeout(() => {
        // Nobody looks at a tab in the background. It is asked for again when that comes to the front.
        if (document.hidden) return;
        sight.unobserve(target); drop(target);
        if (counted.size < MOST) { counted.add(target); found(target as HTMLElement); }
      }, after));
    }
    // Close together at the bottom, because half a window can be a very small part of a long article.
  }, { threshold: [0.001, 0.002, 0.005, ...Array.from({ length: 101 }, (_, step) => step / 100)] });
  const look = () => { if (counted.size < MOST) for (const element of document.querySelectorAll(what)) if (!counted.has(element)) sight.observe(element); };
  const again = () => { sight.disconnect(); waits.forEach(clearTimeout); waits.clear(); look(); };
  document.addEventListener("visibilitychange", again);
  look();
  return { look, anew() { counted = new Set(); again(); } };
}
/** What people write there: "0.8" or "80%", and nonsense counts as nothing. */
export const shareOf = (text: string | undefined) => { const share = parseFloat(text ?? ""); return share > 0 ? Math.min(share > 1 ? share / 100 : share, 1) : 0.5; };
export const timeOf = (text: string | undefined, unit: number, usual: number) => { const time = parseFloat(text ?? ""); return time >= 0 ? time * unit : usual; };
