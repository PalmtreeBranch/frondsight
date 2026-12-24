import { plans, sizes, type Plan } from "../billing/plans.ts";
import { costs } from "../billing/prices.ts";
import { thePlan } from "../billing/month.ts";
import { count, percent } from "../format.ts";
import { printable } from "../operator-notes.ts";
import { supportEmail } from "../operator.ts";
import type { Standing } from "../workspace/standing.ts";
import { dayOf, daysLater, type Day, type Fills, type Kind, whole } from "./breakdown.ts";
import { EVENT_BYTES } from "./meter.ts";

/** Where a month leads, which size holds it, and what filled it, in words for the page and for the mails. */

/** So many days have to be over before anything is said about the rest. Of three days nobody can tell what thirty bring. */
const ENOUGH = 3;
/** Each day of the week once, because a Sunday is no Tuesday. */
const WEEK = 7;

/** How many events come in on a day, by the last seven that are over. The day on which it began is left out, because that one began somewhere in the middle. Null as long as nobody can tell. */
export function perDay(days: Day[], today: string): number | null {
  const first = days.findIndex(({ events }) => events > 0), over = first < 0 ? [] : days.slice(first + 1).filter(({ day }) => day < today).slice(-WEEK);
  return over.length < ENOUGH ? null : over.reduce((all, { events }) => all + events, 0) / over.length;
}

/** The last day of the month in which this one lies. */
export const lastOf = (day: string) => dayOf(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)));

/** What the running month comes to when it goes on like this: at its end, and on each day that is still to come. Null before the fourth day. */
export function ahead(days: Day[], today: string): { events: number; days: Day[] } | null {
  const rate = perDay(days, today), month = today.slice(0, 7);
  if (rate === null || Number(today.slice(8)) <= ENOUGH) return null;
  const mine = days.filter(({ day }) => day.startsWith(month)), before = mine.reduce((all, { day, events }) => (day < today ? all + events : all), 0), coming: Day[] = [];
  // On a day with a rush there can be more already than on any other.
  let events = before + Math.max(rate, mine.find(({ day }) => day === today)?.events ?? 0);
  for (let day = daysLater(today, 1); day.startsWith(month); day = daysLater(day, 1)) coming.push({ day, events: (events += rate) });
  return { events, days: coming };
}

/** With two digits, because more would claim that somebody knows it. Never less than it is, or the end of a month could lie below what is there already. */
export const about = (events: number) => { const step = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, events))) - 1); return count(Math.ceil(Math.round(events) / step) * step); };

/** So many times the room of an event of the plan each of these takes up. At least once. */
export const weight = ({ events, bytes }: Pick<Fills, "events" | "bytes">) => Math.max(1, bytes / EVENT_BYTES / Math.max(1, events));

const write = (text: (email: string) => string) => { const email = supportEmail(); return email ? ` ${text(email)}` : ""; };
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** The size for so many events a month, with its price, or what to do when there is none to buy. */
function fitting(events: number, enough: (plan: Plan) => string): string {
  const plan = sizes.find(size => size.events >= events);
  if (!plan) return write(email => `We have no price for that yet, so write to ${email}.`);
  return plans.includes(plan) ? ` ${enough(plan)}` : ` ${count(plan.events)} events a month cost ${costs(plan)}.${write(email => `We have to try that size first, so write to ${email}.`)}`;
}

/** "At this pace you have about 95,000 events a month. The plan with 100,000 events holds that, and costs €5 a month." For whoever tries it and has to choose. Nothing as long as nobody can tell. */
export function monthly(days: Day[], today: string, times = 1): string {
  const rate = perDay(days, today);
  if (!rate) return "";
  return `At this pace you have about ${about(rate * 30)} events a month.${fitting(rate * 30 * times, plan => `${capital(thePlan(plan.events))} holds that, and costs ${costs(plan)}.`)}`;
}

/** "At this pace about 640,000 by 31 December. The plan with 1,000,000 events costs €19 a month." The second sentence only for whoever needs more than they have. */
export function byTheEnd(now: Pick<Standing, "limit">, events: number, today: string, times = 1): string {
  const end = new Date(`${lastOf(today)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return `At this pace about ${about(events)} by ${end}.${now.limit !== null && events * times > now.limit ? fitting(events * times, plan => `${capital(thePlan(plan.events))} costs ${costs(plan)}.`) : ""}`;
}

/** What makes up more of a month than this, and is no page view, is worth a word. */
const LOUD = .4;
const PARTS = ["", "", "half", "a third", "a quarter", "a fifth", "a sixth", "a seventh", "an eighth", "a ninth", "a tenth"];
/** The event that fills the month more than anything else, when it does. */
export const loudest = (fills: Fills) => { const [first] = fills.names; return first && first.events > whole(fills) * LOUD ? first : undefined; };
/** ""scroll_50" makes up 61% of your events. Sent once in a visit, it would be about a tenth of that." The second sentence only where that would help, by what one day has shown. */
export function advice(name: string, share: number, { sent, visits }: { sent: number; visits: number }): string {
  const times = visits ? sent / visits : 1;
  return `"${name}" makes up ${percent(share)} of your events.${sent >= 100 && times >= 2 ? ` Sent once in a visit, it would be ${times >= 10.5 ? "less than a tenth" : `about ${PARTS[Math.round(times)]}`} of that.` : ""}`;
}

const CALLED: Record<Kind, string> = { money: "payments and subscriptions", leads: "leads", views: "page views", browser: "events from your website", server: "events from your server", sync: "events from your database" };
/** Whoever knows the id of a site can send events to it under any name. A mail from us must not carry their words or links, so it only repeats what looks like the name of an event. */
const isName = (name: string) => name.length <= 60 && !/:\/\/|@|\.\p{L}{2}|(\s+\S+){5}/u.test(name);
/** What came most in a part of a month, such as "most of those were page views (71%)": one event by its name when it is most of its kind, and else the kind. */
function most(of: "them" | "those", { events, kinds, names }: { events: number; kinds: [Kind, number][]; names: [string, number][] }): string {
  const [kind, many] = kinds[0], [name, often = 0] = kind === "views" ? [] : names[0] ?? [], named = name !== undefined && often > many / 2 && isName(name), share = (named ? often : many) / events;
  return `${share >= .5 ? "most of" : "the largest part of"} ${of} were ${named ? `"${printable(name)}"` : CALLED[kind]} (${percent(share)})`;
}
/**
 * "Most of them came from example.com (78%), and most of those were "scroll_50" (61%)." For a mail that has just said how many
 * events there are. Nothing when less than half of them can be told apart.
 */
export function mostly(fills: Fills): string | undefined {
  const all = whole(fills), [site, second] = fills.sites;
  if (!site || fills.rest > all / 2) return undefined;
  if (!second) return `${capital(most("them", { ...site, events: all }))}.`;
  const share = site.events / all;
  return `${share >= .5 ? "Most" : "The largest part"} of them came from ${printable(site.name)} (${percent(share)}), and ${most("those", site)}.`;
}
