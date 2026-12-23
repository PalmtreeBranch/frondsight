import type { Metadata } from "next";
import { LiveView } from "@/components/live/view";
import { openPage } from "@/lib/page.ts";
import { memberView } from "@/lib/share/view.ts";

export const metadata: Metadata = { title: "Live" };

export default async function Live({ params }: { params: Promise<{ site: string }> }) {
  const { site, member } = await openPage(params);
  return <LiveView key={site.id} siteId={site.id} siteName={site.name} timezone={site.timezone} noun={site.account_noun} accounts={memberView(member.role).accounts} signup={site.signup_event} />;
}
