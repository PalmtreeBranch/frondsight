import { domainToUnicode } from "node:url";
import Link from "next/link";
import { redirect } from "next/navigation";
import { QueryTabs } from "@/components/app/controls";
import { Frame } from "@/components/app/frame";
import { SiteTile } from "@/components/app/site-tile";
import { amountsText } from "@/components/app/money-apart";
import { cx, Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { sitesFor, type SiteEntry } from "@/lib/auth/rights.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { count, money, several } from "@/lib/format.ts";
import { text, type Search } from "@/lib/page.ts";
import { countedAtSeveral } from "@/lib/payments/also.ts";
import { CARD_RANGES, figuresOfAll, together, type CardRange, type SiteFigures } from "@/lib/query/sites.ts";
import { standing } from "@/lib/workspace/standing.ts";

export const metadata = { title: "All sites" };
export const dynamic = "force-dynamic";
const WORDS: Record<CardRange, { days: number; tab: string; lead: string; before: string }> = {
  "24h": { days: 1, tab: "24 hours", lead: "The last 24 hours, next to the 24 before.", before: "The 24 hours before" },
  "7d": { days: 7, tab: "7 days", lead: "The last 7 days, next to the 7 before.", before: "The 7 days before" },
  "30d": { days: 30, tab: "30 days", lead: "The last 30 days, next to the 30 before.", before: "The 30 days before" },
};
const list = new Intl.ListFormat("en-GB");

/** Every site that somebody may open, each with its figures. Without one there is nothing to show, and the start knows what comes next. */
export default async function Sites({ searchParams }: { searchParams: Search }) {
  const [member, query] = await Promise.all([requireMember(), searchParams]), sites = await sitesFor(member.id), key = CARD_RANGES.find(range => range === text(query.range)) ?? "7d";
  if (!sites.length) redirect("/");
  const places = [...new Set(sites.map(site => site.workspace_id))], closed = new Set<string>();
  await Promise.all(places.map(async place => { if (!(await standing(place)).reports) closed.add(place); }));
  const figures = await figuresOfAll(sites.filter(site => !closed.has(site.workspace_id)), key);
  const open = sites.filter(site => !closed.has(site.workspace_id)), begun = open.flatMap(site => figures.get(site.id) ?? []).filter(one => one.started);
  // Two sites can count the money of one account at a payment provider, and each of them is right.
  const twice = await countedAtSeveral(open.flatMap(site => (figures.get(site.id)?.revenue ? [site.id] : [])), new Date(Date.now() - 2 * WORDS[key].days * 86_400_000));
  const cards = (place: string) => <div className={ui.sites}>{sites.filter(site => site.workspace_id === place).map(site => <Card key={site.id} site={site} range={key} figures={figures.get(site.id)} closed={closed.has(place)} />)}</div>;
  return <Frame member={member}>
    <Page title="All sites" lead={WORDS[key].lead} actions={<QueryTabs name="range" label="Period" options={CARD_RANGES.map(value => ({ value, label: WORDS[value].tab }))} value={key} fallback="7d" />}>
      {begun.length > 1 && <Sum of={begun} missing={open.length - figures.size} range={key} twice={open.filter(site => twice.includes(site.id)).map(site => site.name)} />}
      {places.length === 1 ? cards(places[0]) : places.map(place => <Section key={place} title={sites.find(site => site.workspace_id === place)!.workspace}>{cards(place)}</Section>)}
      {sites.length > 1 && <p className={ui.hint}><Link className={ui.link} href="/account#sites">Change the order of your sites</Link></p>}
    </Page>
  </Frame>;
}

/** What all of them have together, without those that nothing has arrived for yet. */
function Sum({ of, missing, range, twice }: { of: SiteFigures[]; /** So many could not be worked out in time. */ missing: number; range: CardRange; /** Sites that count payments of one account. */ twice: string[] }) {
  const { visitors, before, here, revenue } = together(of), versus = { versus: "before" as const }, words = WORDS[range];
  return <Section title="Together" hint={`Somebody who was on two of your sites counts twice.${twice.length === 2 ? ` So does a payment that both ${list.format(twice)} count.` : twice.length ? ` So does a payment that several of these count: ${list.format(twice)}.` : ""}${missing ? ` ${several(missing, "site")} ${missing === 1 ? "is" : "are"} not in here yet. Open this page again in a moment.` : ""}`}>
    <Stats><Stat label="Visitors" value={count(visitors)} delta={<Delta range={versus} value={visitors} previous={before} before={words.before} />} /><Stat label="Here now" value={count(here)} />
      {revenue.map(one => <Stat key={one.currency} label={revenue.length > 1 ? `Revenue in ${one.currency}` : "Revenue"} value={money(Math.round(one.value), one.currency)} delta={<Delta range={versus} value={one.value} previous={one.before} before={words.before} format={value => money(Math.round(value), one.currency)} />} />)}</Stats>
  </Section>;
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
        {figures.missing && <p className={ui.hint}>{amountsText(figures.missing.amounts)} more {figures.missing.why === "later" ? "waits for a rate" : "is not converted"}.</p>}
        <div className={ui.bars} role="img" aria-label={`Visitors by ${range === "24h" ? "hour" : "day"}, at most ${count(most)}`}>{figures.bars.map((bar, i) => <i key={i} title={`${bar.label}: ${count(bar.visitors)}`} style={{ height: `${(bar.visitors / most) * 100}%` }} />)}</div>
      </>}
  </article>;
}
