import { LeaveButton } from "@/components/account/leave";
import { AskAdmin } from "@/components/app/ask-admin";
import { Section, ui } from "@/components/app/ui";
import { openInvitations } from "@/lib/accounts/invitations.ts";
import { keysOf, peopleOf } from "@/lib/accounts/people.ts";
import { can, ROLES } from "@/lib/auth/roles.ts";
import { INVITE_DAYS } from "@/lib/billing/plans.ts";
import { sql } from "@/lib/core/db.ts";
import { date, several } from "@/lib/format.ts";
import { hooksOf } from "@/lib/hooks/hooks.ts";
import { lockedText } from "@/lib/workspace/standing.ts";
import { InviteForm, OpenInvitations, PeopleList } from "./people-list";
import type { TabProps } from "./tab.ts";

/** Who is in a workspace, and who was asked to come. That is for its admins, so for anybody else it is not even read. */
export async function PeopleSection({ workspace: { id, name }, member, standing }: TabProps) {
  if (!can(member.role, "people")) return <Section title="People"><div className={ui.group}><div className={ui.item}>
    <div className={ui.itemText}><strong>Your role: {ROLES[member.role].label}</strong><span className={ui.hint}>{ROLES[member.role].hint} Only an admin sees who else is in this workspace, and can change that. <AskAdmin workspace={id} /></span></div><LeaveButton id={id} name={name} />
  </div></div></Section>;

  const [people, keys, hooks, invitations, slack] = await Promise.all([peopleOf(id), keysOf(id), hooksOf(id), openInvitations(id), sql<{ id: string; name: string }>("select id, name from frondsight.sites where workspace_id = $1 and closed_at is null and slack_webhook_enc is not null order by created_at, id", [id])]);
  const day = (at: Date) => date(at, "UTC"), made = (person: string) => keys.filter(key => key.made_by === person).map(key => ({ id: key.id, name: key.name, site: key.site, href: `/${key.site_id}/settings?tab=${key.kind === "read" ? "claude" : "install"}` }));
  const added = (person: string) => hooks.filter(hook => hook.made_by === person).map(hook => ({ id: hook.id, name: hook.name, site: hook.site, href: `/${hook.site_id}/settings?tab=notifications` }));
  return <>
    <Section title="People" hint="An admin can change everything. A viewer can read every report."><PeopleList workspace={{ id, name }} me={member.id} people={people.map(person => ({ id: person.id, email: person.email, role: person.role, since: day(person.since), keys: made(person.id), addresses: added(person.id) }))} slack={slack} /></Section>
    <Section title="Invite somebody" hint={standing.reports && `They get a mail with a link that works for ${several(INVITE_DAYS, "day")}.`}>{standing.reports ? <InviteForm workspace={{ id, name }} /> : <p className={ui.card}>Nobody can be invited right now. {lockedText(standing)}</p>}</Section>
    {invitations.length > 0 && <Section title="Open invitations" hint="To change a role, invite the same address again."><OpenInvitations workspace={{ id, name }} again={standing.reports} invitations={invitations.map(({ id, email, role, by, expires_at }) => ({ id, email, role, by, until: day(expires_at) }))} /></Section>}
  </>;
}
