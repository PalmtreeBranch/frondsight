import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { AddressForm } from "@/components/account/address";
import { DeleteAccount } from "@/components/account/delete-account";
import { Invitations } from "@/components/account/invitations";
import { LeaveButton } from "@/components/account/leave";
import { Mails } from "@/components/account/mails";
import { mySites, ORDERED } from "@/components/account/my-sites.ts";
import { MySites } from "@/components/account/sites";
import { SignInWays } from "@/components/account/ways";
import { invited } from "@/components/account/words.ts";
import { ConnectedApps } from "@/components/app/connected-apps";
import { Frame } from "@/components/app/frame";
import { LinkButton } from "@/components/app/link-button";
import { Notice } from "@/components/app/notice";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { Devices } from "@/components/settings/devices";
import { accountPage, type MyApp } from "@/lib/accounts/account.ts";
import { mustReach, waysOf, whyStay } from "@/lib/accounts/ways.ts";
import { googleReady, googleSaid } from "@/lib/auth/google.ts";
import { calledApp, receiver } from "@/lib/auth/oauth.ts";
import { sitesFor, workspacesFor, type SiteEntry } from "@/lib/auth/rights.ts";
import { can, ROLES } from "@/lib/auth/roles.ts";
import { requireMember, type Member } from "@/lib/auth/session.ts";
import { ALONE_DAYS } from "@/lib/billing/plans.ts";
import { hosted } from "@/lib/core/env.ts";
import { ago, date, several } from "@/lib/format.ts";
import { text, type Search } from "@/lib/page.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your account" };
/**
 * What belongs to a person and to no workspace. Everything that we send them, and everything that acts in their name, can be
 * ended here. On an install of one's own an admin adds people and takes them out again, so there nobody changes their address.
 */
export default async function Account({ searchParams }: { searchParams: Search }) {
  const member = await requireMember(), sites = await sitesFor(member.id), google = text((await searchParams).google), said = google === "joined" ? "Your Google account signs you in here from now on." : googleSaid(google);
  const told = said && <Notice tone={google === "joined" ? "success" : "warning"} title={said} />;
  return hosted() ? <Hosted member={member} sites={sites} told={told} /> : <Frame member={member}>
    {told && <div className={ui.notices}>{told}</div>}
    <Page narrow title="Your account" lead={member.email}>
      <Ways member={member} />
      <Sites sites={sites} several={false} />
      <Mails member={member} />
      <Devices member={member} runs={(await workspacesFor(member.id)).some(({ role }) => can(role, "share"))} />
    </Page>
  </Frame>;
}

async function Ways({ member }: { member: Member }) {
  const ways = await waysOf(member.id), offers = googleReady();
  return <Section title="How you sign in" hint={ways.link || offers ? "Each of these gets you in by itself." : undefined}>
    <SignInWays google={ways.google ? date(ways.google, "UTC") : undefined} offers={offers} byMail={ways.link} reach={mustReach(ways, "password")} stay={{ password: whyStay(ways, "password"), google: whyStay(ways, "google") }} />
  </Section>;
}
const Sites = ({ sites, several }: { sites: SiteEntry[]; /** They stand in more than one workspace. */ several: boolean }) => (sites.length > 0 ? <Section id="sites" title="Your sites" hint={sites.length > 1 ? ORDERED : undefined} action={sites.length > 1 && <LinkButton href="/sites" variant="secondary">All sites</LinkButton>}><MySites sites={mySites(sites, several)} /></Section> : null);

async function Hosted({ member, sites, told }: { member: Member; sites: SiteEntry[]; told: React.ReactNode }) {
  const { email, workspaces, invitations, apps, alone } = await accountPage(member.id), stuck = workspaces.filter(workspace => workspace.only_admin), now = Date.now();
  return <Frame member={member}>
    <div className={ui.notices}>{told}{alone && <Notice tone="warning" title="You are in no workspace at the moment" action={<LinkButton href="/workspace/new">New workspace</LinkButton>}>If that stays so, your account is deleted {alone.until ? `on ${date(alone.until, "UTC")}` : `after ${several(ALONE_DAYS, "day")}`}. Make a workspace of your own, or ask somebody to invite you.</Notice>}</div>
    <Page narrow title="Your account" lead={email}>
      {invitations.length > 0 && <Section title="Open invitations"><Invitations invitations={invitations.map(invited)} /></Section>}
      <Section title="Email address" hint="You sign in with it, and our mails go there."><AddressForm /></Section>
      <Ways member={member} />
      <Section title="Workspaces" action={!alone && <LinkButton href="/workspace/new" variant="secondary">New workspace</LinkButton>}>{workspaces.length ? <div className={ui.group}>{workspaces.map(({ id, name, role, all, sites, only_admin, parting }) => <div key={id} className={ui.item}>
        <div className={ui.itemText}><Link className={ui.rowLink} href={`/workspace/${id}`}>{name}</Link><span className={ui.hint}>{only_admin ? "You are the only admin. To leave, make somebody else an admin first, or delete the workspace." : all ? ROLES[role].label : `${ROLES[role].label}, ${sites ? `for ${several(sites, "site")}` : "no site left"}`}</span></div>
        {only_admin ? <LinkButton href={`/workspace/${id}?tab=people`} variant="secondary">People</LinkButton> : <LeaveButton id={id} name={name} parting={parting} />}
      </div>)}</div> : <p className={ui.muted}>You are in no workspace.</p>}</Section>
      <Sites sites={sites} several={workspaces.length > 1} />
      <Mails member={member} />
      <Devices member={member} runs={false} />
      <Section title="Connected apps" hint="They read reports in your name.">{apps.length ? <ConnectedApps apps={apps.map(app => appRow(app, now))} /> : <p className={ui.muted}>No app is connected.</p>}</Section>
      <Section title="Delete your account"><div className={cx(ui.card, ui.form)}>
        <p>Your account goes at once, together with your address and your place in every workspace. Keys that you made end with it. Links and addresses for messages that you added go over to the owner of each workspace. If you accepted the terms for a workspace, that agreement keeps your address.</p>
        {stuck.length ? <p>You are the only admin of {stuck.map(({ id, name }, i) => <Fragment key={id}>{i > 0 && (i === stuck.length - 1 ? " and " : ", ")}<Link className={ui.link} href={`/workspace/${id}?tab=people`}>{name}</Link></Fragment>)}. Make somebody else an admin there first, or delete the workspace.</p> : <div><DeleteAccount email={email} from={workspaces.map(({ name, parting }) => ({ name, parting }))} /></div>}
      </div></Section>
    </Page>
  </Frame>;
}

/** Whoever gets the answers is named by the address they go to. What an app calls itself proves nothing. */
function appRow({ id, name, redirect_uri, site, all, workspace, last_used_at }: MyApp, now: number) {
  const { host, local } = receiver(redirect_uri), reads = site === "" ? `Reads nothing, because you are no longer in for its site in ${workspace}` : `Reads ${site === null ? `${all ? "every site" : "your sites"} of ${workspace}` : `${site} in ${workspace}`}`;
  return { id, title: calledApp(name, redirect_uri), detail: `${reads}. Last used: ${ago(last_used_at, now).toLowerCase()}.${!local && name && name !== host ? ` Calls itself “${name}”.` : ""}` };
}
