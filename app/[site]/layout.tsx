import { domainToUnicode } from "node:url";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app/shell";
import { requireMember } from "@/lib/auth/session.ts";
import { listSites, plural } from "@/lib/core/sites.ts";

export const dynamic = "force-dynamic";
export default async function SiteLayout({ children, params }: { children: ReactNode; params: Promise<{ site: string }> }) {
  const [{ site: id }, member] = await Promise.all([params, requireMember()]);
  const sites = await listSites(), site = sites.find(item => item.id === id);
  if (!site) notFound();
  return <AppShell siteId={id} email={member.email} role={member.role} nouns={plural(site.account_noun)} sites={sites.map(item => ({ id: item.id, name: item.name, detail: item.hostnames[0] && domainToUnicode(item.hostnames[0]) }))}>{children}</AppShell>;
}
