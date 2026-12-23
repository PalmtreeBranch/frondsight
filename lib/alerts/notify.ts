import { isUuid, sql, type Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";

export interface Reader { id: string; email: string; /** Gets the alerts and summaries of the site by mail. */ on: boolean }
/** Whoever may open a site, for a form to tick. With many customers nobody else can be on the list, or a site could write to strangers in our name. */
export const readers = (site: Pick<Site, "id" | "workspace_id" | "alert_emails">) => sql<Reader>(`select m.id, m.email, m.email = any($3::text[]) as "on" from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id
  where p.workspace_id = $1 and (p.only_sites is null or $2 = any (p.only_sites)) order by p.created_at, m.email`, [site.workspace_id, site.id, site.alert_emails]);
/**
 * The addresses behind the ticks, for the transaction that stores them with the site. Whoever may not open the site is left
 * out. It holds the workspace, as leaving does, so nobody who goes at this very moment stays on the list.
 */
export async function chosenReaders(db: Queryable, site: Pick<Site, "id" | "workspace_id">, ids: unknown[]): Promise<string[]> {
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [site.workspace_id]);
  const chosen = await db.query("select m.email from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = any($3::uuid[]) and (p.only_sites is null or $2 = any (p.only_sites)) order by p.created_at, m.email", [site.workspace_id, site.id, ids.filter(isUuid)]);
  return chosen.rows.map(row => row.email);
}
