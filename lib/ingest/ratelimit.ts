import { hosted } from "../core/env.ts";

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
  /** How it stands for a key, without taking anything: how much is left of how much, and how many seconds until `cost` is there and until all of it is. */
  look(key: string, cost = 1, now = Date.now()): { of: number; left: number; wait: number; reset: number } {
    const bucket = this.buckets.get(key), left = bucket ? Math.min(this.burst, bucket.tokens + (Math.max(0, now - bucket.at) / 60_000) * this.perMinute) : this.burst, until = (goal: number) => Math.max(0, Math.ceil(((goal - left) / this.perMinute) * 60));
    return { of: this.burst, left, wait: until(Math.min(cost, this.burst)), reset: until(this.burst) };
  }
  /** Takes what something turned out to cost, once it is done. That can be more than there was, and whoever comes next waits until it is paid. */
  charge(key: string, cost: number, now = Date.now()): void {
    this.allow(key, 0, now); const bucket = this.buckets.get(key); if (bucket) bucket.tokens -= Math.max(0, cost);
  }
}

const HOUR = 60, DAY = 1_440, registerFew = new Limiter(60, 300, 1), registerMany = new Limiter(1_000, 1_000, 1);
/** Generous for people, tight for scripts. Behind one office address there can be many people. */
const all = () => ({
  hits: new Limiter(240, 480, 50_000), siteHits: new Limiter(6_000, 12_000),
  events: new Limiter(1_200, 2_400), identify: new Limiter(1_200, 2_400), erase: new Limiter(60, 60), reports: new Limiter(120, 120), spend: new Limiter(60, 60),
  /** What programs ask and change, by key, and the seconds that this takes at the database, by workspace. An install of one's own counts by key alone, and lets twice as much through. */
  programs: new Limiter(60, 60), programsOwn: new Limiter(120, 120), work: new Limiter(20, 20),
  stripe: new Limiter(600, 1_200, 1_000), badKey: new Limiter(60, 120),
  signInAddress: new Limiter(10, 20), signInEmail: new Limiter(30, 60), setup: new Limiter(10, 20), password: new Limiter(5, 10), preview: new Limiter(120, 120),
  register: new Limiter(10, 30), get registerAll() { return hosted() ? registerMany : registerFew; }, token: new Limiter(60, 120),

  /** Pages that somebody shared: numbers that have to be worked out anew, by link, and tries at a password, by address and by link. */
  shared: new Limiter(20, 40), shareTry: new Limiter(10 / HOUR, 10), shareTries: new Limiter(300 / HOUR, 300),

  // Only a hosted install asks these.
  /** The page views of a workspace in the month of a launch, in place of `siteHits`. */
  launchHits: new Limiter(10_000, 20_000),
  /** What one address sends with the script while the month of its site is over the plan. By site and address. */
  overPlan: new Limiter(20, 100),
  /** Pages and their numbers for whoever looks at the open demo, by address. */
  demo: new Limiter(240, 480),
  /** Pages and their numbers, by workspace. */
  pages: new Limiter(1_000, 1_000),
  /** Signing up and asking for a new password, by address. */
  signupAddress: new Limiter(5, 10),
  /** Mails that a stranger can make us send, by `mailKey` of whoever gets them, and all links for signing up together. */
  mailTo: new Limiter(10 / DAY, 5), mailAll: new Limiter(600 / HOUR, 600, 1),
  /** Opening links from mails, and making workspaces, by address. */
  link: new Limiter(20, 40), workspaces: new Limiter(5 / DAY, 5),
  /** The rest is by workspace. */
  invite: new Limiter(50 / DAY, 50), inviteTrial: new Limiter(10 / DAY, 10), connect: new Limiter(10, 20), checkout: new Limiter(20 / DAY, 10), download: new Limiter(60 / HOUR, 30), alertMail: new Limiter(500 / DAY, 500),
  /** The summaries of all sites leave on the same morning, and take no mail away from the alerts of that day. */ summaryMail: new Limiter(500 / DAY, 2_500),
  /** Messages to web addresses and channels. */ hooks: new Limiter(2_000 / DAY, 2_000),
});
// Pages and routes each have a copy of this file. Without one place for both, whoever is turned away here would go on there.
const holder = globalThis as unknown as { __frondsightLimits?: ReturnType<typeof all> };
export const limits = (holder.__frondsightLimits ??= all());

/** What the limits for hits, events, identify, spend, erase and reports count by. The sites of one customer share theirs, or fifty sites would bring fifty times as much. */
export const limitKey = (site: { id: string; workspace_id: string }) => (hosted() ? site.workspace_id : site.id);

const warned = new Map<string, number>();
/** What limits the page views of a workspace. In the month of a launch it lets more through. */
export const hitLimit = (launch: boolean) => (launch ? limits.launchHits : limits.siteHits);
/** Says once every ten minutes that a site hits its ceiling, so nobody wonders where the numbers went. */
export function warnFull(siteId: string, now = Date.now(), launch = false) {
  if (now - (warned.get(siteId) ?? 0) < 600_000) return;
  warned.delete(siteId); warned.set(siteId, now);
  if (warned.size > 1_000) warned.delete(warned.keys().next().value!);
  console.warn(`[frondsight] ${siteId}: more than ${launch ? "10,000" : "6,000"} browser events in a minute. The rest are turned away.`);
}

/** IPv6 hands every home a whole block of addresses, so a limit counts the block and not the single address. */
export function addressGroup(ip: string): string {
  if (!ip.includes(":")) return ip;
  if (/^::ffff:\d/i.test(ip)) return ip.slice(7);
  const [head, tail] = ip.toLowerCase().split("::"), left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const full = tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"), ...right];
  return full.slice(0, 4).map(part => part.replace(/^0+(?=.)/, "")).join(":");
}
