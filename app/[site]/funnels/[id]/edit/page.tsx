import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NotAllowed } from "@/components/app/ask-admin";
import { RangePicker } from "@/components/app/controls";
import { FilterBar } from "@/components/app/filter-bar";
import { FunnelEditor } from "@/components/app/funnel-editor";
import { Page, ui } from "@/components/app/ui";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { carry } from "@/lib/href.ts";
import { narrowed, openPage, rangeProps, type Search } from "@/lib/page.ts";
import { getFunnel } from "@/lib/query/funnels.ts";
import { known } from "@/lib/query/known.ts";

export const metadata: Metadata = { title: "Edit funnel" };
export default async function EditFunnel({ params, searchParams }: { params: Promise<{ site: string; id: string }>; searchParams: Search }) {
  const { site, member, range, query } = await openPage(params, searchParams), { id } = await params;
  if (!can(member.role, "manage")) return <NotAllowed site={site} right="manage" title="Edit funnel" back={{ to: "/funnels", label: "All funnels" }} />;
  const [funnel, names, { bar }] = await Promise.all([getFunnel(site.id, id), known(site.id), narrowed(site, member, query, "funnels")]);
  if (!funnel) notFound();
  const { name, entity, ordering, window_hours, steps } = funnel;
  return <Page title="Edit funnel" back={{ href: carry(`/${site.id}/funnels/${id}`, query), label: name }} actions={<RangePicker {...rangeProps(range, site.timezone)} />}>
    <FilterBar {...bar} never="A funnel is written with the numbers of everybody. Saved, it follows your filters." />
    <div className={ui.card}><FunnelEditor siteId={site.id} id={id} known={names} noun={site.account_noun} nouns={plural(site.account_noun)} period={range.label} draft={{ name, entity, ordering, window_hours, steps }} /></div>
  </Page>;
}
