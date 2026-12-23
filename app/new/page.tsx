import Link from "next/link";
import { AuthLayout } from "@/components/app/auth-layout";
import { sitesFor, workspacesFor } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { NewSite } from "@/components/app/new-site";
import { ui } from "@/components/app/ui";
import { text, type Search } from "@/lib/page.ts";

export const metadata = { title: "Add a site" };
export const dynamic = "force-dynamic";
export default async function New({ searchParams }: { searchParams: Search }) {
  const [member, query] = await Promise.all([requireMember(), searchParams]);
  const [sites, all] = await Promise.all([sitesFor(member.id), workspacesFor(member.id)]), places = all.filter(place => place.role === "admin").map(({ id, name }) => ({ id, name }));
  if (!places.length) return <AuthLayout><div><h1>No site yet</h1><p className={ui.lead}>An admin has to add the first site.</p></div></AuthLayout>;
  return <NewSite foot={sites.length > 0 && <Link className={ui.link} href="/">Cancel</Link>} {...(places.length > 1 ? { places, chosen: places.find(place => place.id === text(query.workspace))?.id } : {})} />;
}
