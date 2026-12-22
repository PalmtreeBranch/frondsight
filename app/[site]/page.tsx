import type { Metadata } from "next";
import Link from "next/link";
import { BreakdownCard, BreakdownGrid } from "@/components/arc-pro/analytics/breakdown-card";
import { MetricBoard, type BoardMetric, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { FilterChips, FilterMenu, RangePicker } from "@/components/app/controls";
import { FirstEvent } from "@/components/app/first-event";
import { Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { one } from "@/lib/core/db.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, money, pointLabels } from "@/lib/format.ts";
import { openPage, rangeProps, type Search } from "@/lib/page.ts";
import { productTotals } from "@/lib/query/accounts.ts";
import { readFilters } from "@/lib/query/filters.ts";
import { breakdown, webOverview, type SeriesPoint } from "@/lib/query/web.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const metadata: Metadata = { title: "Overview" };

const METRICS: BoardMetric[] = [
  { key: "visitors", label: "Visitors", unit: "count" }, { key: "visits", label: "Visits", unit: "count" }, { key: "pageviews", label: "Page views", unit: "count" },
  { key: "bounceRate", label: "Bounce rate", unit: "percent", lowerIsBetter: true }, { key: "duration", label: "Visit time", unit: "seconds" },
];
const values = (point?: SeriesPoint) => Object.fromEntries(METRICS.map(({ key }) => [key, Number(point?.[key as "visitors"] ?? 0)]));

export default async function Overview({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, query, range } = await openPage(params, searchParams), filters = readFilters(query);
  const any = (await one("select exists (select 1 from frondsight.events where site_id = $1) as events, exists (select 1 from frondsight.sessions where site_id = $1) as visits, exists (select 1 from frondsight.accounts where site_id = $1) as accounts", [site.id]))!;
  if (!any.events) return <Page narrow title="Overview" lead={`Nothing has been recorded for ${site.name} yet.`}><FirstEvent siteId={site.id} origin={await requestOrigin()} /></Page>;

  const [web, product, before, ...lists] = await Promise.all([
    webOverview(site, range, filters), productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo),
    ...(["channel", "page", "country", "device", "event"] as const).map(key => breakdown(site, range, key, filters, 6)),
  ]);
  const points: BoardPoint[] = web.series.map((point, i) => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: values(point), previous: values(web.previousSeries[i]) }));
  const nouns = plural(site.account_noun);
  return <Page title="Overview" actions={<><FilterMenu siteId={site.id} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <FilterChips />
    {any.accounts && !Object.keys(filters).length && <Stats>
      <Stat label={`Active ${nouns}`} value={count(product.active)} delta={<Delta value={product.active} previous={before.active} />} />
      <Stat label={`New ${nouns}`} value={count(product.created)} delta={<Delta value={product.created} previous={before.created} />} />
      <Stat label={`Paying ${nouns}`} value={count(product.paying)} delta={<Delta value={product.paying} previous={before.paying} />} />
      <Stat label="Revenue" value={money(product.revenue, site.currency)} delta={<Delta value={product.revenue} previous={before.revenue} format={value => money(value, site.currency)} />} />
    </Stats>}
    {any.visits ? <>
      <Section title="Website">
        <MetricBoard label="Website" metrics={METRICS} totals={values(web.totals as unknown as SeriesPoint)} previousTotals={values(web.previous as unknown as SeriesPoint)} points={points} zoom={range.bucket === "day" && points.length > 3} />
      </Section>
      <BreakdownGrid>
        <BreakdownCard siteId={site.id} title="Where from" first={lists[0]} empty="No visits in this period." tabs={[{ key: "channel", label: "Channel" }, { key: "referrer", label: "Referrer" }, { key: "utm_campaign", label: "Campaign" }]} />
        <BreakdownCard siteId={site.id} title="Pages" first={lists[1]} empty="No page views in this period." tabs={[{ key: "page", label: "Viewed" }, { key: "entry", label: "First" }, { key: "exit", label: "Last" }]} />
        <BreakdownCard siteId={site.id} title="Countries" first={lists[2]} empty="No visits in this period." tabs={[{ key: "country", label: "Country" }]} />
        <BreakdownCard siteId={site.id} title="Devices" first={lists[3]} empty="No visits in this period." tabs={[{ key: "device", label: "Type" }, { key: "browser", label: "Browser" }, { key: "os", label: "System" }]} />
        <BreakdownCard siteId={site.id} title="Events" first={lists[4]} empty="No events from the browser in this period." tabs={[{ key: "event", label: "Event" }]} />
      </BreakdownGrid>
    </> : <p className={ui.hint}>Website visits show up here once <Link className={ui.link} href={`/${site.id}/settings?tab=install`}>the script is on your site</Link>. Events from your servers and database already count.</p>}
  </Page>;
}
