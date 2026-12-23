import { each, howMany, joined, moveDay, shared, SOURCES, without, type Days, type Source } from "./rows.ts";
import type { Look } from "./look.ts";

/** An import that a site has already, and the days that count from it. One that is not ready yet knows its file or its website by a mark. */
export interface Held { id: number; source: Source; days: Days; ready: boolean; rows: number; mark?: string }
/** What a site has before something is brought in. `room` is null where there is no limit. */
export interface There {
  today: string;
  /** The first visit of FrondSight's own, and how many there were on that day. `again` is there when nothing came for a week or longer after the first few days: those were somebody trying it out. */
  own: { first: string; visits: number; again: string | null } | null;
  imports: Held[]; room: { most: number; left: number } | null;
}
/** What somebody chose: a first and a last day, and which imports give way where both have a day. */
export interface Choice { from?: string | null; to?: string | null; take?: number[] }
export interface Plan {
  /** The days that will count, and what they hold. */
  days: Days; visitors: number; visits: number; pageviews: number; rows: number;
  /** How many days stay out: because FrondSight counted itself, because there is no room, and because another import has them. */
  own: number; full: number; held: { id: number; source: Source; days: Days }[];
  /** What other imports lose, because they were told to give way. */
  taken: { id: number; source: Source; days: Days }[];
  /** Nobody knows yet how many rows come, but it may be more than there is room for. */ tight?: true;
}

/** The last day that something may be brought in for. The day of the first visit belongs to FrondSight, and today is not over. */
export const lastDay = (there: Pick<There, "today" | "own">): string => moveDay(there.own && there.own.first < there.today ? there.own.first : there.today, -1);

/** Which of these days an import may have. The page asks it to show a plan, and the server asks it again before it stores anything. */
export function allowed(wanted: Days, there: Pick<There, "today" | "own" | "imports">, take: number[] = []) {
  const past = shared(wanted, [["1900-01-01", lastDay(there)]]), others = there.imports.filter(({ ready, source }) => ready && source !== "own").map(({ id, source, days }) => ({ id, source, days: shared(past, days) })).filter(({ days }) => days.length);
  const held = others.filter(({ id }) => !take.includes(id)), taken = others.filter(({ id }) => take.includes(id));
  return { days: without(past, held.flatMap(({ days }) => days)), late: without(wanted, past), held, taken };
}

/** The same file or website, of which something has arrived before. When somebody goes on with it, its days are the ones to begin with, and no plan is needed. */
export const brokenOff = (look: Pick<Look, "mark">, there: Pick<There, "imports">): Held | undefined => there.imports.find(({ ready, mark, rows }) => !ready && mark === look.mark && rows > 0);

/** What would come in, without storing anything. The newest days come first, so it is the oldest ones that find no room. */
export function planOf(look: Pick<Look, "days" | "stretches" | "mark" | "about">, there: There, { from, to, take = [] }: Choice = {}): Plan {
  const wanted = shared(look.stretches, [[from || "1900-01-01", to || "9999-12-31"]]), { days, late, held, taken } = allowed(wanted, there, take), open = each(days);
  const plan: Plan = { days, visitors: 0, visits: 0, pageviews: 0, rows: 0, own: howMany(late), full: 0, held, taken };
  // What arrived of the same file before makes room, because it either counts here or goes.
  const left = there.room ? there.room.left + (brokenOff(look, there)?.rows ?? 0) : Infinity;
  let first = "";
  for (const [day, visitors, visits, pageviews, rows] of [...look.days].reverse()) {
    if (!open.has(day)) continue;
    if (plan.rows + rows > left && !look.about) { first = moveDay(day, 1); break; }
    plan.visitors += visitors; plan.visits += visits; plan.pageviews += pageviews; plan.rows += rows;
  }
  if (!first) return plan.rows > left ? { ...plan, tight: true } : plan;
  plan.days = shared(days, [[first, "9999-12-31"]]);
  plan.full = howMany(days) - howMany(plan.days);
  plan.taken = taken.map(one => ({ ...one, days: shared(one.days, plan.days) })).filter(one => one.days.length);
  return plan;
}

const n = (value: number, what: string) => `${value.toLocaleString("en")} ${what}${value === 1 ? "" : "s"}`;
/** 3 November 2026. */
export const dayText = (day: string): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
/** "3 March 2023 to 1 May 2024 and 1 to …" is hard to read, so more than three stretches are counted. */
export const daysText = (days: Days): string => (days.length > 3 ? n(howMany(days), "day") : days.map(([first, last]) => (first === last ? dayText(first) : `${dayText(first)} to ${dayText(last)}`)).join(", "));

/** What the page says before it stores anything, sentence by sentence. */
export function planText(source: Source, look: Look, there: There, plan: Plan): string[] {
  const { own } = there, said = [`${SOURCES[source]}, ${daysText([[look.first, look.last]])}. ${n(look.sums.pageviews, "page view")}, ${n(look.sums.visits, "visit")}.`], left = (days: number) => (days ? ` ${n(days, "day")} ${days === 1 ? "is" : "are"} left out.` : "");
  if (own && look.last >= own.first) said.push(`FrondSight counted its first visit on ${dayText(own.first)} (${n(own.visits, "visit")} that day), so the import stops on ${dayText(lastDay(there))}.${left(plan.own)}`);
  else if (plan.own) said.push(`Today is not over yet, so the import stops on ${dayText(lastDay(there))}.`);
  if (own?.again && look.last >= own.first) said.push(`After those first days nothing was counted until ${dayText(own.again)}. When it was only you trying it out, delete those visits, and the import can go on to the day before.`);
  for (const { source, days } of plan.held) said.push(`${SOURCES[source]} has ${daysText(days)} already, so ${howMany(days) === 1 ? "that day stays" : "those days stay"} as ${howMany(days) === 1 ? "it is" : "they are"}.`);
  for (const { source, days } of plan.taken) said.push(`${daysText(days)} ${howMany(days) === 1 ? "comes" : "come"} from ${SOURCES[source]} now, and from this import then.`);
  if (plan.full) said.push(plan.days.length ? `There is room from ${dayText(plan.days[0][0])} on.${left(plan.full)}` : "There is no room left for an import. Take another one back, or leave out some of its days.");
  if (plan.tight) said.push(there.room!.left ? "There may be more in it than there is room for. Then the oldest days stay out, and this page says from which day on." : "There is no room left for an import. Take another one back first.");
  if (look.without) said.push(`${n(look.without, "day")} ${look.without === 1 ? "has" : "have"} lists but no total, and ${look.without === 1 ? "stays" : "stay"} out.`);
  if (look.bad) said.push(`${n(look.bad, "row")} could not be read and ${look.bad === 1 ? "stays" : "stay"} out.`);
  said.push(...(look.notes ?? []));
  if (plan.days.length) said.push(`${n(howMany(plan.days), "day")} will come in, ${daysText(plan.days)}: ${n(plan.pageviews, "page view")} and ${n(plan.visits, "visit")}.`);
  else if (!plan.full) said.push("There is no day left to bring in.");
  return said;
}

/** Joins what several imports have, for a line such as "Plausible has 3 March 2023 to 3 November 2026". */
export const allDays = (imports: Held[]): Days => joined(imports.filter(({ ready }) => ready).flatMap(({ days }) => days));
