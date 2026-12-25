import { domainToUnicode } from "node:url";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DemoFrame } from "@/components/app/demo-frame";
import { EventTitles } from "@/components/app/event-titles";
import { GapNotice } from "@/components/app/gap-notice";
import { PlanBanner } from "@/components/app/plan-banner";
import { AppShell } from "@/components/app/shell";
import { ThisDevice } from "@/components/app/this-device";
import { ui } from "@/components/app/ui";
import { ViewProvider } from "@/components/app/use-view";
import { linkReady } from "@/lib/accounts/signin.ts";
import { mayAddSite, siteFor, sitesFor, workspaceFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural } from "@/lib/core/sites.ts";
import { isOpenDemo } from "@/lib/demo/open.ts";
import { titles } from "@/lib/event-names.ts";
import { viewFor } from "@/lib/page.ts";
import { pushKey } from "@/lib/push/send.ts";
import { refusedDays } from "@/lib/usage/meter.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
export default async function SiteLayout({ children, params }: { children: ReactNode; params: Promise<{ site: string }> }) {
  const { site: id } = await params;
  if (isOpenDemo(id)) return <DemoFrame>{children}</DemoFrame>;
  const member = await requireMember();
  const { site, role, all } = (await siteFor(member.id, id, true)) ?? notFound(), [theirs, view, called] = await Promise.all([sitesFor(member.id), viewFor(member.id, id), titles(site.id)]);
  // The sites of one workspace stand next to each other, whatever order somebody gave them.
  const places = [...new Set(theirs.map(item => item.workspace_id))], sites = places.flatMap(place => theirs.filter(item => item.workspace_id === place));
  const shell = {
    siteId: site.id, email: member.email, password: member.password, mail: linkReady(), role, adds: mayAddSite({ role, all }), nouns: plural(site.account_noun), bots: !botSettings(site).hidden,
    sites: sites.map(item => ({ id: item.id, name: item.name, icon: item.icon, hosts: item.hostnames.map(domainToUnicode), place: places.length > 1 ? { id: item.workspace_id, name: item.workspace } : undefined })),
  };
  const device = <ThisDevice pushKey={pushKey()} person={member.id} sites={sites.map(item => item.id)} />;
  if (!hosted()) return <ViewProvider siteId={site.id} view={view}><EventTitles titles={called}><AppShell {...shell}>{device}{children}</AppShell></EventTitles></ViewProvider>;
  const { workspace } = (await workspaceFor(member.id, site.workspace_id)) ?? notFound(), [now, days] = await Promise.all([standing(workspace.id), refusedDays(workspace.id)]);
  return <ViewProvider siteId={site.id} view={view}><EventTitles titles={called}><AppShell {...shell} place={{ id: workspace.id, name: workspace.name, locked: !now.reports }}>
    {device}<div className={ui.notices}>{all && <PlanBanner workspace={workspace} standing={now} role={role} />}<GapNotice days={days.map(({ day, others, ...much }) => ({ day, others, ...(others ? { refused: 0, slowed: 0 } : much) }))} timezone={site.timezone} /></div>
    {children}
  </AppShell></EventTitles></ViewProvider>;
}
