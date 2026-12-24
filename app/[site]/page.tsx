import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { BreakdownCard, BreakdownGrid, type BreakdownTab } from "@/components/arc-pro/analytics/breakdown-card";
import { GoalPicker, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { SetupList } from "@/components/app/setup-list";
import { Sorting } from "@/components/app/sorting";
import { Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { aimEvent, goalIn, mainResult, resultsOf } from "@/lib/aim.ts";
import { sortingText } from "@/lib/core/rules.ts";
import { plural } from "@/lib/core/sites.ts";
import { count, money } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { NEXT_PLACES } from "@/lib/next-post.ts";
import { later, narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { accountTotals, allSilent, productTotals, silentAccounts } from "@/lib/query/accounts.ts";
import { filterLabel } from "@/lib/query/filters.ts";
import { known } from "@/lib/query/known.ts";
import { boardOf, METRICS } from "@/lib/query/board.ts";
import { broughtBy, choiceRows, outcomes } from "@/lib/query/outcomes.ts";
import { recurringTotals } from "@/lib/query/recurring.ts";
import { webOverview, type SeriesPoint } from "@/lib/query/web.ts";
import { daysText } from "@/lib/history/plan.ts";
import { whoCounted } from "@/lib/history/read.ts";
import { howMany, SOURCES } from "@/lib/history/rows.ts";
import { before, chartPeriod, isoDate } from "@/lib/query/range.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { fill } from "@/lib/remember.ts";
import { NotedBoard } from "@/components/notes/noted-board";
import { marks, type Mark } from "@/lib/query/marks.ts";
import { placesShown } from "@/lib/places/credit.ts";
import { HOW_SURE } from "@/lib/places/show.ts";
import { KeepOverview } from "@/components/app/keep-overview";
import { setupState } from "@/lib/setup.ts";
import { STEPS, stepsDone } from "@/lib/setup-steps.ts";

export const metadata: Metadata = { title: "Overview" };

/** Marks with the number of their point. In the night of a year that has an hour twice, two points have the same time, and the marks stand in their order. */
const placed = (noted: Mark[], series: SeriesPoint[]) => { let from = 0; return noted.flatMap(mark => { const point = series.findIndex(({ at }, i) => i >= from && at === mark.at); if (point < 0) return []; from = point + 1; return [{ ...mark, point }]; }); };
/** The cards with their tabs. The list of the open tab comes with the page: the first one, or what somebody had open the last time. The others are asked for when somebody opens them. */
const CARDS = [
  { name: "where", title: "Where from", empty: "No visits in this period.", tabs: [{ key: "channel", label: "Channel" }, { key: "service", label: "Service" }, { key: "utm_campaign", label: "Campaign" }] },
  { name: "pages", title: "Pages", empty: "No page views in this period.", tabs: [{ key: "page", label: "Viewed" }, { key: "entry", label: "First" }, { key: "exit", label: "Last" }] },
  { name: "places", title: "Countries", empty: "No visits in this period.", tabs: [{ key: "country", label: "Country" }], map: true },
  { name: "devices", title: "Devices", empty: "No visits in this period.", tabs: [{ key: "device", label: "Type" }, { key: "browser", label: "Browser" }, { key: "os", label: "System" }] },
  { name: "did", title: "Events", empty: "No events in this period.", tabs: [{ key: "event", label: "Event" }] },
] satisfies { name: string; title: string; empty: string; tabs: BreakdownTab[]; map?: boolean }[];
/** Only where a file for places is there. */
const PLACES: BreakdownTab[] = [{ key: "region", label: "Region" }, { key: "city", label: "City" }];

const together = new Intl.ListFormat("en-GB", { type: "conjunction" });

export default async function Overview({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const page = await openPage(params, searchParams), { site, member, query, range, view } = page, nouns = plural(site.account_noun);
  const [any, origin, credit] = await Promise.all([setupState(site), requestOrigin(), placesShown()]), admin = member.role === "admin", setup = { siteId: site.id, origin, noun: site.account_noun, nouns, signup: site.signup_event, state: any };
  if (!any.events && !any.past) return <Page narrow title="Overview" lead={`Nothing has been recorded for ${site.name} yet.`}>{admin ? <SetupList {...setup} /> : <p className={ui.hint}>An admin is still setting this up.</p>}</Page>;

  fill(page, "goal", view.goal);
  const goal = goalIn(text(query.goal), site.aim), results = resultsOf(any, nouns, goal), aim = results.find(({ key }) => key === view.aim)?.key ?? mainResult(results, site.aim), held = range.versus !== "none", seen = any.visit || any.past, sorting = any.visit && sortingText(site);
  // The visits and what they brought follow everything. How the accounts stand follows only what an account keeps, so with anything else it is left out.
  const [{ filters, bar, viewer, any: only }, own] = await Promise.all([narrowed(site, member, query, "money"), narrowed(site, member, query, "accounts")]), stands = any.account && !own.left.length, silent = only && stands ? await silentAccounts(site, own.filters) : null, unsaid = allSilent(silent);
  const cards = CARDS.map(card => { const tabs: BreakdownTab[] = card.name === "places" && credit ? [...card.tabs, ...PLACES] : card.tabs; return { ...card, title: card.name === "places" && credit ? "Places" : card.title, tabs, open: (tabs.find(({ key }) => key === view.tabs?.[card.name]) ?? tabs[0]).key }; }), open = cards.map(card => card.open);
  const write = (value: number) => money(Math.round(value), site.currency), brought = results.length ? broughtBy(site, range, { by: seen ? open : [], filters, goal }) : null;
  const figures = Promise.all([
    webOverview(site, range, filters), brought?.figures ?? null, results.length && held ? outcomes(site, before(range), { filters, goal }) : null,
    only ? stands ? accountTotals(site, range.from, range.to, own.filters) : null : productTotals(site, range.from, range.to), only ? stands ? accountTotals(site, range.previousFrom, range.previousTo, own.filters) : null : productTotals(site, range.previousFrom, range.previousTo),
    any.recurring && stands ? recurringTotals(site, range, own.filters) : null, known(site.id), whoCounted(site, range), marks(site, range, viewer),
  ]);
  // The lists take longest. They wait in line behind the figures, and each comes into its card when it is there.
  const lists = seen ? open.map(key => later(page, choiceRows(site, range, key, { filters, limit: 6, results: results.length > 0, goal, brought: brought?.lists, viewer }))) : [];
  const [web, came, past, product, earlier, recurring, names, counted, noted] = await figures;
  const board = {
    ...boardOf(range, web, came, past), period: chartPeriod(range, site.timezone), currency: site.currency,
    tools: names.events.length > 0 && <GoalPicker events={names.events} goal={goal} first={aimEvent(site.aim)} />,
    notes: { siteId: site.id, timezone: site.timezone, currency: site.currency, editable: admin, marks: placed(noted, web.series), today: isoDate(new Date(), site.timezone) },
  }, shared = { siteId: site.id, results, aim, currency: site.currency, added: range.added };
  const posts = Object.fromEntries(NEXT_PLACES.map(({ place }) => [place, `${carry(`/${site.id}/sources`, query, { view: "links", place })}#builder`]));
  return <Page title="Overview" actions={<>{admin && <LinkButton href={`/${site.id}/settings?tab=sharing`} variant="secondary">Share</LinkButton>}<FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    {admin && !site.setup_hidden && stepsDone(any) < STEPS.length && <SetupList {...setup} compact />}
    {/* The page says at its end where places are from. */}
    <FilterBar {...bar} places={null} />
    {sorting && <Sorting siteId={site.id} text={sorting} />}
    {seen && !only && <KeepOverview person={member.id} site={{ id: site.id, name: site.name }} period={range.label} at={Date.now()}
      figures={[{ label: "Visitors", value: count(web.totals.visitors) }, { label: "Visits", value: count(web.totals.visits) }, ...(any.paid && came ? [{ label: "Revenue", value: write(came.totals.revenue) }] : [])]} />}
    {/* How things stand. What happened in the period is below, together with the visits it came from. */}
    {any.account && only && !stands && <p className={ui.hint}>How many {nouns} are active or pay cannot be told with {together.format(new Set(own.left.map(({ key, segment }) => `“${filterLabel(key, site.account_noun)}”${segment ? " of the segment" : ""}`)))}. {own.left[0].why}</p>}
    <UnknownAccounts silent={silent} noun={site.account_noun} so="how many are active or pay cannot be told" />
    {product && earlier && !unsaid && <Stats>
      <Stat label={`Active ${nouns}`} value={count(product.active)} delta={<Delta range={range} value={product.active} previous={earlier.active} />} />
      {recurring ? <><Stat label={`Paying ${nouns}`} value={count(recurring.totals.payers)} delta={<Delta range={range} value={recurring.totals.payers} previous={recurring.totals.openingPayers} before="At the start" />} /><Stat label="Recurring revenue a month" value={write(recurring.totals.closing)} delta={<Delta range={range} value={recurring.totals.closing} previous={recurring.totals.opening} before="At the start" format={write} />} /></>
        : any.paid && <Stat label={`Paying ${nouns}`} value={count(product.paying)} delta={<Delta range={range} value={product.paying} previous={earlier.paying} />} />}
    </Stats>}
    {seen && only && !web.totals.visitors && !Object.values(came?.totals ?? {}).some(Boolean) && <NothingFits site={site} range={range} query={query} path={`/${site.id}`} filters={filters} none="No visits in this period." />}
    {seen ? <>
      <Section title={results.length ? "Visits and what they brought" : "Website"}>
        <NotedBoard {...board} label={results.length ? "Visits and what they brought" : "Website"} metrics={METRICS} results={results} aim={aim} remembers />
        {counted.length > 0 && web.totals.imported > 0 && <p className={ui.hint}>{counted.map(({ source, days }) => (source === "own" ? `Visits from ${daysText(days)} are kept as sums of each day.` : `${daysText(days)} ${howMany(days) === 1 ? "comes" : "come"} from ${SOURCES[source]}, as sums of each day.`)).join(" ")} Nobody knows what those visitors did later, so rates leave them out.</p>}
      </Section>
      <BreakdownGrid>
        {cards.map(({ open, ...card }, i) => <BreakdownCard key={card.name} {...shared} {...card} by={open} first={lists[i]} posts={card.name === "where" ? posts : undefined} />)}
      </BreakdownGrid>
      {results.length > 0 && <p className={ui.hint}>Whatever came of visits stands with the first visit of whoever did it, even when that was before this period. <Link className={ui.link} href={carry(`/${site.id}/sources`, query)}>Sources</Link> can share it out in other ways.</p>}
      {credit && <p className={ui.hint}><span title={HOW_SURE}>Regions and cities are estimated from the network of a visitor.</span>{credit.map(({ text, href }) => <Fragment key={href}> <a className={ui.link} href={href} target="_blank" rel="noreferrer">{text}</a></Fragment>)}</p>}
      {came?.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
    </> : <>
      {results.length > 0 && <Section title="What happened"><NotedBoard {...board} label="What happened" metrics={results.map(({ key, label, unit, hint }) => ({ key, label, unit, hint }))} /></Section>}
      <p className={ui.hint}>Website visits show up here once <Link className={ui.link} href={`/${site.id}/settings?tab=install`}>the script is on your site</Link>. Events from your servers and database already count.</p>
    </>}
  </Page>;
}
