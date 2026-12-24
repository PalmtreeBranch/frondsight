import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AskAdmin } from "@/components/app/ask-admin";
import { QueryTabs } from "@/components/app/controls";
import { Frame } from "@/components/app/frame";
import { LinkButton } from "@/components/app/link-button";
import { Mailto } from "@/components/app/mailto";
import { Notice } from "@/components/app/notice";
import { PlanBanner } from "@/components/app/plan-banner";
import { Page, ui } from "@/components/app/ui";
import { KeysSection } from "@/components/settings/api";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { DataSection } from "@/components/workspace/data";
import { PeopleSection } from "@/components/workspace/people";
import { PlanSection } from "@/components/workspace/plan";
import { RenameWorkspace } from "@/components/workspace/rename";
import { SomeSites } from "@/components/workspace/some-sites";
import type { TabProps } from "@/components/workspace/tab.ts";
import { partingFrom } from "@/lib/accounts/people.ts";
import { mayAddSite, sitesFor, workspaceFor } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { refreshForPage } from "@/lib/billing/billing.ts";
import { hosted } from "@/lib/core/env.ts";
import { supportEmail } from "@/lib/operator.ts";
import { text, type Search } from "@/lib/page.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
/** An install of one's own has no such page, and does not use the word in the title of one that is not there either. */
export const generateMetadata = (): Metadata => (hosted() ? { title: "Workspace" } : {});
const TABS = [{ value: "plan", label: "Plan", show: PlanSection }, { value: "people", label: "People", show: PeopleSection }, { value: "keys", label: "Keys and apps", show: KeysSection }, { value: "data", label: "Data", show: DataSection }];

/** What belongs to a workspace and to none of its sites. It also opens while the workspace is locked, because the way out of that is here. */
export default async function WorkspacePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
  if (!hosted()) notFound();
  const [{ id }, query, person] = await Promise.all([params, searchParams, requireMember()]);
  const { workspace, role, all } = (await workspaceFor(person.id, id)) ?? notFound(), member = { ...person, role, all }, adds = mayAddSite(member), runs = can(role, "plan"), support = supportEmail();
  await refreshForPage(workspace.id, query.from);
  const [now, sites] = await Promise.all([standing(workspace.id, true), sitesFor(person.id)]), theirs = sites.filter(site => site.workspace_id === workspace.id), empty = now.reports && !theirs.length;
  if (!all) return <Frame member={person} workspace={workspace.id}><SomeSites workspace={{ id: workspace.id, name: workspace.name }} role={role} sites={theirs.map(({ id, name, hostnames }) => ({ id, name, hostnames }))} open={now.reports} parting={await partingFrom(person.id, workspace.id)} /></Frame>;
  // Taking data along and deleting it is for those who run the workspace.
  const tabs = TABS.filter(item => runs || item.value !== "data"), tab = tabs.find(item => item.value === text(query.tab)) ?? tabs[0], props: TabProps = { workspace, member, standing: now, query };
  return <Frame member={person} workspace={workspace.id}>
    <div className={ui.notices}>
      {/* The tab says all of it in full, and the button would lead to where the reader is. */}
      {tab.value !== "plan" && <PlanBanner workspace={workspace} standing={now} role={role} />}
      {empty && (adds ? <Notice title="Add your first site" action={<LinkButton href={`/new?workspace=${workspace.id}`}>Add a site</LinkButton>}>A site is one product. Its reports begin with the first visit.</Notice>
        : <Notice title="There is no site here yet">An editor or an admin has to add the first one. <AskAdmin workspace={workspace.id} /></Notice>)}
    </div>
    <Page narrow title={workspace.name} actions={runs && <RenameWorkspace id={workspace.id} name={workspace.name} />}
      lead={<span className={ui.row} style={{ gap: 4, flexWrap: "nowrap" }}><span>Id</span><span className={ui.code}>{workspace.id}</span><CopyButton value={workspace.id} label="Copy the id" iconOnly variant="plain" /></span>}>
      <div className={ui.tableScroll}><QueryTabs name="tab" label="Section" fallback={tabs[0].value} value={tab.value} options={tabs.map(({ value, label }) => ({ value, label }))} /></div>
      <tab.show {...props} />
      {support && <p className={ui.hint}>Something does not work, or you cannot find it? Write to <Mailto address={support} />, and add the id of this workspace.</p>}
    </Page>
  </Frame>;
}
