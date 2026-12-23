import type { Step } from "../query/conditions.ts";

/**
 * What those who paid did before, and how much that says about the others. Plain arithmetic without a database, so that it can
 * be tried on made-up companies of which the truth is known.
 *
 * For each sign: the share of those who paid that had it, against the share of the others. The logarithms of how many times
 * as often are added up. Two things would make it find rules where there are none, and both are kept out. Whoever has been
 * here for longer has done more, so accounts are only compared with others of the same age. And whoever paid does other
 * things afterwards, so nothing counts that came on the day of the first payment or later.
 */

/** Below this many, whatever customers have in common can be chance. */
export const NEEDS = { customers: 30, others: 60 };
/** On these days of its life an account is looked at, in whole days, as long as it has not paid. */
export const LOOKS = [1, 3, 7, 14, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360];
/** Everybody is watched for as many days after a look, or the newest accounts would seem to be the ones that never pay. */
export const WATCHED = 30;
/** Smoothing weighs as much as ten accounts, a sign needs ten with and ten without it, and has to stand out as much as in a funnel. */
const WEIGHT = 10, LEAST = 10, APART = 3;
/** How well it has to sort accounts that it has not seen: by chance one in twenty gets so far. What did so before may slip a little, so that a figure does not come and go. */
const SURE = 1.64, STILL = 1;
/** From which chance to pay within 30 days the steps 2 to 5 begin. "Very likely" means at least every second one. */
export const STEPS_FROM = [0.03, 0.1, 0.25, 0.5];

export type Measure = "days" | "lately" | "people" | "events" | "prices";
export const MEASURES: { kind: Measure; least: number[] }[] = [
  { kind: "days", least: [2, 3, 5, 10, 20] }, { kind: "lately", least: [1, 2, 4] }, { kind: "people", least: [2, 3, 5, 10] }, { kind: "events", least: [5, 10, 25, 50, 100, 250] }, { kind: "prices", least: [1, 3] },
];
/** As many as a funnel can have. Together with the measures they fill the 32 bits of a number. */
export const MOST_STEPS = 12;

/** What an account did, a line for each day of its life on which there was something. Days count from the one it began on, which is 0. */
export interface Diary {
  id: string; channel: string | null; /** Whole days since it began. */ age: number; /** The day of its first payment. */ paid: number | null;
  days: number[]; events: number[]; /** Bit 0 is a look at the prices, bit 1 the first step, and so on. */ did: number[]; /** The days on which its people were seen first. */ people: number[];
}
/** Which signs an account had by the beginning of a day, a bit for each. */
export function signsBefore(diary: Diary, day: number): number {
  const found: Record<Measure, number> = { days: 0, lately: 0, people: 0, events: 0, prices: 0 };
  let did = 0;
  for (let i = 0; i < diary.days.length && diary.days[i] < day; i++) {
    did |= diary.did[i]; found.prices += diary.did[i] & 1;
    // What only a payment company said, such as the start of a trial, can be a step, but nobody was here.
    if (!diary.events[i]) continue;
    found.days++;
    if (diary.days[i] >= day - 7) found.lately++;
    if (diary.days[i] < 7) found.events += diary.events[i];
  }
  for (const first of diary.people) if (first < day) found.people++;
  let bits = did >>> 1, bit = MOST_STEPS;
  for (const { kind, least } of MEASURES) for (const n of least) { if (found[kind] >= n) bits |= 1 << bit; bit++; }
  return bits;
}
const bitOf = (kind: Measure, least: number) => { let bit = MOST_STEPS; for (const measure of MEASURES) for (const n of measure.least) { if (measure.kind === kind && n === least) return bit; bit++; } return -1; };

/** A sign that tells something: a step, a measure from some number on, or a channel. */
export interface Sign {
  id: string; kind: Measure | "step" | "channel"; /** Its place in `signsBefore`. */ bit?: number; step?: Step; least?: number; channel?: string;
  /** Of 100 who paid later, and of 100 others of the same age. */ paid: number; others: number; /** What it adds for whoever has it, and for whoever has not. */ has: number; lacks: number;
}

