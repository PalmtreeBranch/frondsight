import { eventTitle, type Titles } from "./query/conditions.ts";
import type { Figure, OutcomePoint } from "./query/outcomes.ts";

/** Something that comes of visits, as the overview shows it: in the second row of figures, under the line, and in every list. */
export interface Result { key: Figure; label: string; unit: "count" | "money"; hint: string; /** What it is made of, when that is more than one thing. */ parts?: { key: keyof OutcomePoint; label: string }[] }

/** What a site can be set to as its main figure, besides an event of its own. */
export const AIMS = { revenue: "Revenue", recurring: "New recurring revenue", customers: "New paying", signups: "New accounts", leads: "Leads" } as const satisfies Partial<Record<Figure, string>>;
const EVENT = "event:";
/** The event behind "event:demo_booked". */
export const aimEvent = (aim: string | null | undefined) => (aim?.startsWith(EVENT) && aim.length > EVENT.length ? aim.slice(EVENT.length) : null);
/** What may be stored as the main figure of a site, or null. Null lets the overview choose. */
export const readAim = (value: unknown): string | null => (typeof value === "string" && (Object.hasOwn(AIMS, value) || (aimEvent(value) && value.length <= 200)) ? value : null);

export interface Has { account: boolean; lead: unknown; paid: boolean; recurring: boolean }

/** What a site has had so far, from the first thing that comes of a visit to the last. A figure that can only be zero is left out. */
export function resultsOf(has: Has, nouns: string, goal: string | null, titles?: Titles): Result[] {
  const paying = has.paid || has.recurring;
  return [
    ...(goal ? [{ key: "goals", label: eventTitle(goal, titles), unit: "count", hint: `Everybody who did "${goal}", once each` } as const] : []),
    ...(has.lead ? [{ key: "leads", label: "Leads", unit: "count", hint: "Forms, calls and bookings" } as const] : []),
    ...(has.account ? [{ key: "signups", label: `New ${nouns}`, unit: "count", hint: "Signed up in this period" } as const] : []),
    ...(paying ? [{ key: "customers", label: "New paying", unit: "count", hint: "Paid for the first time in this period" } as const] : []),
    ...(has.recurring ? [{ key: "recurring", label: "New recurring", unit: "money", hint: "What the new customers pay a month" } as const] : []),
    ...(has.paid ? [{ key: "revenue", label: "Revenue", unit: "money", hint: "Everything that was paid in this period, less what was paid back", parts: [{ key: "fresh", label: "First payments" }, { key: "repeat", label: "Later payments" }, { key: "refunds", label: "Refunds" }] } as const satisfies Result] : []),
  ] as Result[];
}

/** The result to begin with: the one the site is set to, or else the one that is closest to money. */
export function mainResult(results: Result[], aim: string | null): Figure | null {
  const has = (key: Figure | null) => results.some(result => result.key === key), wanted = aimEvent(aim) ? "goals" : (aim as Figure | null);
  if (wanted && has(wanted)) return wanted;
  return (["revenue", "recurring", "signups", "leads", "goals"] as const).find(has) ?? null;
}

/** The event that is counted as a result: the one in the address, or else the one the site is set to. `none` in the address takes that away. */
export const goalIn = (given: string | undefined, aim: string | null) => (given === "none" ? null : given?.slice(0, 80) || aimEvent(aim));
