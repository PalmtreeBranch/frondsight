import type { Metadata } from "next";
import Link from "next/link";
import { BreakdownCard, BreakdownGrid } from "@/components/arc-pro/analytics/breakdown-card";
import { MetricBoard, type BoardMetric, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { FilterChips, FilterMenu, RangePicker } from "@/components/app/controls";
import { SetupList } from "@/components/app/setup-list";
import { Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { plural } from "@/lib/core/sites.ts";
import { count, money, pointLabels } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { openPage, rangeProps, type Search } from "@/lib/page.ts";
import { productTotals } from "@/lib/query/accounts.ts";
import { readFilters } from "@/lib/query/filters.ts";
import { recurringTotals } from "@/lib/query/recurring.ts";
import { breakdown, webOverview, type SeriesPoint } from "@/lib/query/web.ts";
import { chartPeriod } from "@/lib/query/range.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { setupState } from "@/lib/setup.ts";
import { STEPS, stepsDone } from "@/lib/setup-steps.ts";

export const metadata: Metadata = { title: "Overview" };

const METRICS: BoardMetric[] = [
  { key: "visitors", label: "Visitors", unit: "count" }, { key: "visits", label: "Visits", unit: "count" }, { key: "pageviews", label: "Page views", unit: "count" },
  { key: "bounceRate", label: "Bounce rate", unit: "percent", lowerIsBetter: true }, { key: "duration", label: "Visit time", unit: "seconds" },
];
const values = (point?: SeriesPoint) => Object.fromEntries(METRICS.map(({ key }) => [key, Number(point?.[key as "visitors"] ?? 0)]));

export default async function Overview({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query, range } = await openPage(params, searchParams), filters = readFilters(query), nouns = plural(site.account_noun);
  const [any, origin] = await Promise.all([setupState(site), requestOrigin()]), admin = member.role === "admin", setup = { siteId: site.id, origin, noun: site.account_noun, nouns, signup: site.signup_event, state: any };
  if (!any.events) return <Page narrow title="Overview" lead={`Nothing has been recorded for ${site.name} yet.`}>{admin ? <SetupList {...setup} /> : <p className={ui.hint}>An admin is still setting this up.</p>}</Page>;

  const write = (value: number) => money(Math.round(value), site.currency), [web, product, before, recurring, ...lists] = await Promise.all([
    webOverview(site, range, filters), productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo), any.recurring ? recurringTotals(site, range) : null,
    ...(["channel", "page", "country", "device", "event"] as const).map(key => breakdown(site, range, key, filters, 6)),
  ]);
  const points: BoardPoint[] = web.series.map((point, i) => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: values(point), previous: web.previousSeries[i] ? values(web.previousSeries[i]) : {} }));
  return <Page title="Overview" actions={<><FilterMenu siteId={site.id} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    {admin && !site.setup_hidden && stepsDone(any) < STEPS.length && <SetupList {...setup} compact />}
    <FilterChips />
    {(any.account || any.lead) && !Object.keys(filters).length && <Stats>
      {any.lead && <Stat label="Leads" value={<Link className={ui.rowLink} href={withQuery(`/${site.id}/leads`, query, {})}>{count(product.leads)}</Link>} delta={<Delta range={range} value={product.leads} previous={before.leads} />} />}
      <Stat label={`Active ${nouns}`} value={count(product.active)} delta={<Delta range={range} value={product.active} previous={before.active} />} />
      <Stat label={`New ${nouns}`} value={count(product.created)} delta={<Delta range={range} value={product.created} previous={before.created} />} />
      {/* With subscriptions, paying is a state and not something that happened in the period. */}
      {recurring ? <><Stat label={`Paying ${nouns}`} value={count(recurring.totals.payers)} delta={<Delta range={range} value={recurring.totals.payers} previous={recurring.totals.openingPayers} before="At the start" />} /><Stat label="Recurring revenue a month" value={write(recurring.totals.closing)} delta={<Delta range={range} value={recurring.totals.closing} previous={recurring.totals.opening} before="At the start" format={write} />} /></>
        : <Stat label={`Paying ${nouns}`} value={count(product.paying)} delta={<Delta range={range} value={product.paying} previous={before.paying} />} />}
      {(!recurring || product.revenue !== 0 || before.revenue !== 0) && <Stat label={recurring ? "Payments" : "Revenue"} value={write(product.revenue)} delta={<Delta range={range} value={product.revenue} previous={before.revenue} format={write} />} />}
    </Stats>}
    {any.visit ? <>
      <Section title="Website">
        <MetricBoard label="Website" metrics={METRICS} totals={values(web.totals as unknown as SeriesPoint)} previousTotals={values(web.previous as unknown as SeriesPoint)} points={points} period={chartPeriod(range, site.timezone)} />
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
