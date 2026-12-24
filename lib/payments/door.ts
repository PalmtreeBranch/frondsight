import { callerOf, json } from "../api/http.ts";
import type { Site } from "../core/sites.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";

/**
 * What the addresses have in common at which providers of payments say that somebody paid. The id of a site is public, so
 * anybody can send something there. The size is looked at first, then the signature, and only what is signed uses up what a
 * site may send. Whoever has no signature hears the same every time, so nobody learns whether there is such a site, or what
 * it is connected to. And a provider sends again after a refusal, so nothing is lost when a burst is slowed down.
 */
export const MOST = 1_000_000;
export const tooLarge = () => json({ error: "A message can hold 1 MB at most." }, 413);
export const unsigned = (request: Request) => (limits.badKey.allow(callerOf(request))
  ? json({ error: "The signature does not match." }, 400) : json({ error: "Too many tries with a wrong signature." }, 429, { "retry-after": "60" }));
/** Null as long as the site may send more. */
export const tooMany = (site: Site) => (limits.stripe.allow(limitKey(site)) ? null : json({ error: "Too many requests." }, 429, { "retry-after": "30" }));
