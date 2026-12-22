/** A token bucket per key, in memory. One process is the normal way to run this, so there is nothing to share. */
const buckets = new Map<string, { tokens: number; at: number }>();

export function allow(key: string, perMinute: number, burst = perMinute): boolean {
  const now = Date.now();
  if (buckets.size > 50_000) for (const [name, bucket] of buckets) if (now - bucket.at > 60_000) buckets.delete(name);
  const bucket = buckets.get(key) ?? { tokens: burst, at: now };
  bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 60_000) * perMinute);
  bucket.at = now;
  buckets.set(key, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}
