import { domainToUnicode } from "node:url";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { GapNotice } from "@/components/app/gap-notice";
import { PlanBanner } from "@/components/app/plan-banner";
import { AppShell } from "@/components/app/shell";
import { ThisDevice } from "@/components/app/this-device";
import { ui } from "@/components/app/ui";
import { siteFor, sitesFor, workspaceFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural } from "@/lib/core/sites.ts";
import { pushKey } from "@/lib/push/send.ts";
import { refusedDays } from "@/lib/usage/meter.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const dynamic = "force-dynamic";
export default async function SiteLayout({ children, params }: { children: ReactNode; params: Promise<{ site: string }> }) {
  const [{ site: id }, member] = await Promise.all([params, requireMember()]);
  const { site, role } = (await siteFor(member.id, id, true)) ?? notFound(), all = await sitesFor(member.id);
  // The sites of one workspace stand next to each other, with paired product_group sites grouped marketing-first.
  const orderOf = (s: { surface: string }) => (s.surface === "marketing" ? 0 : s.surface === "product" ? 1 : 2);
  const places = [...new Set(all.map(item => item.workspace_id))];
  const sites = places.flatMap(place => {
    const inside = all.filter(item => item.workspace_id === place);
    const seen = new Set<string>();
    const ordered: typeof inside = [];
    for (const item of inside) {
      if (seen.has(item.id)) continue;
      if (item.product_group) {
        const group = inside.filter(other => other.product_group === item.product_group).sort((a, b) => orderOf(a) - orderOf(b));
        for (const memberSite of group) { seen.add(memberSite.id); ordered.push(memberSite); }
      } else {
        seen.add(item.id);
        ordered.push(item);
      }
    }
    return ordered;
  });
  const shell = {
    siteId: site.id, email: member.email, role, nouns: plural(site.account_noun), bots: !botSettings(site).hidden,
    sites: sites.map(item => ({
      id: item.id,
      workspaceId: item.workspace_id,
      name: item.name,
      surface: item.surface,
      productGroup: item.product_group,
      detail: [places.length > 1 && item.workspace, item.hostnames[0] && domainToUnicode(item.hostnames[0])].filter(Boolean).join(" · ") || undefined,
    })),
  };
  const device = <ThisDevice pushKey={pushKey()} person={member.id} sites={sites.map(item => item.id)} />;
  if (!hosted()) return <AppShell {...shell}>{device}{children}</AppShell>;
  const { workspace } = (await workspaceFor(member.id, site.workspace_id)) ?? notFound(), [now, days] = await Promise.all([standing(workspace.id), refusedDays(workspace.id)]);
  return <AppShell {...shell} place={{ id: workspace.id, name: workspace.name, locked: !now.reports }}>
    {device}<div className={ui.notices}><PlanBanner workspace={workspace} standing={now} role={role} /><GapNotice days={days} timezone={site.timezone} /></div>
    {children}
  </AppShell>;
}