/** All looks at all accounts, side by side in lists of small numbers, so that 50,000 accounts take some ten megabytes. */
export class Looks {
  length = 0; accounts = 0; customers = 0; others = 0; /** Paid on the day they began, when there was nothing to go by. */ atOnce = 0;
  readonly channels: string[] = [];
  readonly look: Uint8Array; readonly bits: Int32Array; /** Its place in `channels`, or -1. */ readonly channel: Int32Array; readonly who: Int32Array; /** 0 to 3, from those that began first to those that began last. */ readonly quarter: Uint8Array;
  /** Paid before the next look, so that every payment counts once. */ readonly next: Uint8Array;
  /** Paid within the time for which everybody is watched. */ readonly soon: Uint8Array;
  /** The last look at this account, to count accounts and not looks. */ readonly last: Uint8Array;
  /** For so many accounts at most. */
  constructor(accounts: number) {
    const most = accounts * LOOKS.length, small = () => new Uint8Array(most), large = () => new Int32Array(most);
    this.look = small(); this.quarter = small(); this.next = small(); this.soon = small(); this.last = small(); this.bits = large(); this.channel = large(); this.who = large();
  }
  add(diary: Diary, quarter: number) {
    const { age, paid } = diary, before = this.length;
    if (paid !== null && paid < LOOKS[0]) { this.atOnce++; return; }
    let channel = diary.channel === null ? -1 : this.channels.indexOf(diary.channel);
    if (channel < 0 && diary.channel !== null) channel = this.channels.push(diary.channel) - 1;
    for (let k = 0; k < LOOKS.length && LOOKS[k] + WATCHED <= age && (paid === null || paid >= LOOKS[k]); k++) {
      const i = this.length++;
      this.look[i] = k; this.bits[i] = signsBefore(diary, LOOKS[k]); this.channel[i] = channel; this.who[i] = this.accounts; this.quarter[i] = quarter;
      if (paid !== null) { this.next[i] = Number(paid < (LOOKS[k + 1] ?? LOOKS[k] + WATCHED)); this.soon[i] = Number(paid < LOOKS[k] + WATCHED); }
    }
    if (this.length === before) return;
    this.last[this.length - 1] = 1; this.accounts++;
    if (paid === null) this.others++; else if (this.next[this.length - 1]) this.customers++;
  }
  /** The places of those looks that are meant. */
  where(test: (i: number) => boolean): Int32Array {
    const found = new Int32Array(this.length);
    let n = 0;
    for (let i = 0; i < this.length; i++) if (test(i)) found[n++] = i;
    return found.slice(0, n);
  }
}

/** How those who paid differ from the others, among accounts of the same age that began at the same time: the test of Mantel and Haenszel, as for tables of survival. */
function compare(looks: Looks, which: Int32Array, has: (i: number) => boolean) {
  const cells = LOOKS.length * 4, payers = new Float64Array(cells), others = new Float64Array(cells), payersWith = new Float64Array(cells), othersWith = new Float64Array(cells);
  let accountsWith = 0, accountsWithout = 0;
  for (const i of which) {
    const cell = looks.look[i] * 4 + looks.quarter[i], yes = has(i);
    if (looks.next[i]) { payers[cell]++; if (yes) payersWith[cell]++; } else { others[cell]++; if (yes) othersWith[cell]++; }
    if (looks.last[i]) { if (yes) accountsWith++; else accountsWithout++; }
  }
  let more = 0, spread = 0, paid = 0, paidWith = 0, usual = 0, rest = 0, restWith = 0;
  for (let cell = 0; cell < cells; cell++) {
    const a = payers[cell], b = others[cell], all = a + b, sign = payersWith[cell] + othersWith[cell];
    rest += b; restWith += othersWith[cell];
    if (!a || !b) continue;
    more += payersWith[cell] - (sign * a) / all; spread += (sign * (all - sign) * a * b) / (all * all * (all - 1));
    paid += a; paidWith += payersWith[cell]; usual += (a * othersWith[cell]) / b;
  }
  return { apart: spread > 0 && accountsWith >= LEAST && accountsWithout >= LEAST ? Math.abs(more) / Math.sqrt(spread) : 0, paid, paidWith, usual, rest, restWith };
}

