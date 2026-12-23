import { randomUUID } from "node:crypto";
import { runSoon } from "../chores/soon.ts";
import { sql } from "../core/db.ts";
import type { Message } from "../mail.ts";
import { pushProblem } from "../push/send.ts";
import type { StopKind } from "./stops.ts";

/**
 * Where messages go besides Slack and mail: chats and programs whose address stands in the settings, and the phones of whoever
 * gets the mails. Each has its own row in `sent` with tries of its own, so whoever is slow or away holds up nobody else.
 */
export interface Place { place: string; name: string }
/** `readers` are the addresses of the people who get this message. Only an address that took a test is on the list. */
export async function furtherPlaces(siteId: string, readers: string[]): Promise<Place[]> {
  const hooks = await sql<Place>("select 'hook:' || id as place, name from frondsight.hooks where site_id = $1 and enabled and last_at is not null order by created_at, id", [siteId]);
  const phones = readers.length && !pushProblem() ? await sql<Place>("select 'phone:' || m.id as place, 'the devices of ' || m.email as name from frondsight.members m where m.email = any($1) and exists (select 1 from frondsight.push_devices d where d.member_id = m.id) order by m.email", [readers]) : [];
  return [...hooks, ...phones];
}

/** What only a program of one's own gets: what kind of message it is and what it is about, by its names. */
export interface About { type: string; /** The page behind a tap. */ path: string; /** The accounts that it names, so that erasing one takes the message along. */ accounts?: string[]; facts?: Record<string, unknown> }
export async function sendLater(siteId: string, kind: StopKind, places: Place[], message: Message, about: About): Promise<void> {
  await sql("insert into frondsight.sent (site_id, kind, key, place, about) select $1, $2, $3, unnest($4::text[]), $5::jsonb", [siteId, kind, randomUUID(), places.map(({ place }) => place), JSON.stringify({ ...about, message })]);
  await runSoon("messages", null);
}
