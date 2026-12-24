import { slotAt } from "./range.ts";

/**
 * What customers pay again and again, worked out from what every subscription was worth and since when. Nothing here talks
 * to the database.
 *
 * It is counted per customer and per day. Somebody who opens a second location has upgraded, and somebody who swaps one
 * subscription for another on the same day has neither left nor come back.
 */
const DAY = 86_400_000;
export const MONTH = 30.4375 * DAY;

export const KINDS = {
  new: { label: "New", hint: "Paid for the first time." },
  returned: { label: "Came back", hint: "Paid before, stopped, and pays again." },
  upgraded: { label: "Upgraded", hint: "Pays more than the day before." },
  downgraded: { label: "Downgraded", hint: "Pays less than the day before." },
  lost: { label: "Lost", hint: "Stopped paying altogether." },
} as const;
export type Kind = keyof typeof KINDS;
const names = Object.keys(KINDS) as Kind[];

/** From `at` on it was worth this much a month. */
export interface Worth { at: number; monthly: number; plan: string | null }
/** One subscription, oldest first. `payer` is whoever pays it: an account, or a customer in Stripe without a known account. */
export interface Line { id: string; payer: string; worth: Worth[] }
export interface Move {
  /** The first and the last change of that day. */
  since: number; at: number;
  payer: string; kind: Kind; before: number; after: number;
  /** The subscription that changed the most, and its plan before and after. */
  line: string; from: string | null; to: string | null;
}
export type SameDay = (a: number, b: number) => boolean;

const same = (a: number, b: number) => Math.abs(a - b) < .005;
/** Amounts have four decimals. Adding them up in another order must not give another sum. */
const exact = (value: number) => Math.round(value * 10_000) / 10_000;

/** What changed for every payer, at most once a day. */
export function movesOf(lines: Line[], sameDay: SameDay): Map<string, Move[]> {
  const owners = new Map<string, Line[]>(), all = new Map<string, Move[]>();
  for (const line of lines) { const own = owners.get(line.payer); if (own) own.push(line); else owners.set(line.payer, [line]); }
  for (const [payer, own] of owners) {
    const steps = own.flatMap((line, index) => line.worth.map(worth => ({ ...worth, index }))).sort((a, b) => a.at - b.at), now = own.map((): Omit<Worth, "at"> => ({ monthly: 0, plan: null })), moves: Move[] = [];
    let total = 0;
    for (let i = 0; i < steps.length;) {
      const since = steps[i].at, was = new Map<number, Omit<Worth, "at">>();
      let at = since;
      for (; i < steps.length && sameDay(since, steps[i].at); i++) {
        const { index, monthly, plan } = steps[i];
        if (!was.has(index)) was.set(index, now[index]);
        now[index] = { monthly, plan }; at = steps[i].at;
      }
      const after = exact(now.reduce((sum, { monthly }) => sum + monthly, 0)), before = total;
      if (same(before, after)) continue;
      const [index, old] = [...was].reduce((most, item) => (Math.abs(now[item[0]].monthly - item[1].monthly) > Math.abs(now[most[0]].monthly - most[1].monthly) ? item : most)), next = now[index];
      moves.push({ since, at, payer, before, after, line: own[index].id, from: old.monthly ? old.plan : null, to: next.monthly ? next.plan : null, kind: !before ? (moves.length ? "returned" : "new") : !after ? "lost" : after > before ? "upgraded" : "downgraded" });
      total = after;
    }
    if (moves.length) all.set(payer, moves);
  }
  return all;
}

/** Every stretch of paying that is over: from the first to the last change. */
export function stretches(moves: Move[]): [from: number, to: number][] {
  const over: [number, number][] = [];
  let from = 0;
  for (const move of moves) { if (move.kind === "new" || move.kind === "returned") from = move.since; else if (move.kind === "lost") over.push([from, move.at]); }
  return over;
}

/** Leaves out whoever stopped within so many days, and says when that was. It was a mistake or a test, and never a customer who left. */
export function withoutShort(lines: Line[], days: number, sameDay: SameDay): { lines: Line[]; short: [from: number, to: number][] } {
  if (!days) return { lines, short: [] };
  const gone = new Map<string, [number, number][]>();
  for (const [payer, moves] of movesOf(lines, sameDay)) { const short = stretches(moves).filter(([from, to]) => to - from < days * DAY); if (short.length) gone.set(payer, short); }
  return { short: [...gone.values()].flat(), lines: lines.map(line => { const short = gone.get(line.payer); return short ? { ...line, worth: line.worth.filter(({ at }) => !short.some(([from, to]) => at >= from && at <= to)) } : line; }) };
}

/** Everything here can be added up, also in parts, so a customer can be shared out over the visits that won them. */
export interface Figures {
  /** A month's worth when the period began and when it ended, and from how many. */
  opening: number; closing: number; openingPayers: number; payers: number;
  moves: Record<Kind, { payers: number; monthly: number }>;
  /** What those who paid at the beginning still pay at the end: without anything they pay more, and with it. */
  kept: number; grown: number;
  /** How many months all of them together were customers in the period. */
  months: number;
}
export const nothing = (): Figures => ({ opening: 0, closing: 0, openingPayers: 0, payers: 0, moves: Object.fromEntries(names.map(name => [name, { payers: 0, monthly: 0 }])) as Figures["moves"], kept: 0, grown: 0, months: 0 });

