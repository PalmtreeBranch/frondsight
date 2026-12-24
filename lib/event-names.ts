import { isColor, type Color } from "./colors.ts";
import { one, sql, tx } from "./core/db.ts";
import { forgetKept, kept } from "./core/kept.ts";
import type { Site } from "./core/sites.ts";
import { textIn, type Titles } from "./query/conditions.ts";

/**
 * What people call their events. Only what is shown changes: the event keeps the name that it was sent with, and one that is
 * hidden is still counted, and goes on in every funnel, alert and filter that uses it.
 */
export interface EventName { name: string; title: string | null; note: string | null; color: Color | null; hidden: boolean }
export const MOST_NAMES = 500, TITLE = 80, NOTE = 300;
const COLUMNS = "name, title, note, color, hidden";
export const NO_EVENT = "No event has that name. list_events gives the names there are.";

/** Everything that somebody named or hid. Kept for ten seconds, so that no list has to ask for it by itself. A change on this server shows at once. */
export const namesOf = (siteId: string): Promise<EventName[]> => kept(siteId, "names of events", 10, () => sql<EventName>(`select ${COLUMNS} from frondsight.event_names where site_id = $1 order by name`, [siteId]));
/** One of them, and what is true for an event that nobody touched. */
export const nameOfEvent = async (siteId: string, name: string): Promise<EventName> => (await namesOf(siteId)).find(row => row.name === name) ?? { name, title: null, note: null, color: null, hidden: false };

/** The titles by the name of each event, for `eventTitle()`. Where two events are called the same, both go by the name they were sent with. */
export async function titles(siteId: string): Promise<Titles> {
  const named = (await namesOf(siteId)).filter(row => row.title), times = new Map<string, number>();
  for (const { title } of named) times.set(title!.toLowerCase(), (times.get(title!.toLowerCase()) ?? 0) + 1);
  return Object.fromEntries(named.map(({ name, title }) => [name, times.get(title!.toLowerCase())! > 1 ? name : title!]));
}
/** What stays out of lists, menus, charts and suggestions. */
export const hiddenEvents = async (siteId: string): Promise<Set<string>> => new Set((await namesOf(siteId)).filter(row => row.hidden).map(row => row.name));

/** What to change. What is left out stays, and an empty text or null takes it away. */
export type NameChange = { [K in keyof Omit<EventName, "name">]?: unknown };
const within = (value: unknown, most: number, what: string): string | null => {
  const text = textIn(typeof value === "string" ? value.replace(/\s+/g, " ") : value, 2_000);
  if (text.length > most) throw new Error(`${what} can have ${most} characters. This one has ${text.length}.`);
  return text || null;
};

/** Names an event, or shows and hides it. With `dry` it only checks, and says what would be there. */
export async function nameEvent(site: Pick<Site, "id">, given: unknown, change: NameChange, dry = false): Promise<EventName> {
  const name = typeof given === "string" ? given.slice(0, 200) : "", { title, note, color, hidden } = change;
  if (color && !isColor(color)) throw new Error("That is not one of the eight colours.");
  if (hidden !== undefined && typeof hidden !== "boolean") throw new Error("hidden must be true or false.");
  const written = { ...(title !== undefined && { title: within(title, TITLE, "A name") }), ...(note !== undefined && { note: within(note, NOTE, "A note") }), ...(color !== undefined && { color: (color || null) as Color | null }), ...(hidden !== undefined && { hidden }) };
  if (name === "$pageview") throw new Error("Page views cannot be renamed or hidden.");
  // An event that was named and has been deleted since can still give its name back.
  if (!name || !(await one("select 1 from frondsight.events where site_id = $1 and name = $2 union all select 1 from frondsight.event_names where site_id = $1 and name = $2 limit 1", [site.id, name]))) throw new Error(NO_EVENT);
  const next = await tx(async db => {
    // Two people who name something at the same moment do it one after the other, or both would see room for one more.
    await db.query("select 1 from frondsight.sites where id = $1 for no key update", [site.id]);
    const { rows: [was] }: { rows: EventName[] } = await db.query(`select ${COLUMNS} from frondsight.event_names where site_id = $1 and name = $2`, [site.id, name]);
    const next: EventName = { ...(was ?? { name, title: null, note: null, color: null, hidden: false }), ...written }, empty = !next.title && !next.note && !next.color && !next.hidden;
    if (!was && !empty && Number((await db.query("select count(*) as many from frondsight.event_names where site_id = $1", [site.id])).rows[0].many) >= MOST_NAMES) throw new Error(`This site has names for ${MOST_NAMES} events. Take one away first.`);
    if (dry) return next;
    if (empty) await db.query("delete from frondsight.event_names where site_id = $1 and name = $2", [site.id, name]);
    else await db.query("insert into frondsight.event_names (site_id, name, title, note, color, hidden) values ($1, $2, $3, $4, $5, $6) on conflict (site_id, name) do update set title = excluded.title, note = excluded.note, color = excluded.color, hidden = excluded.hidden", [site.id, name, next.title, next.note, next.color, next.hidden]);
    return next;
  });
  if (!dry) forgetKept(site.id);
  return next;
}
