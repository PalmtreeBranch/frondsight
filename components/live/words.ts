import { duration, inWords, money } from "@/lib/format.ts";
import { eventTitle, type Titles } from "@/lib/query/conditions.ts";
import type { LiveNow, LivePerson } from "@/lib/query/live.ts";

/** How long somebody has been here. `at` is the moment of the answer, so the clock of the device does not matter. */
export const since = (from: string, at: string) => { const seconds = Math.max(0, (Date.parse(at) - Date.parse(from)) / 1000); return seconds < 60 ? "Just came" : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : duration(seconds); };

/** Under a filter there may well be somebody, only nobody who fits. */
export const nobody = (narrowed: boolean) => (narrowed ? "Nobody who fits your filters is here right now." : "Nobody right now.");

/**
 * What somebody did last, for the label below their face: the page they are on, or what they did there. A screen that everybody
 * in the room can read says no page, and of a payment no amount.
 */
export function doing({ lastEvent: did, last, page }: LivePerson, signup: string, titles: Titles, aloud = false): string | undefined {
  if (did && Date.parse(did.ts) >= Date.parse(last) - (aloud ? 120_000 : 1_000)) return did.name === signup ? "Signed up" : did.amount && did.amount > 0 ? (aloud ? "Paid" : `Paid ${money(did.amount, did.currency!)}`) : eventTitle(did.name, titles);
  return aloud ? undefined : page ?? undefined;
}

export interface Told { key: string; at: string; text: string; amount?: string; /** What a sound is made for. */ rings?: "signup" | "payment" }
const DOES: Record<string, string> = { trial_started: "started a trial", subscription_started: "subscribed", subscription_upgraded: "moved to a larger plan", subscription_resumed: "came back", subscription_kept: "stays after all" };
const LEAVES = new Set(["refund", "subscription_downgraded", "subscription_canceled", "subscription_ended"]);

/**
 * What happened last, for a screen that everybody in the room can read. It says where somebody is and what they did, and
 * never who, which account, which page or any property.
 */
export function tell({ people, events }: Pick<LiveNow, "people" | "events">, signup: string, titles?: Titles): Told[] {
  const who = (country: string | null) => (country ? `Somebody from ${inWords(country)}` : "Somebody");
  const came = (people ?? []).map((person): Told => ({ key: person.id, at: person.since, text: `${who(person.country)} ${person.source ? `came from ${person.source}` : "came by"}` }));
  const did = (events ?? []).filter(event => event.name !== "$pageview" && !LEAVES.has(event.name)).map((event): Told => {
    const base = { key: String(event.id), at: event.ts }, amount = event.amount && event.currency ? money(event.amount, event.currency) : undefined;
    if (event.renewal) return { ...base, text: "A subscription was renewed", amount };
    if (event.name === signup) return { ...base, text: `${who(event.country)} signed up`, rings: "signup" };
    if (DOES[event.name]) return { ...base, text: `${who(event.country)} ${DOES[event.name]}`, amount };
    if (amount || /^(?:invoice_paid|checkout_paid|payment_received)$/.test(event.name)) return { ...base, text: `${who(event.country)} paid`, amount, rings: "payment" };
    return { ...base, text: `${who(event.country)}: ${eventTitle(event.name, titles)}` };
  });
  return [...came, ...did].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
