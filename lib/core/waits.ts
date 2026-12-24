import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who waits for what is being worked out. When a tab is closed, or somebody goes on to another page, nobody does any more: then
 * its questions leave the line, and the database stops with the ones it has begun (query/ask.ts).
 *
 * For a page it is React that knows, and only in the copy of it that makes pages. So `lib/page.ts` tells this file how to ask.
 * Pages and routes each have a copy of this file as well, so what is told stands outside.
 */
const holder = globalThis as unknown as { __frondsightWaits?: AsyncLocalStorage<AbortSignal | null>; __frondsightPage?: () => AbortSignal | null };
const given = () => (holder.__frondsightWaits ??= new AsyncLocalStorage());

/** Works something out for as long as `signal` is not over. Null is for what others wait for as well, or nobody: it is finished whatever happens. */
export const whileWaited = <T>(signal: AbortSignal | null, work: () => Promise<T>): Promise<T> => given().run(signal, work);
export const pagesWait = (signal: () => AbortSignal | null): void => { holder.__frondsightPage = signal; };
/** The signal that ends when nobody waits any more, or null when that cannot be told. */
export function waiting(): AbortSignal | null { const own = given().getStore(); return own === undefined ? holder.__frondsightPage?.() ?? null : own; }

/** Pages of one person that are being made, by their address. */
const pages = (globalThis as unknown as { __frondsightPages?: Map<string, Set<AbortController>> }).__frondsightPages ??= new Map();
/** The browser and the server write the same address with other signs. */
const nameOf = (who: string, address: string) => { const { pathname, searchParams } = new URL(address, "http://app"); return `${who} ${pathname} ${searchParams}`; };
/** A page that is being made, until `over`. */
export function making(who: string, address: string, page: AbortController, over: AbortSignal): void {
  const key = nameOf(who, address), those = pages.get(key) ?? new Set();
  pages.set(key, those.add(page));
  over.addEventListener("abort", () => { those.delete(page); if (!those.size && pages.get(key) === those) pages.delete(key); }, { once: true });
}
/**
 * The browser says that somebody has left a page before it came. Next goes on receiving it, so nothing else would tell. When the
 * same person waits for the same page in another tab as well, nobody can say which of them this is about, and both are made.
 */
export function leave(who: string, address: string): void {
  const those = pages.get(nameOf(who, address));
  if (those?.size === 1) for (const page of those) page.abort();
}
