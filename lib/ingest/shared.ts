import { isPrivate } from "./client.ts";

/**
 * Private addresses that several visitors came from. Behind a proxy that hides them, everyone is counted as the same one,
 * and nobody would notice. Kept in memory and nowhere else, because addresses are never stored.
 */
const holder = globalThis as unknown as { __frondsightShared?: Map<string, { visitors: Set<string>; last: number }> };
const DAY = 86_400_000, MANY = 3;

export function noteAddress(ip: string, visitor: string, now = Date.now()) {
  if (!isPrivate(ip)) return;
  const seen = (holder.__frondsightShared ??= new Map()), known = seen.get(ip);
  if (known && now - known.last < DAY) { known.last = now; if (known.visitors.size < MANY) known.visitors.add(visitor); return; }
  if (seen.size >= 100) for (const [address, item] of seen) if (now - item.last >= DAY || item.visitors.size < MANY) seen.delete(address);
  if (seen.size < 100) seen.set(ip, { visitors: new Set([visitor]), last: now });
}

/** One that several visitors shared within a day, if there is any. */
export const sharedAddress = (now = Date.now()) => [...(holder.__frondsightShared ?? [])].find(([, item]) => item.visitors.size >= MANY && now - item.last < DAY)?.[0];
