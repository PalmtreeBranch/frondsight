import { LeaveButton } from "@/components/account/leave";
import { AskAdmin } from "@/components/app/ask-admin";
import { Section, ui } from "@/components/app/ui";
import { openInvitations } from "@/lib/accounts/invitations.ts";
import { partingFrom, siteIn } from "@/lib/accounts/people.ts";
import { rosterOf } from "@/lib/accounts/roster.ts";
import { can, ROLES } from "@/lib/auth/roles.ts";
import { INVITE_DAYS } from "@/lib/billing/plans.ts";
import { date, several } from "@/lib/format.ts";
import { text } from "@/lib/page.ts";
import { lockedText } from "@/lib/workspace/standing.ts";
import { InviteForm, OpenInvitations } from "./people-invite";
import { PeopleList } from "./people-list";
import type { TabProps } from "./tab.ts";

/** Who is in a workspace, and who was asked to come. That is for its admins, so for anybody else it is not even read. */
export async function PeopleSection({ workspace: { id, name }, member, standing, query }: TabProps) {
  const parting = await partingFrom(member.id, id);
  if (!can(member.role, "people")) return <Section title="People"><div className={ui.group}><div className={ui.item}>
    <div className={ui.itemText}><strong>Your role: {ROLES[member.role].label}</strong><span className={ui.hint}>{ROLES[member.role].hint} Only an admin sees who else is in this workspace, and can change that. <AskAdmin workspace={id} /></span></div><LeaveButton id={id} name={name} parting={parting} />
  </div></div></Section>;

  const [roster, invitations] = await Promise.all([rosterOf(id, true), openInvitations(id)]), first = roster.sites.find(site => site.id === text(query.invite))?.id, opens = text(query.opens);
  const form = standing.reports ? <InviteForm key={first ?? ""} workspace={{ id }} sites={roster.sites} first={first} opens={opens && siteIn(opens) === first ? opens : undefined} /> : <p className={ui.card}>Nobody can be invited right now. {lockedText(standing)}</p>;
  return <>
    <Section title="People" hint="Everybody sees all sites, or only those that you choose for them."><PeopleList workspace={{ id, name }} me={member.id} roster={roster} editable parting={parting} /></Section>
    <Section id="invite" title="Invite somebody" hint={standing.reports && `They get a mail with a link that works for ${several(INVITE_DAYS, "day")}.`}>{form}</Section>
    {invitations.length > 0 && <Section title="Open invitations" hint="To change one, invite the same address again. The newer mail counts."><OpenInvitations workspace={{ id }} again={standing.reports} invitations={invitations.map(({ id, email, role, sites, opens, by, expires_at }) => ({ id, email, role, sites, opens, by, until: date(expires_at, "UTC") }))} /></Section>}
  </>;
}
