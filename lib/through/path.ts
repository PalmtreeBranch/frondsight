import { hmac, safeEqual } from "../core/secret.ts";
import { isCloudflare } from "../ingest/cloudflare.ts";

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

/**
 * A visit that only tries the way. The settings send it to the site of a customer, and when it comes back here it is counted
 * nowhere. Of our answer only the status is sure to get through somebody else's server, so whatever can be wrong has one of its own.
 */
export const TRIAL = "$trial", TRIAL_BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 FrondSight-Trial";
export const TRIED = { fine: 202, browser: 406, key: 410, body: 411, address: 428, cookies: 431 } as const;
export const isTrial = (headers: Headers) => !!headers.get("user-agent")?.endsWith("FrondSight-Trial");
/** What to answer to such a visit, and null to every other one. Our own server is no visitor that comes from Cloudflare, so an address from there is that of a proxy. */
export function trialOf(headers: Headers, text: string, address: string | null): number | null {
  const whole = text.includes(`"n":"${TRIAL}"`), named = isTrial(headers);
  if (!whole) return named ? TRIED.body : null;
  return !named ? TRIED.browser : !address || isCloudflare(address) ? TRIED.address : headers.has("cookie") || headers.has("authorization") ? TRIED.cookies : TRIED.fine;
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
