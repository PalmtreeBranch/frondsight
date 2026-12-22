import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FunnelEditor } from "@/components/app/funnel-editor";
import { Page } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { openPage } from "@/lib/page.ts";
import { getFunnel } from "@/lib/query/funnels.ts";
import { known } from "@/lib/query/known.ts";
export const metadata: Metadata = { title: "Edit funnel" };
export default async function EditFunnel({ params }: { params: Promise<{ site: string; id: string }> }) {
  const { site, member } = await openPage(params), { id } = await params;
  if (member.role !== "admin") redirect(`/${site.id}/funnels/${id}`);
  const [funnel, names] = await Promise.all([getFunnel(site.id, id), known(site.id)]);
  if (!funnel) notFound();
  const { name, entity, ordering, window_hours, steps } = funnel;
  return <Page narrow title="Edit funnel" back={{ href: `/${site.id}/funnels/${id}`, label: name }}><FunnelEditor siteId={site.id} id={id} known={names} noun={site.account_noun} nouns={plural(site.account_noun)} draft={{ name, entity, ordering, window_hours, steps }} /></Page>;
}