/** The signs in which those who paid differ by more than chance explains, and how much each of them says. */
function weigh(looks: Looks, which: Int32Array, steps: Step[]): Sign[] {
  const signs: Sign[] = [], ofBit = (bit: number) => (i: number) => ((looks.bits[i] >>> bit) & 1) === 1;
  const measured = (sign: Pick<Sign, "id" | "kind" | "bit" | "step" | "least" | "channel">, has: (i: number) => boolean) => {
    const { apart, paid, paidWith, usual, rest, restWith } = compare(looks, which, has);
    if (apart < APART) return { apart, sign: null };
    const all = (paidWith + restWith) / (paid + rest), a = (paidWith + WEIGHT * all) / (paid + WEIGHT), b = ((usual / paid) * rest + WEIGHT * all) / (rest + WEIGHT);
    return { apart, sign: { ...sign, paid: Math.round((100 * paidWith) / paid), others: Math.round((100 * usual) / paid), has: Math.log(a / b), lacks: Math.log((1 - a) / (1 - b)) } };
  };
  const keep = (found: ReturnType<typeof measured>[]) => { const best = found.reduce((most, one) => (one.apart > most.apart ? one : most)); if (best.sign) signs.push(best.sign); };
  steps.slice(0, MOST_STEPS).forEach((step, bit) => keep([measured({ id: `step:${bit}`, kind: "step", bit, step }, ofBit(bit))]));
  // Of "on 2 days", "on 3 days" and so on only the one that tells most counts, or the same thing would be said five times.
  for (const { kind, least } of MEASURES) keep(least.map(n => { const bit = bitOf(kind, n); return measured({ id: kind, kind, bit, least: n }, ofBit(bit)); }));
  looks.channels.forEach((channel, at) => keep([measured({ id: `channel:${channel}`, kind: "channel", channel }, i => looks.channel[i] === at)]));
  return signs;
}
/** What one sign says about an account. To have come by another channel than this one says nothing. */
export const sayOf = (sign: Sign, bits: number, channel: string | null) => (sign.kind === "channel" ? (sign.channel === channel ? sign.has : 0) : (bits >>> sign.bit!) & 1 ? sign.has : sign.lacks);
export const sumOf = (signs: Sign[], bits: number, channel: string | null) => signs.reduce((sum, sign) => sum + sayOf(sign, bits, channel), 0);

/**
 * From a sum of signs to a chance: what is usual at this age, and how much of the sum to believe. Signs that go together say
 * the same thing twice, which makes a sum too sure of itself, and `trust` takes that back. Null for an age that nobody has reached yet.
 */
export interface Chance { usual: (number | null)[]; trust: number }
export function chanceOf({ usual, trust }: Chance, look: number, sum: number): number | null {
  const base = usual[look];
  return base === null || base === undefined ? null : 1 / (1 + Math.exp(-(base + trust * sum)));
}
/** The look that says something about an account of this age. After a year nothing changes any more. */
export const lookAt = (age: number) => LOOKS.findLastIndex(day => day <= age);

function fit(looks: Looks, which: Int32Array, sums: Float64Array): Chance {
  const ages = LOOKS.length, seen = new Float64Array(ages), middle = new Float64Array(ages);
  let paid = 0, trust = 0.5;
  for (const i of which) { seen[looks.look[i]]++; middle[looks.look[i]] += sums[i]; if (looks.soon[i]) paid++; }
  const share = paid / which.length, usual = new Array<number>(ages).fill(Math.log(share / (1 - share)));
  for (let round = 0; round < 30; round++) {
    const miss = new Float64Array(ages), bend = new Float64Array(ages), both = new Float64Array(ages);
    let slope = 0, curve = 0;
    const take = (look: number, sum: number, outcome: number, weight: number) => { const p = chanceOf({ usual, trust }, look, sum)!, w = weight * Math.max(1e-9, p * (1 - p)), off = weight * (outcome - p); miss[look] += off; bend[look] += w; both[look] += w * sum; slope += off * sum; curve += w * sum * sum; };
    for (const i of which) take(looks.look[i], sums[i], looks.soon[i], 1);
    // Ten accounts that pay as often as all do keep an age at which few were seen from saying "never".
    for (let k = 0; k < ages; k++) take(k, seen[k] ? middle[k] / seen[k] : 0, share, WEIGHT);
    for (let k = 0; k < ages; k++) { slope -= (both[k] * miss[k]) / bend[k]; curve -= both[k] ** 2 / bend[k]; }
    const next = curve > 1e-9 ? Math.min(1, Math.max(0, trust + Math.max(-0.5, Math.min(0.5, slope / curve)))) : 0;
    let most = Math.abs(next - trust);
    for (let k = 0; k < ages; k++) { const by = Math.max(-2, Math.min(2, (miss[k] - both[k] * (next - trust)) / bend[k])); usual[k] += by; most = Math.max(most, Math.abs(by)); }
    trust = next;
    if (most < 1e-6) break;
  }
  return { usual: usual.map((base, k) => (seen[k] < LEAST ? null : base)), trust };
}