/** What one payer did between two moments. */
export function figuresOf(moves: Move[], from: number, to: number): Figures {
  const figures = nothing(), changed = new Set<Kind>();
  let worth = 0, opening: number | null = null, last = from, time = 0;
  for (const move of moves) {
    if (move.at >= to) break;
    if (move.at >= from) {
      opening ??= worth;
      if (worth) time += move.at - last;
      const entry = figures.moves[move.kind], once = move.kind === "upgraded" || move.kind === "downgraded";
      // Who leaves twice left twice. Who upgrades twice is still one customer who upgraded.
      if (!once || !changed.has(move.kind)) entry.payers++;
      entry.monthly += move.after - move.before; changed.add(move.kind); last = move.at;
    }
    worth = move.after;
  }
  opening ??= worth;
  if (worth && to > last) time += to - last;
  return { ...figures, opening, closing: worth, openingPayers: opening ? 1 : 0, payers: worth ? 1 : 0, kept: Math.min(opening, worth), grown: opening ? worth : 0, months: time / MONTH };
}

export function addTo(sum: Figures, more: Figures, share = 1): Figures {
  for (const key of ["opening", "closing", "openingPayers", "payers", "kept", "grown", "months"] as const) sum[key] += more[key] * share;
  for (const name of names) { sum.moves[name].payers += more.moves[name].payers * share; sum.moves[name].monthly += more.moves[name].monthly * share; }
  return sum;
}
export const total = (all: Iterable<Move[]>, from: number, to: number): Figures => { const sum = nothing(); for (const moves of all) addTo(sum, figuresOf(moves, from, to)); return sum; };

/** The share of all customers that leaves in a month, at the pace of the period. Works for a week as well as for a year. */
export const lossRate = ({ moves, months }: Pick<Figures, "moves" | "months">): number | null => (months < 1 ? null : Math.min(1, moves.lost.payers / months));
export const average = ({ closing, payers }: Pick<Figures, "closing" | "payers">): number | null => (payers > 1e-9 ? closing / payers : null);
/** What an average customer pays before leaving. With fewer than five who left, that is a guess and stays unsaid. */
export const ENOUGH = 5;
export function lifetime(figures: Figures): { months: number; value: number } | null {
  const rate = lossRate(figures), each = average(figures);
  return rate && each !== null && figures.moves.lost.payers >= ENOUGH ? { months: 1 / rate, value: each / rate } : null;
}

/** The same for one source or plan of many. With less than ten customers, one more or less who leaves would change it completely, so it stays unsaid. */
export const STEADY = 10;
export const valueIn = (row: Figures): number | null => (Math.max(row.payers, row.openingPayers) >= STEADY ? lifetime(row)?.value ?? null : null);

export interface Point { at: string; monthly: number; payers: number; moves: Record<Kind, number> }
/** What it was worth at the end of every slot, and what changed within it. */
export function pointsOf(all: Iterable<Move[]>, slots: { at: string; start: number }[], from: number, to: number): Point[] {
  const points = slots.map(({ at }): Point => ({ at, monthly: 0, payers: 0, moves: Object.fromEntries(names.map(name => [name, 0])) as Point["moves"] }));
  let monthly = 0, payers = 0;
  for (const moves of all) for (const move of moves) {
    const more = move.after - move.before, one = (move.after ? 1 : 0) - (move.before ? 1 : 0);
    if (move.at < from) { monthly += more; payers += one; continue; }
    const point = move.at < to ? points[slotAt(slots, move.at)] : undefined;
    if (point) { point.monthly += more; point.payers += one; point.moves[move.kind] += more; }
  }
  for (const point of points) { monthly = exact(monthly + point.monthly); payers += point.payers; point.monthly = monthly; point.payers = payers; }
  return points;
}

/**
 * The same figures for something the subscriptions differ in, such as the plan. Somebody with two plans counts under both.
 * What changed is told once per customer, so the parts add up to the whole: a loss belongs to the plan that was left, and
 * everything else to the plan that came.
 */
export function splitLines(lines: Line[], moves: Map<string, Move[]>, valueOf: (line: Line, plan: string | null) => string, from: number, to: number, sameDay: SameDay): Map<string, Figures> {
  const rows = new Map<string, Figures>(), row = (value: string) => rows.get(value) ?? rows.set(value, nothing()).get(value)!, parts = new Map<string, Line[]>(), byId = new Map(lines.map(line => [line.id, line]));
  for (const line of lines) for (const value of new Set(line.worth.filter(worth => worth.monthly).map(worth => valueOf(line, worth.plan)))) {
    const part = { ...line, worth: line.worth.map(worth => (valueOf(line, worth.plan) === value ? worth : { ...worth, monthly: 0 })) }, own = parts.get(value);
    if (own) own.push(part); else parts.set(value, [part]);
  }
  for (const [value, own] of parts) { const { moves: _, ...rest } = total(movesOf(own, sameDay).values(), from, to); Object.assign(row(value), rest); }
  for (const own of moves.values()) {
    const seen = new Set<string>();
    for (const move of own) {
      if (move.at < from || move.at >= to) continue;
      const value = valueOf(byId.get(move.line)!, move.kind === "lost" || (move.to === null && move.kind === "downgraded") ? move.from : move.to), entry = row(value).moves[move.kind], key = `${move.kind} ${value}`;
      if (!(move.kind === "upgraded" || move.kind === "downgraded") || !seen.has(key)) entry.payers++;
      entry.monthly += move.after - move.before; seen.add(key);
    }
  }
  return rows;
}
