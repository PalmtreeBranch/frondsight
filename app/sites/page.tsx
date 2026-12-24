import { domainToUnicode } from "node:url";
import Link from "next/link";
import { redirect } from "next/navigation";
import { mySites, ORDERED } from "@/components/account/my-sites.ts";
import { MySites } from "@/components/account/sites";
import { QueryTabs } from "@/components/app/controls";
import { Frame } from "@/components/app/frame";
import { SiteTile } from "@/components/app/site-tile";
import { cx, Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { sitesFor, type SiteEntry } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { count, money } from "@/lib/format.ts";
import { text, type Search } from "@/lib/page.ts";
import { CARD_RANGES, figuresOfAll, type CardRange, type SiteFigures } from "@/lib/query/sites.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const metadata = { title: "All sites" };
export const dynamic = "force-dynamic";
const WORDS: Record<CardRange, { tab: string; lead: string; before: string }> = {
  "24h": { tab: "24 hours", lead: "The last 24 hours, next to the 24 before.", before: "The 24 hours before" },
  "7d": { tab: "7 days", lead: "The last 7 days, next to the 7 before.", before: "The 7 days before" },
  "30d": { tab: "30 days", lead: "The last 30 days, next to the 30 before.", before: "The 30 days before" },
};

/** Every site that somebody may open, each with its figures. Without one there is nothing to show, and the start knows what comes next. */
export default async function Sites({ searchParams }: { searchParams: Search }) {
  const [member, query] = await Promise.all([requireMember(), searchParams]), sites = await sitesFor(member.id), key = CARD_RANGES.find(range => range === text(query.range)) ?? "7d";
  if (!sites.length) redirect("/");
  const places = [...new Set(sites.map(site => site.workspace_id))], closed = new Set<string>();
  await Promise.all(places.map(async place => { if (!(await standing(place)).reports) closed.add(place); }));
  const figures = await figuresOfAll(sites.filter(site => !closed.has(site.workspace_id)), key);
  const cards = (place: string) => <div className={ui.sites}>{sites.filter(site => site.workspace_id === place).map(site => <Card key={site.id} site={site} range={key} figures={figures.get(site.id)} closed={closed.has(place)} />)}</div>;
  return <Frame member={member}>
    <Page title="All sites" lead={WORDS[key].lead} actions={<QueryTabs name="range" label="Period" options={CARD_RANGES.map(value => ({ value, label: WORDS[value].tab }))} value={key} fallback="7d" />}>
      {places.length === 1 ? cards(places[0]) : places.map(place => <Section key={place} title={sites.find(site => site.workspace_id === place)!.workspace}>{cards(place)}</Section>)}
      {sites.length > 1 && (hosted() ? <p className={ui.hint}><Link className={ui.link} href="/account#sites">Change the order of your sites</Link></p>
        // There is no page for an account here, so the list itself stands below.
        : <Section id="order" title="The order of your sites" hint={ORDERED}><MySites sites={mySites(sites, false)} /></Section>)}
    </Page>
  </Frame>;
}

function Card({ site, range, figures, closed }: { site: SiteEntry; range: CardRange; figures?: SiteFigures; closed: boolean }) {
  const host = site.hostnames[0] && domainToUnicode(site.hostnames[0]), most = Math.max(1, ...(figures?.bars.map(bar => bar.visitors) ?? [])), versus = { versus: "before" as const }, { before } = WORDS[range];
  return <article className={cx(ui.card, ui.siteCard)}>
    <div className={ui.row}><SiteTile id={site.id} name={site.name} icon={site.icon} /><div className={cx(ui.itemText, ui.grow)}><Link className={ui.rowLink} href={closed ? `/${site.id}/settings` : `/${site.id}?range=${range}`}>{site.name}</Link>{host && <span className={ui.hint}>{host}</span>}</div>
      {!!figures?.here && <span className={ui.hint}>{count(figures.here)} here now</span>}</div>
    {closed ? <p className={ui.hint}>Its reports are closed at the moment. The settings are still open.</p> : !figures ? <p className={ui.hint}>These figures take a moment. Open this page again, or go to the site.</p>
      : !figures.started ? <p className={ui.hint}>Nothing has arrived here yet.</p> : <>
        <Stats><Stat label="Visitors" value={count(figures.visitors)} delta={<Delta range={versus} value={figures.visitors} previous={figures.before} before={before} />} />
          {figures.revenue && <Stat label="Revenue" value={money(Math.round(figures.revenue.value), figures.currency)} delta={<Delta range={versus} value={figures.revenue.value} previous={figures.revenue.before} before={before} format={value => money(Math.round(value), figures.currency)} />} />}</Stats>
        <div className={ui.bars} role="img" aria-label={`Visitors by ${range === "24h" ? "hour" : "day"}, at most ${count(most)}`}>{figures.bars.map((bar, i) => <i key={i} title={`${bar.label}: ${count(bar.visitors)}`} style={{ height: `${(bar.visitors / most) * 100}%` }} />)}</div>
      </>}
  </article>;
}
