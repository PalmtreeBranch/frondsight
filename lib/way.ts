import { date } from "./format.ts";
import { ORIGINS, type Origin } from "./labels.ts";
import { isProvider, PROVIDERS } from "./payments/names.ts";
import type { Payer } from "./payments/payer.ts";

/** Who told of something. */
export const sentBy = (source: string): string => (isProvider(source) ? PROVIDERS[source] : ORIGINS[source as Origin] ?? source);

/** One thing that somebody did, or that was told about them, in the timeline of a visit or an account. */
export interface Step {
  id: number; at: string; name: string; title: string; path: string | null; source: string; props: Record<string, string>; user: string | null; amount: number | null; currency: string | null;
  /** The visit in which it happened, also when a server or a payment provider told of it. Null outside of every visit. */ visit: string | null;
  /** Who paid, the way their provider knows them. */ payer?: Payer;
  /** A free trial that your server told of like a payment, so it can go like one. */ trial?: true;
}
/** What stands above the steps of a visit. */
export interface Head { id: string; since: string; last: string; channel: string; source: string | null; campaign: string | null; country: string | null; place: string; device: string | null; browser: string | null; os: string | null; user: string | null; pages: number }
export interface Way { steps: Step[]; visits: Head[]; /** There are more in this direction. */ more: boolean }
/** A visit with what happened in it, or something that happened outside of one. */
export interface Block { key: string; at: string; /** As it is written above it. */ day: string; head: Head | null; steps: Step[] }

/** Puts the steps into their visits, by when those began. Two people at the same time are two blocks. */
export function blocksOf({ steps, visits }: Pick<Way, "steps" | "visits">, timezone: string, oldest = false): Block[] {
  const blocks = new Map<string, Block>(), add = (key: string, at: string, head: Head | null) => { const block = { key, at, day: date(at, timezone), head, steps: [] as Step[] }; blocks.set(key, block); return block; };
  for (const head of visits) if (!blocks.has(head.id)) add(head.id, head.since, head);
  for (const step of steps) ((step.visit && blocks.get(step.visit)) || add(`e${step.id}`, step.at, null)).steps.push(step);
  const turn = oldest ? 1 : -1;
  for (const { steps: own } of blocks.values()) own.sort((a, b) => turn * (Date.parse(a.at) - Date.parse(b.at) || a.id - b.id));
  return [...blocks.values()].sort((a, b) => turn * (Date.parse(a.at) - Date.parse(b.at)));
}

/** A day as an address says it, and null for what is none, such as 30 February. */
export function dayIn(text: string | null | undefined): string | null {
  if (!text || !/^\d{4}-\d\d-\d\d$/.test(text)) return null;
  const at = new Date(`${text}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.getUTCFullYear() > 1970 && at.toISOString().slice(0, 10) === text ? text : null;
}
