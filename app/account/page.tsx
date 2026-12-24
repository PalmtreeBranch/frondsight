import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { AddressForm } from "@/components/account/address";
import { DeleteAccount } from "@/components/account/delete-account";
import { Invitations } from "@/components/account/invitations";
import { LeaveButton } from "@/components/account/leave";
import { Mails } from "@/components/account/mails";
import { mySites, ORDERED } from "@/components/account/my-sites.ts";
import { MySites } from "@/components/account/sites";
import { invited } from "@/components/account/words.ts";
import { ConnectedApps } from "@/components/app/connected-apps";
import { Frame } from "@/components/app/frame";
import { LinkButton } from "@/components/app/link-button";
import { Notice } from "@/components/app/notice";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { Devices } from "@/components/settings/devices";
import { appRow, keyPlace, keyRows, siteChoice } from "@/components/settings/key-rows.ts";
import { Keys } from "@/components/settings/keys";
import { PasswordForm } from "@/components/settings/password";
import { accountPage, type MyWorkspace } from "@/lib/accounts/account.ts";
import { listApps } from "@/lib/auth/oauth.ts";
import { sitesFor } from "@/lib/auth/rights.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { ALONE_DAYS } from "@/lib/billing/plans.ts";
import { hosted } from "@/lib/core/env.ts";
import { date, several } from "@/lib/format.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Metadata => (hosted() ? { title: "Your account" } : {});
/** What belongs to a person and to no workspace. Everything that we send them, and everything that acts in their name, can be ended here. */
export default async function Account() {
  if (!hosted()) notFound();
  const member = await requireMember(), [{ email, workspaces, invitations, alone }, sites] = await Promise.all([accountPage(member.id), sitesFor(member.id)]), stuck = workspaces.filter(workspace => workspace.only_admin);
  return <Frame member={member}>
    <div className={ui.notices}>{alone && <Notice tone="warning" title="You are in no workspace at the moment" action={<LinkButton href="/workspace/new">New workspace</LinkButton>}>If that stays so, your account is deleted {alone.until ? `on ${date(alone.until, "UTC")}` : `after ${several(ALONE_DAYS, "day")}`}. Make a workspace of your own, or ask somebody to invite you.</Notice>}</div>
    <Page narrow title="Your account" lead={email}>
      {invitations.length > 0 && <Section title="Open invitations"><Invitations invitations={invitations.map(invited)} /></Section>}
      <Section title="Email address" hint="You sign in with it, and our mails go there."><AddressForm email={email} /></Section>
      <Section title="Password" hint={<>You do not know the one you have now? <Link className={ui.link} href="/forgot">Get a link by email</Link></>}><PasswordForm email={email} /></Section>
      <Section title="Workspaces" action={!alone && <LinkButton href="/workspace/new" variant="secondary">New workspace</LinkButton>}>{workspaces.length ? <div className={ui.group}>{workspaces.map(({ id, name, role, all, sites, only_admin, parting }) => <div key={id} className={ui.item}>
        <div className={ui.itemText}><Link className={ui.rowLink} href={`/workspace/${id}`}>{name}</Link><span className={ui.hint}>{only_admin ? "You are the only admin. To leave, make somebody else an admin first, or delete the workspace." : all ? ROLES[role].label : `${ROLES[role].label}, ${sites ? `for ${several(sites, "site")}` : "no site left"}`}</span></div>
        {only_admin ? <LinkButton href={`/workspace/${id}?tab=people`} variant="secondary">People</LinkButton> : <LeaveButton id={id} name={name} parting={parting} />}
      </div>)}</div> : <p className={ui.muted}>You are in no workspace.</p>}</Section>
      {sites.length > 0 && <Section id="sites" title="Your sites" hint={sites.length > 1 ? ORDERED : undefined} action={sites.length > 1 && <LinkButton href="/sites" variant="secondary">All sites</LinkButton>}><MySites sites={mySites(sites, workspaces.length > 1)} /></Section>}
      <Mails member={member} />
      <Devices member={member} runs={false} />
      <Mine memberId={member.id} workspaces={workspaces} />
      <Section title="Delete your account"><div className={cx(ui.card, ui.form)}>
        <p>Your account goes at once, together with your address and your place in every workspace. Keys that you made end with it. Links and addresses for messages that you added go over to the owner of each workspace. If you accepted the terms for a workspace, that agreement keeps your address.</p>
        {stuck.length ? <p>You are the only admin of {stuck.map(({ id, name }, i) => <Fragment key={id}>{i > 0 && (i === stuck.length - 1 ? " and " : ", ")}<Link className={ui.link} href={`/workspace/${id}?tab=people`}>{name}</Link></Fragment>)}. Make somebody else an admin there first, or delete the workspace.</p> : <div><DeleteAccount email={email} from={workspaces.map(({ name, parting }) => ({ name, parting }))} /></div>}
      </div></Section>
    </Page>
  </Frame>;
}

/** Somebody's own keys and apps in every workspace that they are in. */
async function Mine({ memberId, workspaces }: { memberId: string; workspaces: MyWorkspace[] }) {
  const [apps, sites, origin] = await Promise.all([listApps({ member: memberId }), sitesFor(memberId), requestOrigin()]), now = Date.now(), more = workspaces.length > 1;
  const keys = await Promise.all(workspaces.map(async ({ id, name, role, all }) => { const place = await keyPlace({ id: memberId, role, all }, id, origin); return { id, name, place, rows: (await keyRows({ id: memberId, role, all }, place)).filter(row => row.mine) }; })), used = keys.filter(({ rows }) => rows.length);
  return <>
    <Section title="Connected apps" hint="They act in your name, and do what you ticked for them.">{apps.length ? <ConnectedApps apps={apps.map(app => { const at = workspaces.find(({ id }) => id === app.workspace_id); return appRow(app, memberId, sites.filter(site => site.workspace_id === app.workspace_id).map(siteChoice), !!at?.all, now, more ? at?.name : undefined); })} /> : <p className={ui.muted}>No app is connected.</p>}</Section>
    <Section title="Your keys" hint="You make one in the settings of a site, under API and assistants.">{used.length ? used.map(({ id, name, place, rows }) => <div key={id} className={ui.stack}>{more && <h3>{name}</h3>}<Keys rows={rows} place={place} /></div>) : <p className={ui.muted}>You have made no key.</p>}</Section>
  </>;
}
