import { sql } from "../core/db.ts";
import { target } from "./name.ts";

/**
 * What Caddy asks before it gets a certificate: whether a name is one of our customers'. It asks for every connection with a
 * name that it does not hold, also for those of strangers who point any name at us, and it waits meanwhile. So the answer
 * comes from memory. Pages and routes each have a copy of this file, so the memory is kept outside.
 */
interface Memory { names: Set<string>; /** When it was read. Null when something changed since. */ at: number | null; changes: number; reading?: Promise<void> }
const holder = globalThis as unknown as { __frondsightAllowed?: Memory };
const memory = () => (holder.__frondsightAllowed ??= { names: new Set(), at: null, changes: 0 });

/**
 * For so many seconds after a name was let through, Caddy may begin to get its certificate. What has begun goes on without
 * asking again, for three minutes at most. When this is longer than that, one that failed begins anew each time that somebody
 * connects, and the authority wants no more than five that fail in an hour.
 */
export const OPEN = 90;
/** Only names that have a certificate, or that were let through just now (certificate.ts). So names that somebody made up get none, and neither does one that failed before its time. */
const ALLOWED = `select n.name from frondsight.site_names n join frondsight.sites s on s.id = n.site_id join frondsight.workspaces w on w.id = s.workspace_id
  where n.gone_at is null and n.state <> 'waiting' and n.good_until > now() and s.closed_at is null and w.closed_at is null and w.suspended_at is null
    and (n.certificate_until > now() or n.asked_at > now() - interval '${OPEN} seconds' and n.waits is null)`;

async function read(known: Memory): Promise<void> {
  const { changes } = known;
  known.reading ??= sql<{ name: string }>(ALLOWED).then(rows => { known.names = new Set(rows.map(row => row.name)); })
    // Without a database the names from before go on, and a new one has to wait.
    .catch(error => console.error("[frondsight] could not read the names of customers:", error instanceof Error ? error.message : error))
    .finally(() => { known.at = known.changes === changes ? Date.now() : null; known.reading = undefined; });
  await known.reading;
}

/** Whether Caddy may get or renew a certificate for this name. What is known holds for ten seconds. A name that is not known may have been let through by another process just now, so that holds for two. */
export async function isAllowed(name: string): Promise<boolean> {
  if (!name || name.length > 253 || !target()) return false;
  const known = memory();
  // Twice, when something changed while it was being read.
  for (let times = 0; times < 2 && (known.at === null || Date.now() - known.at > (known.names.has(name) ? 10_000 : 2_000)); times++) await read(known);
  return known.names.has(name);
}
/** After a change, so that this process knows it at once. Others know it a few seconds later. */
export function forgetAllowed(): void { const known = memory(); known.at = null; known.changes++; }
