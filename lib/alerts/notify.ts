import { readersOf } from "../auth/rights.ts";
import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";

export interface Reader { id: string; email: string; /** Gets the alerts and summaries of the site by mail. */ on: boolean }
/** Whoever may open a site, for a form to tick. With many customers nobody else can be on the list, or a site could write to strangers in our name. */
export const readers = async (site: Pick<Site, "id" | "alert_emails">): Promise<Reader[]> => (await readersOf(site.id)).map(reader => ({ ...reader, on: site.alert_emails.includes(reader.email) }));
/**
 * The addresses behind the ticks, for the transaction that stores them with the site. Whoever may not open the site is left
 * out. It holds the workspace, as leaving does, so nobody who goes at this very moment stays on the list.
 */
export async function chosenReaders(db: Queryable, site: Pick<Site, "id" | "workspace_id">, ids: unknown[]): Promise<string[]> {
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [site.workspace_id]);
  const chosen = new Set(ids.map(id => String(id).toLowerCase()));
  return (await readersOf(site.id, db)).filter(({ id }) => chosen.has(id)).map(({ email }) => email);
}
