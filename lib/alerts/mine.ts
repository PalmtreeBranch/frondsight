import { sql } from "../core/db.ts";
import { setStop, STOPPABLE, stopOf, stoppedAt, type StopKind } from "./stops.ts";

/** What one person gets from us, seen from their side: which sites write to them, and what of it they do not want. */

/** Those of the sites that somebody may see at this moment, in the order they are given. A text with a zero byte is no site, and Postgres takes none. */
export const stillMine = async (memberId: string, sites: unknown[]): Promise<string[]> => (await sql<{ id: string }>(`select s.id from frondsight.workspace_members p join frondsight.sites s on s.workspace_id = p.workspace_id join frondsight.workspaces w on w.id = s.workspace_id
  where p.member_id = $1 and s.id = any($2) and s.closed_at is null and w.closed_at is null and (p.only_sites is null or s.id = any (p.only_sites)) order by array_position($2, s.id)`, [memberId, sites.filter(id => typeof id === "string" && !id.includes("\0"))])).map(row => row.id);

export interface MyMail { id: string; name: string; workspace: string; /** What this site sends to them, and what of it they stopped. */ kinds: { kind: StopKind; stopped: boolean }[] }
/** The sites whose messages go to somebody by mail: those that have them on the list, and those where an alert names them. */
export async function mailsTo({ id, email }: { id: string; email: string }): Promise<MyMail[]> {
  const sites = await sql<{ id: string; name: string; workspace: string; listed: boolean; named: boolean; weekly_summary: boolean; monthly_summary: boolean }>(`select * from (select s.id, s.name, w.name as workspace, s.weekly_summary, s.monthly_summary, w.created_at as "first", s.created_at as "then",
      exists (select 1 from unnest(s.alert_emails) address where lower(address) = lower($2)) as listed, exists (select 1 from frondsight.alert_rules r where r.site_id = s.id and r.enabled and r.to_whom -> 'members' ? $3) as named
    from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id where p.member_id = $1 and s.closed_at is null and w.closed_at is null and (p.only_sites is null or s.id = any (p.only_sites))) x
    where listed or named order by "first", "then", id`, [id, email, id]);
  const stopped = await stoppedAt(email, sites.map(site => site.id));
  return sites.map(({ id, name, workspace, listed, weekly_summary, monthly_summary }) => ({ id, name, workspace, kinds: (["alerts", ...(listed && weekly_summary ? ["weekly"] : []), ...(listed && monthly_summary ? ["monthly"] : [])] as StopKind[]).map(kind => ({ kind, stopped: stopped[id].includes(kind) })) }));
}
/** Stops one kind of mail about a site for whoever is signed in, or lets it come again. Nobody else notices anything but that it says so beside the address. */
export async function wantMail({ id, email }: { id: string; email: string }, siteId: unknown, kind: unknown, wanted: boolean): Promise<void> {
  if (typeof siteId !== "string" || typeof kind !== "string" || !Object.hasOwn(STOPPABLE, kind) || !(await stillMine(id, [siteId])).length) throw new Error("This site is not on your list any more. Reload the page.");
  await setStop(stopOf(siteId, kind as StopKind, email), !wanted);
}
