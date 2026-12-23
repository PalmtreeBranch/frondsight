import { domainToUnicode } from "node:url";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app/shell";
import { siteFor, sitesFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { plural } from "@/lib/core/sites.ts";

export const dynamic = "force-dynamic";
export default async function SiteLayout({ children, params }: { children: ReactNode; params: Promise<{ site: string }> }) {
  const [{ site: id }, member] = await Promise.all([params, requireMember()]);
  const { site, role } = (await siteFor(member.id, id, true)) ?? notFound(), sites = await sitesFor(member.id);
  return <AppShell siteId={site.id} email={member.email} role={role} nouns={plural(site.account_noun)} sites={sites.map(item => ({ id: item.id, name: item.name, detail: item.hostnames[0] && domainToUnicode(item.hostnames[0]) }))}>{children}</AppShell>;
}
