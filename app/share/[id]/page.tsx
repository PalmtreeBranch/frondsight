import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { openShared } from "@/app/actions/shared";
import { BreakdownCard, BreakdownGrid } from "@/components/arc-pro/analytics/breakdown-card";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { AuthForm } from "@/components/app/auth-form";
import { QueryTabs, RangePicker } from "@/components/app/controls";
import { PlacesCredit } from "@/components/app/places-credit";
import { Page, ui } from "@/components/app/ui";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Chosen } from "@/components/share/chosen";
import { SharedFrame } from "@/components/share/frame";
import { SharedLive } from "@/components/share/live";
import { isBot } from "@/lib/ingest/client.ts";
import { valueLabel } from "@/lib/labels.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { rangeProps, text, timeOf, type Query, type Search } from "@/lib/page.ts";
import { titles } from "@/lib/event-names.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { filterLabel, isDimension, namedIn, type FilterName } from "@/lib/query/filters.ts";
import { periodOf } from "@/lib/query/period.ts";
import { chartPeriod, farther } from "@/lib/query/range.ts";
import { wasSeen } from "@/lib/share/links.ts";
import { CROWD, FEWEST, sharedCards, sharedFilters, sharedOverview } from "@/lib/share/overview.ts";
import { byOf, sharedBuyers, sharedBy } from "@/lib/share/buyers.ts";
import { Buyers } from "./buyers";
import { isCrowded, opened } from "./open.ts";

export const dynamic = "force-dynamic";
type Params = Promise<{ id: string }>;

/** Until the password was given, not even the name of the site stands there. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const it = await opened((await params).id), robots = { index: false, follow: false };
  if (!it?.open) return { title: "A shared page", robots };
  const title = it.site.name, description = it.shows.includes("web") ? "Visitors, where they come from, and what they do." : "Who is there right now, on a map.", images = [{ url: `${await requestOrigin()}/share/${it.id}/picture.png`, width: 1200, height: 630, alt: "" }];
  // Behind a password the picture would show the numbers to a whole chat.
  return { title, description, robots, openGraph: { type: "website", siteName: "FrondSight", title, description, ...(it.secret ? {} : { images }) }, ...(it.secret ? {} : { twitter: { card: "summary_large_image", title, description, images } }) };
}

/** Opening the link counts, and looking around in it does not. Neither does the program of a chat that wants the picture. */
async function counts(query: Query): Promise<boolean> {
  const head = await headers(), agent = head.get("user-agent"), wants = head.get("sec-fetch-dest");
  return !(agent && isBot(agent)) && (wants ? wants === "document" : !Object.keys(query).length);
}

