import type { Metadata } from "next";
import Link from "next/link";
import { FilterIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { LinkButton } from "@/components/app/link-button";
import { RangePicker } from "@/components/app/controls";
import { Delta, Page, ui } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { count, percent, span } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { openPage, rangeProps, type Search } from "@/lib/page.ts";
import { listFunnels, runBefore, runFunnel, SMALL_BASE } from "@/lib/query/funnels.ts";

export const metadata: Metadata = { title: "Funnels" };
export default async function Funnels({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, range, member, query } = await openPage(params, searchParams), funnels = await listFunnels(site.id), nouns = plural(site.account_noun), now = new Date();
  const add = member.role === "admin" ? <LinkButton href={withQuery(`/${site.id}/funnels/new`, query, {})}>New funnel</LinkButton> : null;
  if (!funnels.length) return <Page title="Funnels"><EmptyState icon={<Icon icon={FilterIcon} size={20} />} title="No funnels yet" description={`A funnel shows how many ${nouns} get through your onboarding or checkout, and which ones stopped at each step.${add ? " FrondSight suggests the first ones from your own events." : ""}`} action={add} /></Page>;
  const results = await Promise.all(funnels.map(funnel => Promise.all([runFunnel(site, funnel, range, undefined, now), runBefore(site, funnel, range, now)])));
  const counted = { account: nouns, user: "users", visitor: "visitors", mixed: "visitors" };
  return <Page title="Funnels" actions={<><RangePicker {...rangeProps(range, site.timezone)} />{add}</>}>
    <div className={ui.columns}>{funnels.map((funnel, i) => {
      const [{ steps, entered, completed, small }, past] = results[i];
      return <Link key={funnel.id} href={withQuery(`/${site.id}/funnels/${funnel.id}`, query, {})} className={ui.funnelCard}>
        <div><h2 className={ui.cardTitle}>{funnel.name}</h2><p className={ui.hint}>{entered ? `${count(completed)} of ${count(entered)} ${counted[funnel.entity]} finished${small ? "" : `, ${percent(completed / entered)}`}` : `No ${counted[funnel.entity]} started in this period`}{!small && past.entered >= SMALL_BASE && <> <Delta range={range} share value={completed / entered} previous={past.completed / past.entered} /></>}. {span(funnel.window_hours)} to finish.</p></div>
        <ol className={ui.miniSteps}>{steps.map((step, index) => <li key={index}><span title={step.label}>{step.label}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${step.fromStart * 100}%` }} /></span><b>{count(step.count)}</b></li>)}</ol>
      </Link>;
    })}</div>
  </Page>;
}
