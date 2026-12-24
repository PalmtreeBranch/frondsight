import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { FilterIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { LinkButton } from "@/components/app/link-button";
import { RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { Part } from "@/components/app/part";
import { Delta, Page, ui } from "@/components/app/ui";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { count, percent, span } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { narrowed, openPage, rangeProps, type Search } from "@/lib/page.ts";
import { allSilent, silentWords } from "@/lib/query/accounts.ts";
import { entityNoun, listFunnels, runBefore, runFunnel, SMALL_BASE, stepLabel, type FunnelResult } from "@/lib/query/funnels.ts";

export const metadata: Metadata = { title: "Funnels" };
export default async function Funnels({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { address, site, range, member, query } = await openPage(params, searchParams), funnels = await listFunnels(site.id), nouns = plural(site.account_noun), now = new Date();
  const add = can(member.role, "manage") ? <LinkButton href={carry(`/${site.id}/funnels/new`, query)}>New funnel</LinkButton> : null;
  if (!funnels.length) return <Page title="Funnels"><EmptyState icon={<Icon icon={FilterIcon} size={20} />} title="No funnels yet" description={`A funnel shows how many ${nouns} get through your onboarding or checkout, and which ones stopped at each step.${add ? " FrondSight suggests the first ones from your own events." : ""}`} action={add} /></Page>;
  const called = await titles(site.id), { filters, bar, any } = await narrowed(site, member, query, "funnels");
  return <Page title="Funnels" actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} />{add}</>}>
    <FilterBar {...bar} />
    <div className={ui.columns}>{funnels.map(funnel => {
      // The steps are known before anybody is counted, so a card has its height from the start and nothing below it jumps.
      const card = (said: ReactNode, found?: FunnelResult["steps"]) => <>
        <div><h2 className={ui.cardTitle}>{funnel.name}</h2><p className={ui.hint}>{said}</p></div>
        <ol className={ui.miniSteps}>{funnel.steps.map((step, i) => <li key={i}><span title={stepLabel(step, called)}>{stepLabel(step, called)}</span><span className={ui.track} aria-hidden="true">{found && <i style={{ width: `${found[i].fromStart * 100}%` }} />}</span><b>{found && count(found[i].count)}</b></li>)}</ol>
      </>;
      return <Link key={funnel.id} href={carry(`/${site.id}/funnels/${funnel.id}`, query)} className={ui.funnelCard}>
        {/* Each is worked out after the one before it, so the last of many can take minutes. With another period a card begins anew instead of showing the old numbers for as long. */}
        <Part key={JSON.stringify(query)} address={address} instead={busy => card(busy ?? "Counting…")}>{async () => {
          const one = entityNoun(site, funnel), many = plural(one), [{ steps, entered, completed, small, silent }, past] = await Promise.all([runFunnel(site, funnel, range, undefined, now, filters), runBefore(site, funnel, range, now, filters)]);
          // Of none of them it is known whether they fit, so there is no number, not even a zero.
          if (allSilent(silent)) return card(<>{silentWords(silent, one)} {span(funnel.window_hours)} to finish.</>);
          return card(<>{entered ? `${count(completed)} of ${count(entered)} ${entered === 1 ? one : many} finished${small ? "" : `, ${percent(completed / entered)}`}` : `No ${many}${any ? " that fit your filters" : ""} started in this period`}{!small && past.entered >= SMALL_BASE && <> <Delta range={range} share value={completed / entered} previous={past.completed / past.entered} /></>}. {span(funnel.window_hours)} to finish.{silent && ` ${silentWords(silent, one)}`}</>, steps);
        }}</Part>
      </Link>;
    })}</div>
  </Page>;
}