/** The numbers of a site for whoever has the link. It shows nothing that could lead further into the install. */
export default async function Shared({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { id } = await params, query = await searchParams, it = await opened(id);
  if (!it) notFound();
  if (!it.open) return <AuthForm title="This page needs a password" lead="Whoever sent you the link knows it." action={openShared} submit="Open">
    <input type="hidden" name="id" value={id} /><PasswordField label="Password" name="password" autoComplete="off" required />
  </AuthForm>;
  const { site, shows } = it, web = shows.includes("web"), live = shows.includes("live") && (!web || text(query.view) === "live"), buyers = web && shows.includes("buyers") && text(query.view) === "buyers";
  if (!web && !live) notFound();
  if (await counts(query)) after(() => wasSeen(id));
  const views = [{ value: "overview", label: "Overview" }, ...(shows.includes("live") ? [{ value: "live", label: "Live" }] : []), ...(shows.includes("buyers") ? [{ value: "buyers", label: "Buyers" }] : [])];
  const tabs = web && views.length > 1 && <QueryTabs name="view" label="Page" options={views} value={live ? "live" : buyers ? "buyers" : "overview"} fallback="overview" />;
  if (live) return <SharedFrame><SharedLive id={id} name={site.name} timezone={site.timezone} today={web} tabs={tabs} credit={<PlacesCredit />} wallCredit={<PlacesCredit short />} /></SharedFrame>;

  const range = await periodOf(site, farther(timeOf(query))), cards = await sharedCards(it), filters = await sharedFilters(it, cards, query);
  const frame = { title: site.name, lead: "Shared with you by a link. The numbers are a minute old at most.", actions: <>{tabs}<RangePicker {...rangeProps(range, site.timezone)} closer={false} /></> };
  if (buyers) {
    const by = byOf(it, text(query.by)), found = await sharedBuyers(it, range, by).catch(error => { if (isCrowded(error)) return null; throw error; });
    return <SharedFrame><Page {...frame}>{found ? <Buyers site={site} shown={found} by={by} splits={sharedBy(it)} /> : <p className={ui.hint}>Many people are looking at this right now. Try again in a minute.</p>}</Page></SharedFrame>;
  }
  if (!filters) return <SharedFrame><Page {...frame} actions={tabs}><p className={ui.hint}>This page cannot be narrowed like that. <Link className={ui.link} href={`/share/${id}`}>Show all visitors</Link></p></Page></SharedFrame>;
  const shown = await sharedOverview(it, range, cards, filters).catch(error => { if (isCrowded(error)) return null; throw error; });
  if (!shown) return <SharedFrame><Page {...frame}><p className={ui.hint}>Many people are looking at this right now. Try again in a minute.</p></Page></SharedFrame>;
  if (!shown.any) return <SharedFrame><Page {...frame} actions={tabs}><p className={ui.hint}>Nothing has been counted yet.</p></Page></SharedFrame>;
  const called = filters.event ? await titles(site.id) : {}, chosen = (Object.keys(filters) as FilterName[]).map(key => ({ key, label: filterLabel(key as Parameters<typeof filterLabel>[0]), values: namedIn(filters, key).map(value => ({ value, label: isDimension(key) || key === "page" ? valueLabel(key as Parameters<typeof valueLabel>[0], value) : eventTitle(value, called) })) }));
  if (shown.few) return <SharedFrame><Page {...frame}><Chosen filters={chosen} /><p className={ui.hint}>Fewer than {CROWD} visitors a day fit these filters. A shared page says nothing about so few.</p></Page></SharedFrame>;
  const paid = shown.results.some(({ key }) => key === "customers" || key === "revenue" || key === "recurring"), shared = { address: `/share/${id}/list`, still: !shows.includes("filter"), results: shown.results, aim: shown.aim, currency: site.currency, gaps: shown.gaps };
  return <SharedFrame><Page {...frame}>
    <Chosen filters={chosen} />
    <MetricBoard label={shown.results.length ? "Visits and what they brought" : "Numbers"} metrics={shown.metrics} results={shown.results} aim={shown.aim} since={shown.since} {...shown.board} turns={shown.turns} period={{ ...chartPeriod(range, site.timezone), start: undefined }} currency={site.currency} />
    {shown.lines.map(line => <p key={line} className={ui.hint}>{line}</p>)}
    {shown.apart && <p className={ui.hint}>The amounts are in {site.currency}. What was paid in another currency is not in them.</p>}
    {shown.lists.length > 0 && <>
      <BreakdownGrid>{cards.map((card, i) => <BreakdownCard key={card.name} {...shared} {...card} empty={shown.board.totals.visitors ? `Nothing that ${FEWEST} visitors or more share.` : card.empty} by={card.tabs[0].key} first={{ address: `/share/${id}`, come: Promise.resolve({ list: shown.lists[i] }) }} />)}</BreakdownGrid>
      <p className={ui.hint}>What fewer than {FEWEST} visitors share is left out of the lists.{paid && ` Where fewer than ${FEWEST} customers paid, neither their number nor an amount stands there. An amount is missing as well where it would tell, together with the total, what one or two others paid.`}{shown.unpaid && " A page with a filter says nothing about money, because it could be the bill of a single customer."}</p>
      <PlacesCredit />
    </>}
  </Page></SharedFrame>;
}
