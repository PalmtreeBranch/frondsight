import { hmac, safeEqual } from "../core/secret.ts";

/**
 * Many blockers stop a script that comes from another domain. So a site can pass the script and the visits on itself: it asks us
 * at `/p/<key>/f.js` and `/p/<key>/e`. We would see its server and not the visitor, so it says whose visit it is in a header.
 * Only whoever has the key is believed, and only about this one site.
 */
export const ADDRESS_HEADER = "x-frondsight-address";
const signed = (siteId: string) => hmac(siteId, "path of a site").slice(0, 22);
export const pathKey = (siteId: string): string => `${siteId}.${signed(siteId)}`;
/** The site that a key is for. Nothing has to be looked up for it. */
export function siteOfKey(key: string): string | null {
  const at = key.lastIndexOf("."), id = key.slice(0, at);
  return at > 0 && key.length <= 200 && safeEqual(key.slice(at + 1), signed(id)) ? id : null;
}

/** When a visit last came this way, and whether the server said whose it was. It is kept in memory, for the page with the settings. */
export interface Passed { at: number; hidden: boolean }
const holder = globalThis as unknown as { __frondsightPassed?: Map<string, Passed> };
const all = () => (holder.__frondsightPassed ??= new Map());
export const passed = (siteId: string): Passed | null => all().get(siteId) ?? null;
export function notePassed(siteId: string, hidden: boolean, now = Date.now()) {
  all().delete(siteId); all().set(siteId, { at: now, hidden });
  if (all().size > 10_000) all().delete(all().keys().next().value!);
}
