import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { BreakdownCard, BreakdownGrid } from "@/components/arc-pro/analytics/breakdown-card";
import type { BoardMetric, BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { FilterChips, FilterMenu, GoalPicker, RangePicker } from "@/components/app/controls";
import { SetupList } from "@/components/app/setup-list";
import { Sorting } from "@/components/app/sorting";
import { Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { aimEvent, goalIn, mainResult, resultsOf } from "@/lib/aim.ts";
import { sortingText } from "@/lib/core/rules.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, money, pointLabels } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { productTotals } from "@/lib/query/accounts.ts";
import { readFilters } from "@/lib/query/filters.ts";
import { known } from "@/lib/query/known.ts";
import { blank, listRows, outcomes, type Outcomes } from "@/lib/query/outcomes.ts";
import { recurringTotals } from "@/lib/query/recurring.ts";
import { webOverview, type SeriesPoint } from "@/lib/query/web.ts";
import { daysText } from "@/lib/history/plan.ts";
import { whoCounted } from "@/lib/history/read.ts";
import { howMany, SOURCES } from "@/lib/history/rows.ts";
import { before, chartPeriod, isoDate } from "@/lib/query/range.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { NotedBoard } from "@/components/notes/noted-board";
import { marks, type Mark } from "@/lib/query/marks.ts";
import { memberView } from "@/lib/share/view.ts";
import { placesShown } from "@/lib/places/credit.ts";
import { HOW_SURE } from "@/lib/places/show.ts";
import { KeepOverview } from "@/components/app/keep-overview";
import { setupState } from "@/lib/setup.ts";
import { STEPS, stepsDone } from "@/lib/setup-steps.ts";

export const metadata: Metadata = { title: "Overview" };

const METRICS: BoardMetric[] = [
  { key: "visitors", label: "Visitors", unit: "count" }, { key: "visits", label: "Visits", unit: "count" }, { key: "pageviews", label: "Page views", unit: "count" },
  { key: "bounceRate", label: "Bounce rate", unit: "percent", lowerIsBetter: true }, { key: "duration", label: "Visit time", unit: "seconds" },
];
const values = (point?: SeriesPoint) => Object.fromEntries([...METRICS.map(({ key }) => key), "imported"].map(key => [key, Number(point?.[key as "visitors"] ?? 0)]));
/** Marks with the number of their point. In the night of a year that has an hour twice, two points have the same time, and the marks stand in their order. */
const placed = (noted: Mark[], series: SeriesPoint[]) => { let from = 0; return noted.flatMap(mark => { const point = series.findIndex(({ at }, i) => i >= from && at === mark.at); if (point < 0) return []; from = point + 1; return [{ ...mark, point }]; }); };
/** The lists that come with the page. Those behind a tab are asked for when somebody opens it. */
const LISTS = ["channel", "page", "country", "device", "event"] as const;

export default async function Overview({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query, range } = await openPage(params, searchParams), filters = readFilters(query), nouns = plural(site.account_noun);
  const [any, origin, credit] = await Promise.all([setupState(site), requestOrigin(), placesShown()]), admin = member.role === "admin", setup = { siteId: site.id, origin, noun: site.account_noun, nouns, signup: site.signup_event, state: any };
  if (!any.events && !any.past) return <Page narrow title="Overview" lead={`Nothing has been recorded for ${site.name} yet.`}>{admin ? <SetupList {...setup} /> : <p className={ui.hint}>An admin is still setting this up.</p>}</Page>;

  const goal = goalIn(text(query.goal), site.aim), results = resultsOf(any, nouns, goal), aim = mainResult(results, site.aim), held = range.versus !== "none", narrowed = Object.keys(filters).length > 0, seen = any.visit || any.past, sorting = any.visit && sortingText(site);
  const write = (value: number) => money(Math.round(value), site.currency), brought = results.length ? outcomes(site, range, { by: seen ? LISTS : [], filters, goal }) : null;
  const [web, came, past, product, earlier, recurring, names, counted, noted, ...lists] = await Promise.all([
    webOverview(site, range, filters), brought, results.length && held ? outcomes(site, before(range), { filters, goal }) : null,
    productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo), any.recurring ? recurringTotals(site, range) : null, known(site.id), whoCounted(site, range), marks(site, range, memberView(member.role)),
    ...LISTS.map(async key => listRows(site, range, key, { filters, limit: 6, brought: (await brought)?.by.get(key) })),
  ]);
  const at = (found: Outcomes | null, label: string) => (found ? { ...(found.points.get(label) ?? blank()) } : {});
  const points: BoardPoint[] = web.series.map((point, i) => { const was = web.previousSeries[i]; return { ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: { ...values(point), ...at(came, point.at) }, previous: was ? { ...values(was), ...at(past, was.at) } : {} }; });
  const board = {
    totals: { ...values(web.totals as unknown as SeriesPoint), ...came?.totals }, previousTotals: { ...values(web.previous as unknown as SeriesPoint), ...past?.totals }, points, period: chartPeriod(range, site.timezone), currency: site.currency,
    tools: names.events.length > 0 && <GoalPicker events={names.events} goal={goal} first={aimEvent(site.aim)} />,
    notes: { siteId: site.id, timezone: site.timezone, currency: site.currency, editable: admin, marks: placed(noted, web.series), today: isoDate(new Date(), site.timezone) },
  }, card = { siteId: site.id, results, aim, currency: site.currency };
  return <Page title="Overview" actions={<><FilterMenu siteId={site.id} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    {admin && !site.setup_hidden && stepsDone(any) < STEPS.length && <SetupList {...setup} compact />}
    <FilterChips />
    {sorting && <Sorting siteId={site.id} text={sorting} />}
    {seen && !narrowed && <KeepOverview person={member.id} site={{ id: site.id, name: site.name }} period={range.label} at={Date.now()}
      figures={[{ label: "Visitors", value: count(web.totals.visitors) }, { label: "Visits", value: count(web.totals.visits) }, ...(any.paid && came ? [{ label: "Revenue", value: write(came.totals.revenue) }] : [])]} />}
    {/* How things stand. What happened in the period is below, together with the visits it came from. */}
    {any.account && !narrowed && <Stats>
      <Stat label={`Active ${nouns}`} value={count(product.active)} delta={<Delta range={range} value={product.active} previous={earlier.active} />} />
      {recurring ? <><Stat label={`Paying ${nouns}`} value={count(recurring.totals.payers)} delta={<Delta range={range} value={recurring.totals.payers} previous={recurring.totals.openingPayers} before="At the start" />} /><Stat label="Recurring revenue a month" value={write(recurring.totals.closing)} delta={<Delta range={range} value={recurring.totals.closing} previous={recurring.totals.opening} before="At the start" format={write} />} /></>
        : any.paid && <Stat label={`Paying ${nouns}`} value={count(product.paying)} delta={<Delta range={range} value={product.paying} previous={earlier.paying} />} />}
    </Stats>}
    {seen ? <>
      <Section title={results.length ? "Visits and what they brought" : "Website"}>
        <NotedBoard {...board} label={results.length ? "Visits and what they brought" : "Website"} metrics={METRICS} results={results} aim={aim} />
        {counted.length > 0 && web.totals.imported > 0 && <p className={ui.hint}>{counted.map(({ source, days }) => (source === "own" ? `Visits from ${daysText(days)} are kept as sums of each day.` : `${daysText(days)} ${howMany(days) === 1 ? "comes" : "come"} from ${SOURCES[source]}, as sums of each day.`)).join(" ")} Nobody knows what those visitors did later, so rates leave them out.</p>}
      </Section>
      <BreakdownGrid>
        <BreakdownCard {...card} title="Where from" first={lists[0]} empty="No visits in this period." tabs={[{ key: "channel", label: "Channel" }, { key: "referrer", label: "Referrer" }, { key: "utm_campaign", label: "Campaign" }]} />
        <BreakdownCard {...card} title="Pages" first={lists[1]} empty="No page views in this period." tabs={[{ key: "page", label: "Viewed" }, { key: "entry", label: "First" }, { key: "exit", label: "Last" }]} />
        <BreakdownCard {...card} title={credit ? "Places" : "Countries"} first={lists[2]} empty="No visits in this period." tabs={[{ key: "country", label: "Country" }, ...(credit ? [{ key: "region" as const, label: "Region" }, { key: "city" as const, label: "City" }] : [])]} map />
        <BreakdownCard {...card} title="Devices" first={lists[3]} empty="No visits in this period." tabs={[{ key: "device", label: "Type" }, { key: "browser", label: "Browser" }, { key: "os", label: "System" }]} />
        <BreakdownCard {...card} title="Events" first={lists[4]} empty="No events from the browser in this period." tabs={[{ key: "event", label: "Event" }]} />
      </BreakdownGrid>
      {results.length > 0 && <p className={ui.hint}>Whatever came of visits stands with the first visit of whoever did it, even when that was before this period. <Link className={ui.link} href={withQuery(`/${site.id}/sources`, query, { aim: null })}>Sources</Link> can share it out in other ways.</p>}
      {credit && <p className={ui.hint}><span title={HOW_SURE}>Regions and cities are estimated from the network of a visitor.</span>{credit.map(({ text, href }) => <Fragment key={href}> <a className={ui.link} href={href} target="_blank" rel="noreferrer">{text}</a></Fragment>)}</p>}
      {came?.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
    </> : <>
      {results.length > 0 && <Section title="What happened"><NotedBoard {...board} label="What happened" metrics={results.map(({ key, label, unit, hint }) => ({ key, label, unit, hint }))} /></Section>}
      <p className={ui.hint}>Website visits show up here once <Link className={ui.link} href={`/${site.id}/settings?tab=install`}>the script is on your site</Link>. Events from your servers and database already count.</p>
    </>}
  </Page>;
}
