import { endSearch } from "../search/connection.ts";
import { confirmPassword } from "../auth/password.ts";
import { REACHES, type Role } from "../auth/rights.ts";
import { ALONE_DAYS } from "../billing/plans.ts";
import { one, sql, tx } from "../core/db.ts";
import { forgetSite } from "../core/sites.ts";
import { invitationsFor, type Asked } from "./invitations.ts";
import { mustBeHosted } from "./links.ts";
import type { Later } from "./mails.ts";
import { afterGoing, goAway, holdMe, holdMine, ONLY_ADMIN, onlyAdmin, partingFrom, type Gone, type Parting } from "./people.ts";

/** One's own account on a hosted install: what it is in, what comes to it, and its end. */

export interface MyWorkspace { id: string; name: string; role: Role; /** In for every site. Otherwise for as many as `sites` says, which can be none. */ all: boolean; sites: number; /** They cannot leave, and not delete the account, before somebody else is an admin or the workspace is deleted. */ only_admin: boolean; /** What goes with them when they leave. */ parting: Parting }
export interface MyMessages { site_id: string; site: string; workspace: string }
export interface MyApp { id: string; name: string; redirect_uri: string; /** Null for one that reads every site they are in for, and `all` when that is every one there is. Empty for one whose site was taken from them. */ site: string | null; all: boolean; workspace: string; created_at: Date; last_used_at: Date | null }
export interface AccountPage {
  email: string; workspaces: MyWorkspace[]; invitations: Asked[];
  /** The sites that send alerts and weekly summaries to this address. */
  messages: MyMessages[];
  apps: MyApp[];
  /** Whoever is in no workspace is deleted after ALONE_DAYS. The day, once the background work has begun to count. */
  alone: { until: Date | null } | null;
}
export async function accountPage(memberId: string): Promise<AccountPage> {
  mustBeHosted();
  const me = await one<{ email: string; until: Date | null }>("select email, alone_since + $2::int * interval '1 day' as until from frondsight.members where id = $1", [memberId, ALONE_DAYS]);
  if (!me) throw new Error("Sign in again.");
  const [workspaces, invitations, messages, apps] = await Promise.all([
    sql<Omit<MyWorkspace, "parting">>(`select w.id, w.name, p.role, p.only_sites is null as "all", (select count(*) from frondsight.sites s where s.workspace_id = w.id and ${REACHES} and s.closed_at is null) as sites, ${ONLY_ADMIN} as only_admin from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = $1 and w.closed_at is null order by w.created_at, w.id`, [memberId]).then(all => Promise.all(all.map(async one => ({ ...one, parting: await partingFrom(memberId, one.id) })))),
    invitationsFor(me.email),
    sql<MyMessages>(`select s.id as site_id, s.name as site, w.name as workspace from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id where p.member_id = $1 and ${REACHES} and $2 = any(s.alert_emails) and w.closed_at is null and s.closed_at is null order by w.created_at, s.created_at, s.id`, [memberId, me.email]),
    sql<MyApp>(`select g.id, c.name, g.redirect_uri, case when g.site_id is null then null when ${REACHES} then s.name else '' end as site, p.only_sites is null as "all", w.name as workspace, g.created_at, g.last_used_at from frondsight.oauth_grants g join frondsight.oauth_clients c on c.id = g.client_id
      join frondsight.workspaces w on w.id = g.workspace_id join frondsight.workspace_members p on p.workspace_id = g.workspace_id and p.member_id = g.member_id left join frondsight.sites s on s.id = g.site_id where g.member_id = $1 and g.turn > 0 and g.refresh_expires_at > now() and w.closed_at is null and s.closed_at is null order by g.created_at desc, g.id`, [memberId]),
  ]);
  return { email: me.email, workspaces, invitations, messages, apps, alone: workspaces.length ? null : { until: me.until } };
}

/** Takes oneself off the alerts and weekly summaries of a site. It is no error when that is done already. */
export async function stopMessages(memberId: string, siteId: unknown): Promise<void> {
  mustBeHosted();
  // The account first, as with every change that needs the address. Another tab can be confirming a new one.
  const [site] = await tx(async db => (await db.query(`update frondsight.sites s set alert_emails = array_remove(alert_emails, $2) where id = $1 and $2 = any(alert_emails)
    and exists (select 1 from frondsight.workspace_members p where p.workspace_id = s.workspace_id and p.member_id = $3) returning id`, [String(siteId), await holdMe(db, memberId), memberId])).rows);
  if (site) forgetSite(site.id);
}

/**
 * Deletes the account and everything that holds its address, apart from what the terms name: who accepted an agreement, and
 * the hash that remembers a trial. Refused while a workspace would be left without an admin. Each workspace is left as `leave`
 * does it: the keys they made end, and the rest goes over to its owner.
 */
export async function deleteAccount(memberId: string, password: unknown, later: Later): Promise<void> {
  mustBeHosted();
  await confirmPassword(memberId, password);
  const gone = await tx(async db => {
    const { email, workspaces } = await holdMine(db, memberId), left = (await db.query(`select w.name from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = $1 and w.closed_at is null and ${ONLY_ADMIN} order by w.created_at, w.id`, [memberId])).rows;
    if (left.length) throw onlyAdmin(left.map(row => row.name));
    const gone: Gone[] = []; for (const id of workspaces) gone.push(await goAway(db, id, { id: memberId, email }));
    await db.query("delete from frondsight.mail_links where email = $1", [email]);
    await db.query("delete from frondsight.invitations where email = $1", [email]);
    // A backup that is put back later would bring the account back too.
    await db.query("insert into frondsight.removed (kind, id) values ('member', $1) on conflict (kind, id) do update set at = now()", [memberId]);
    await endSearch(db, { member: memberId });
    await db.query("delete from frondsight.members where id = $1", [memberId]);
    return gone;
  });
  afterGoing(gone, later);
}
