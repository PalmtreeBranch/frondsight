import type { Queryable } from "../core/db.ts";
import { sha256 } from "../core/secret.ts";
import { looksPersonal, type Props } from "./privacy.ts";

export interface StoredEvent {
  siteId: string; ts: Date; name: string; source: "browser" | "server" | "sync" | "stripe"; visitorId?: string | null; sessionId?: string | null;
  userId?: string | null; accountId?: string | null; path?: string | null; hostname?: string | null; channel?: string | null; country?: string | null; device?: string | null;
  props?: Props; revenue?: number | null; currency?: string | null; dedupe?: string | null;
}

const REPLACE = `update set ts = excluded.ts, name = excluded.name, props = excluded.props, revenue = excluded.revenue, currency = excluded.currency, account_id = coalesce(excluded.account_id, events.account_id)
     where (events.ts, events.name, events.props, events.revenue, events.currency, events.account_id) is distinct from (excluded.ts, excluded.name, excluded.props, excluded.revenue, excluded.currency, coalesce(excluded.account_id, events.account_id))`;

/** Channel is copied from the session, so a breakdown never needs a join. `replace` is for a better record of the same thing. */
export async function insertEvent(db: Queryable, event: StoredEvent, replace = false): Promise<boolean> {
  const result = await db.query(
    `insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, hostname, channel, country, device, props, revenue, currency, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11, (select channel from frondsight.sessions where id = $6)),$12,$13,$14,$15,$16,$17)
     on conflict (site_id, dedupe_key) where dedupe_key is not null do ${replace ? REPLACE : "nothing"}`,
    [event.siteId, event.ts, event.name, event.source, event.visitorId ?? null, event.sessionId ?? null, event.userId ?? null, event.accountId ?? null, event.path ?? null,
      event.hostname ?? null, event.channel ?? null, event.country ?? null, event.device ?? null, event.props ?? {}, event.revenue ?? null, event.currency ?? null, event.dedupe ?? null]);
  return (result.rowCount ?? 0) > 0;
}

const OLDEST = Date.UTC(2000, 0, 1);
/** Reads a time the way people send it: ISO text, or a number in seconds or in milliseconds. */
export function readTime(value: unknown, now: Date): Date | string {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d{10,13}(\.\d+)?$/.test(value.trim()) ? Number(value) : null;
  if (number === null && typeof value !== "string") return "is not a date";
  // Seconds have ten digits until the year 2286, and milliseconds have had more than eleven since 1973.
  const at = number === null ? new Date((value as string).slice(0, 60)) : new Date(number >= 1e9 && number < 1e11 ? number * 1000 : number);
  if (Number.isNaN(at.getTime())) return "is not a date";
  if (at.getTime() < OLDEST) return "is before the year 2000. Send ISO 8601 text, or a number in seconds or milliseconds";
  if (at.getTime() > now.getTime() + 10 * 60_000) return "is in the future";
  return at;
}

/** Any id that is safe to keep. A long one, or one that names a person, is replaced by its hash and still tells doubles apart. */
export const dedupeId = (id: string) => (id.length > 120 || /[\p{Cc}]/u.test(id) || looksPersonal(id, true) ? sha256(id) : id);
