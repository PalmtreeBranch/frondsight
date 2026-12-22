import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { FunnelEditor } from "@/components/app/funnel-editor";
import { Page } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { openPage } from "@/lib/page.ts";
import { known } from "@/lib/query/known.ts";
export const metadata: Metadata = { title: "New funnel" };
export default async function NewFunnel({ params }: { params: Promise<{ site: string }> }) {
  const { site, member } = await openPage(params);
  if (member.role !== "admin") redirect(`/${site.id}/funnels`);
  const names = await known(site.id);
  const first = names.events.includes(site.signup_event) ? site.signup_event : names.events[0] ?? "";
  return <Page narrow title="New funnel" back={{ href: `/${site.id}/funnels`, label: "Funnels" }}>
    <FunnelEditor siteId={site.id} id={null} known={names} noun={site.account_noun} nouns={plural(site.account_noun)} draft={{ name: "", entity: "account", ordering: "sequential", window_hours: 720, steps: [{ event: first }, { event: "" }] }} />
  </Page>;
}