/** Whether those who paid had higher sums than others of the same age, in standard errors: the test of Mann and Whitney, age by age. */
function sorted(looks: Looks, which: Int32Array, sums: Float64Array): number {
  let more = 0, spread = 0;
  for (let k = 0; k < LOOKS.length; k++) {
    const rows = which.filter(i => looks.look[i] === k).sort((x, y) => sums[x] - sums[y]), n = rows.length;
    let payers = 0, ranks = 0, ties = 0;
    for (let from = 0, to = 0; from < n; from = to) {
      while (to < n && sums[rows[to]] === sums[rows[from]]) to++;
      ties += (to - from) ** 3 - (to - from);
      for (let i = from; i < to; i++) if (looks.next[rows[i]]) { payers++; ranks += (from + 1 + to) / 2; }
    }
    if (!payers || payers === n) continue;
    more += ranks - (payers * (n + 1)) / 2; spread += ((payers * (n - payers)) / 12) * (n + 1 - ties / (n * (n - 1)));
  }
  return spread > 0 ? more / Math.sqrt(spread) : 0;
}

/** The day it was learned on, and since when it is known what accounts do. */
export interface Learning { /** The day on which it learned, by the clock of the site. */ day: string; /** Accounts that began before then taught nothing and get nothing: what they did first is not known. */ since: string; /** Only what the site's own database and the payments told counts, because the tracker has not been there for long enough. */ own: boolean }
export interface Counted extends Learning { /** Paid later than on the day they began. */ customers: number; /** Never paid. */ others: number; atOnce: number }
export interface Weights extends Counted, Chance { kind: "known"; signs: Sign[]; /** How it did on accounts that it had not seen, for each step: how many it called so, and how many of those paid within 30 days. */ tried: { said: number; paid: number }[] }
/** "few": there are not enough accounts yet. "same": what accounts do does not tell who pays. */
export type Learned = ({ kind: "few" | "same" } & Counted) | Weights;
export const stepAt = (chance: number) => 1 + STEPS_FROM.filter(from => chance >= from).length;

/**
 * Learns from the three quarters of accounts that began first, and tries what it learned on the newest quarter, which it has
 * not seen. Unless it sorts those better than chance does, it says so and gives no figure. `knew` is whether it did before.
 */
export function learn(looks: Looks, steps: Step[], { day, since, own }: Learning, knew = false): Learned {
  const counted = { day, since, own, customers: looks.customers, others: looks.others, atOnce: looks.atOnce };
  if (counted.customers < NEEDS.customers || counted.others < NEEDS.others) return { kind: "few", ...counted };
  const older = looks.where(i => looks.quarter[i] < 3), newest = looks.where(i => looks.quarter[i] === 3), sums = new Float64Array(looks.length);
  const signs = weigh(looks, older, steps), channel = (i: number) => looks.channels[looks.channel[i]] ?? null;
  if (!signs.length) return { kind: "same", ...counted };
  // How much of a sum to believe can only be learned from sums that were made without the accounts they are for.
  for (let part = 0; part < 3; part++) { const without = weigh(looks, looks.where(i => looks.quarter[i] < 3 && looks.quarter[i] !== part), steps); for (const i of older) if (looks.quarter[i] === part) sums[i] = sumOf(without, looks.bits[i], channel(i)); }
  const chance = fit(looks, older, sums);
  for (const i of newest) sums[i] = sumOf(signs, looks.bits[i], channel(i));
  /** How many accounts got each step at one of their looks, and how many of them paid within 30 days. */
  const called = (which: Int32Array) => {
    const steps = [1, 2, 3, 4, 5].map(() => new Map<number, boolean>());
    for (const i of which) { const likely = chanceOf(chance, looks.look[i], sums[i]), step = likely === null ? null : steps[stepAt(likely) - 1]; step?.set(looks.who[i], step.get(looks.who[i]) || looks.soon[i] === 1); }
    return steps.map(step => ({ said: step.size, paid: [...step.values()].filter(Boolean).length }));
  };
  // When nearly all of them get the same word, the word says nothing about any of them.
  if (sorted(looks, newest, sums) < (knew ? STILL : SURE) || called(looks.where(() => true)).filter(step => step.said >= LEAST).length < 2) return { kind: "same", ...counted };
  return { kind: "known", ...counted, signs, ...chance, tried: called(newest) };
}
