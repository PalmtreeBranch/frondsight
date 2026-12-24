import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { FilterIcon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import { Badge } from "@/components/arc/badge/badge";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { SwitchOn } from "@/components/app/funnel-actions";
import { FunnelOrder } from "@/components/app/funnel-order";
import styles from "@/components/app/funnels.module.css";
import { LinkButton } from "@/components/app/link-button";
import { RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { Part } from "@/components/app/part";
import { Delta, Page, Section, Table, ui } from "@/components/app/ui";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { count, date, percent, span } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { narrowed, openPage, rangeProps, type Search } from "@/lib/page.ts";
import { allSilent, silentWords } from "@/lib/query/accounts.ts";
import { entityNoun, listFunnels, seeSteps, SMALL_BASE, stepLabel, type FunnelResult } from "@/lib/query/funnels.ts";

export const metadata: Metadata = { title: "Funnels" };
export default async function Funnels({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { address, site, range, member, query } = await openPage(params, searchParams), funnels = await listFunnels(site.id), nouns = plural(site.account_noun), editable = can(member.role, "manage"), on = funnels.filter(funnel => !funnel.off_at), off = funnels.filter(funnel => funnel.off_at);
  const add = editable ? <LinkButton href={carry(`/${site.id}/funnels/new`, query)}>New funnel</LinkButton> : null;
  if (!funnels.length) return <Page title="Funnels"><EmptyState icon={<Icon icon={FilterIcon} size={20} />} title="No funnels yet" description={`A funnel shows how many ${nouns} get through your onboarding or checkout, and which ones stopped at each step.${add ? " FrondSight suggests the first ones from your own events." : ""}`} action={add} /></Page>;
  const called = await titles(site.id), { filters, bar, any } = await narrowed(site, member, query, "funnels");
  return <Page title="Funnels" actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} />{editable && on.length > 1 && <FunnelOrder siteId={site.id} funnels={on.map(({ id, name }) => ({ id, name }))} />}{add}</>}>
    <FilterBar {...bar} />
    {!on.length && <p className={ui.hint}>Every funnel is switched off. Switch one on to see its numbers here.</p>}
    <div className={ui.columns}>{on.map((funnel, place) => {
      // The steps are known before anybody is counted, so a card has its height from the start and nothing below it jumps.
      const card = (said: ReactNode, found?: FunnelResult["steps"]) => <>
        <div><div className={styles.title}><h2 className={ui.cardTitle}>{funnel.name}</h2>{!place && on.length > 1 && <Badge tone="info">Main funnel</Badge>}</div><p className={ui.hint}>{said}</p></div>
        <ol className={ui.miniSteps}>{funnel.steps.map((step, i) => <li key={i}><span title={stepLabel(step, called)}>{stepLabel(step, called)}</span><span className={ui.track} aria-hidden="true">{found && <i style={{ width: `${found[i].fromStart * 100}%` }} />}</span><b>{found && count(found[i].count)}</b></li>)}</ol>
      </>;
      return <Link key={funnel.id} href={carry(`/${site.id}/funnels/${funnel.id}`, query)} className={ui.funnelCard}>
        {/* Each is worked out after the one before it, so the last of many can take minutes. With another period a card begins anew instead of showing the old numbers for as long. */}
        <Part key={JSON.stringify(query)} address={address} instead={busy => card(busy ?? "Counting…")}>{async () => {
          const one = entityNoun(site, funnel), many = plural(one), [{ steps, entered, completed, small, silent }, past] = await Promise.all([seeSteps(site, funnel, range, filters), seeSteps(site, funnel, range, filters, true)]);
          // Of none of them it is known whether they fit, so there is no number, not even a zero.
          if (allSilent(silent)) return card(<>{silentWords(silent, one)} {span(funnel.window_hours)} to finish.</>);
          return card(<>{entered ? `${count(completed)} of ${count(entered)} ${entered === 1 ? one : many} finished${small ? "" : `, ${percent(completed / entered)}`}` : `No ${many}${any ? " that fit your filters" : ""} started in this period`}{!small && past.entered >= SMALL_BASE && <> <Delta range={range} share value={completed / entered} previous={past.completed / past.entered} /></>}. {span(funnel.window_hours)} to finish.{silent && ` ${silentWords(silent, one)}`}</>, steps);
        }}</Part>
      </Link>;
    })}</div>
    {off.length > 0 && <Section title="Switched off" hint="Their numbers are worked out when you open one."><Table label="Funnels that are switched off" head={[{ label: "Funnel" }, { label: "Steps", num: true }, { label: "Switched off" }, ...(editable ? [{ label: "" }] : [])]}>
      {off.map(funnel => <tr key={funnel.id}><td><Link className={ui.rowLink} href={carry(`/${site.id}/funnels/${funnel.id}`, query)}>{funnel.name}</Link></td><td className={ui.num}>{funnel.steps.length}</td><td className={ui.nowrap}>{date(funnel.off_at!, site.timezone)}</td>{editable && <td className={ui.num}><SwitchOn siteId={site.id} id={funnel.id} name={funnel.name} /></td>}</tr>)}
    </Table></Section>}
  </Page>;
}
