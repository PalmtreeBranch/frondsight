/**
 * Token buckets, in memory. One process is the normal way to run this, so there is nothing to share.
 *
 * Every purpose has its own limiter, so a flood of page views can never push the sign-in limits out of memory. When a
 * limiter is full, the bucket that was used longest ago makes room.
 */
export class Limiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly perMinute: number;
  private readonly burst: number;
  private readonly keep: number;
  constructor(perMinute: number, burst = perMinute, keep = 20_000) { this.perMinute = perMinute; this.burst = burst; this.keep = keep; }

  allow(key: string, cost = 1, now = Date.now()): boolean {
    const bucket = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    bucket.tokens = Math.min(this.burst, bucket.tokens + (Math.max(0, now - bucket.at) / 60_000) * this.perMinute);
    bucket.at = now;
    // Taking the key out and putting it back keeps the map in order of use.
    this.buckets.delete(key); this.buckets.set(key, bucket);
    if (this.buckets.size > this.keep) this.buckets.delete(this.buckets.keys().next().value!);
    if (bucket.tokens < cost) return false;
    bucket.tokens -= cost;
    return true;
  }
}

/** Generous for people, tight for scripts. Behind one office address there can be many people. */
export const limits = {
  hits: new Limiter(240, 480, 50_000), siteHits: new Limiter(6_000, 12_000, 1_000),
  events: new Limiter(1_200, 2_400, 1_000), identify: new Limiter(1_200, 2_400, 1_000), erase: new Limiter(60, 60, 1_000), reports: new Limiter(120, 120, 1_000), spend: new Limiter(60, 60, 1_000),
  stripe: new Limiter(600, 1_200, 1_000), badKey: new Limiter(60, 120),
  signInAddress: new Limiter(10, 20), signInEmail: new Limiter(30, 60), setup: new Limiter(10, 20), password: new Limiter(5, 10), preview: new Limiter(120, 120),
  register: new Limiter(10, 30), registerAll: new Limiter(60, 300, 1), token: new Limiter(60, 120),
};

const warned = new Map<string, number>();
/** Says once every ten minutes that a site hits its ceiling, so nobody wonders where the numbers went. */
export function warnFull(siteId: string, now = Date.now()) {
  if (now - (warned.get(siteId) ?? 0) < 600_000) return;
  if (warned.size > 1_000) warned.clear();
  warned.set(siteId, now);
  console.warn(`[frondsight] ${siteId}: more than 6,000 browser events in a minute. The rest are turned away.`);
}

/** IPv6 hands every home a whole block of addresses, so a limit counts the block and not the single address. */
export function addressGroup(ip: string): string {
  if (!ip.includes(":")) return ip;
  if (/^::ffff:\d/i.test(ip)) return ip.slice(7);
  const [head, tail] = ip.toLowerCase().split("::"), left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const full = tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"), ...right];
  return full.slice(0, 4).map(part => part.replace(/^0+(?=.)/, "")).join(":");
}
