/** What a page may know about the databases of a site, and asking for a read. Where one is can be shown, and its password never leaves here. */
import { isUuid, one, sql } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { decrypt } from "../core/secret.ts";
import { siteById } from "../core/sites.ts";
import { refusal } from "../usage/meter.ts";
import { describeAddress, readAddress } from "./address.ts";
import { noRoom } from "./left.ts";
import type { Mapping } from "./mapping.ts";

// Times are compared in the database. A date in JavaScript has no microseconds, and what comes a moment later would look like the same moment.
/** Somebody asked for a read of `s` since the last one began, or there was none yet. */
export const ASKED = "(s.last_started_at is null or coalesce(s.wanted_at >= s.last_started_at, false))";
/** The last read stopped before it was through all lines. */
export const UNFINISHED = "coalesce(s.last_ok_at < s.last_started_at, true)";
/** For how long it has failed: since the last read that went well, or since somebody asked for one. */
const FAILING = "(s.last_started_at - greatest(coalesce(s.last_ok_at, s.created_at), s.wanted_at))";
/**
 * From when on a hosted install reads a source `s` again. After a failure it waits as long as it has failed already, up to an
 * hour, and later a tenth of that, up to a day. One that stopped in the middle goes on two minutes after it began, which also
 * holds back one that brings the server down. A table without a cursor is read whole, and that is often enough once an hour.
 */
export const DUE = `case when ${ASKED} then coalesce(s.wanted_at, s.created_at)
  when s.last_error is not null then s.last_started_at + least(interval '1 day', greatest(interval '5 minutes', least(${FAILING}, interval '1 hour'), ${FAILING} / 10))
  when ${UNFINISHED} then s.last_started_at + interval '2 minutes'
  when jsonb_path_exists(s.mapping, '$.*[*].cursor') then s.last_ok_at + interval '5 minutes' else s.last_ok_at + interval '1 hour' end`;

/** "waiting" was asked for and begins in a moment. "reading" can take several turns, and goes on by itself. "stopped" goes on once there is room again, and the first of its warnings says why there is none. */
export type Doing = "paused" | "waiting" | "reading" | "stopped" | "failed" | "read";
export interface Listed {
  id: string; site_id: string; name: string; mapping: Mapping; enabled: boolean; doing: Doing; created_at: Date;
  /** The setting that holds the address. Empty for a database that was connected by its address. */
  url_env: string;
  /** User, host, port and name of a database that was connected by its address. Null when it cannot be read any more. */
  address: string | null;
  wanted_at: Date | null; last_started_at: Date | null;
  /** When it was last read to its end. */
  last_ok_at: Date | null;
  last_error: string | null; warnings: string[];
  /** When a hosted install looks at it next, unless it is paused. */
  due_at: Date | null;
}
export interface StreamStatus { source_id: string; stream: string; cursor_ts: string | null; rows_synced: number; updated_at: Date }

type Row = Omit<Listed, "url_env" | "address"> & { url_env: string | null; address_enc: string | null; left_out: Record<string, number> | null };
function shown(address_enc: string | null): string | null {
  const address = decrypt(address_enc);
  try { return address && describeAddress(readAddress(address)); } catch { return null; }
}

export async function listSources(siteId: string): Promise<Listed[]> {
  const rows = await sql<Row>(`select s.id, s.site_id, s.name, s.url_env, s.address_enc, s.mapping, s.enabled, s.created_at, s.wanted_at, s.last_started_at, s.last_ok_at, s.last_error, s.warnings,
      case when not s.enabled then 'paused' when ${ASKED} then 'waiting' when s.last_error is not null then 'failed' when ${UNFINISHED} then 'reading' else 'read' end as doing, ${hosted() ? DUE : "null::timestamptz"} as due_at,
      (select jsonb_object_agg(stream, n order by stream) from (select c.stream, sum(d.value::bigint) as n from frondsight.source_cursors c, jsonb_each_text(c.left_out->'days') d where c.source_id = s.id group by c.stream) t) as left_out
    from frondsight.sources s where s.site_id = $1 order by s.created_at`, [siteId]);
  // Asked now, and not kept from the last read, so nobody who has just bought a larger plan is told that theirs is full.
  const site = rows.some(row => row.doing === "reading") ? await siteById(siteId, true) : undefined;
  const why = async ({ doing, mapping }: Row) => (site && doing === "reading" ? (await noRoom(site, mapping.events?.length || mapping.leads?.length ? "events" : "accounts"))?.text : undefined);
  return Promise.all(rows.map(async row => { const { address_enc, left_out, ...source } = row, stopped = await why(row); return {
    ...source, url_env: source.url_env ?? "", address: shown(address_enc), doing: stopped ? "stopped" : source.doing,
    warnings: [...(stopped ? [stopped] : []), ...source.warnings, ...Object.entries(left_out ?? {}).map(([stream, n]) => `${stream}: ${n.toLocaleString("en-US")} ${n === 1 ? "row is" : "rows are"} left out, because there was no more room for the time ${n === 1 ? "it is" : "they are"} from. As soon as this workspace has more room, ${n === 1 ? "it is" : "they are"} read again.`)],
  }; }));
}
/** How far each line got. One that was not read yet is not there. */
export const sourceStatus = (siteId: string) => sql<StreamStatus>("select c.source_id, c.stream, c.cursor_ts, c.rows_synced, c.updated_at from frondsight.source_cursors c join frondsight.sources s on s.id = c.source_id where s.site_id = $1 order by c.stream", [siteId]);

/** Somebody wants a database of a hosted install to be read now, and the background work does it. One that waits already keeps its place in line. */
export async function askForRead(siteId: string, id: string): Promise<void> {
  const source = isUuid(id) ? await one<{ enabled: boolean }>("select enabled from frondsight.sources where site_id = $1 and id = $2", [siteId, id]) : undefined, site = source && await siteById(siteId, true);
  if (!site) throw new Error("This database was disconnected in the meantime.");
  if (!source.enabled) throw new Error("This database is paused. Resume it to have it read again.");
  const no = await refusal(site, "payments");
  if (no) throw new Error(no.text);
  await sql(`update frondsight.sources s set wanted_at = now() where s.site_id = $1 and s.id = $2 and not ${ASKED}`, [siteId, id]);
}
