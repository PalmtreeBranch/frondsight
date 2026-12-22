import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth/session.ts";
import { listSites } from "@/lib/core/sites.ts";

export const dynamic = "force-dynamic";
export default async function Home() {
  await requireMember();
  const [site] = await listSites();
  redirect(site ? `/${site.id}` : "/new");
}
