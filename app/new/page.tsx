import Link from "next/link";
import { AuthLayout } from "@/components/app/auth-layout";
import { requireMember } from "@/lib/auth/session.ts";
import { listSites } from "@/lib/core/sites.ts";
import { NewSite } from "@/components/app/new-site";
import { ui } from "@/components/app/ui";

export const metadata = { title: "Add a site" };
export const dynamic = "force-dynamic";
export default async function New() {
  const member = await requireMember();
  if (member.role !== "admin") return <AuthLayout><div><h1>No site yet</h1><p className={ui.lead}>An admin has to add the first site.</p></div></AuthLayout>;
  return <NewSite foot={(await listSites()).length > 0 && <Link className={ui.link} href="/">Cancel</Link>} />;
}
