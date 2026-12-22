import type { Metadata } from "next";
import Link from "next/link";
import { FilterIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { LinkButton } from "@/components/app/link-button";
import { RangePicker } from "@/components/app/controls";
import { Page, ui } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { count, percent, span } from "@/lib/format.ts";
import { openPage, rangeProps, type Search } from "@/lib/page.ts";
import { listFunnels, runFunnel } from "@/lib/query/funnels.ts";

export const metadata: Metadata = { title: "Funnels" };
export default async function Funnels({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, range, member } = await openPage(params, searchParams), funnels = await listFunnels(site.id), nouns = plural(site.account_noun);
  const add = member.role === "admin" ? <LinkButton href={`/${site.id}/funnels/new`}>New funnel</LinkButton> : null;
  if (!funnels.length) return <Page title="Funnels"><EmptyState icon={<Icon icon={FilterIcon} size={20} />} title="No funnels yet" description={`A funnel shows how many ${nouns} get through your onboarding or checkout, and which ones stopped at each step.`} action={add} /></Page>;
  const results = await Promise.all(funnels.map(funnel => runFunnel(site, funnel, range)));
  const counted = { account: nouns, user: "users", visitor: "visitors", mixed: `visitors, then ${nouns}` };
  return <Page title="Funnels" actions={<><RangePicker {...rangeProps(range, site.timezone)} />{add}</>}>
    <div className={ui.columns}>{funnels.map((funnel, i) => {
      const { steps, entered, completed, small } = results[i];
      return <Link key={funnel.id} href={`/${site.id}/funnels/${funnel.id}`} className={ui.funnelCard}>
        <div><h2 className={ui.cardTitle}>{funnel.name}</h2><p className={ui.hint}>{entered ? `${count(completed)} of ${count(entered)} ${counted[funnel.entity]} finished${small ? "" : `, ${percent(completed / entered)}`}` : `No ${counted[funnel.entity]} started in this period`}. {span(funnel.window_hours)} to finish.</p></div>
        <ol className={ui.miniSteps}>{steps.map((step, index) => <li key={index}><span title={step.label}>{step.label}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${step.fromStart * 100}%` }} /></span><b>{count(step.count)}</b></li>)}</ol>
      </Link>;
    })}</div>
  </Page>;
}
