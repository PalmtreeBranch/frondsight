import type { Metadata } from "next";
import Link from "next/link";
import { BreakdownCard, BreakdownGrid } from "@/components/arc-pro/analytics/breakdown-card";
import { GoalPicker, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { MoneyApart } from "@/components/app/money-apart";
import { NothingFits } from "@/components/app/nothing-fits";
import { SetupList } from "@/components/app/setup-list";
import { ShieldLine } from "@/components/app/overview/shield";
import { Sorting } from "@/components/app/sorting";
import { Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { CostsSince } from "@/components/app/visits-since";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { aimEvent, goalIn, mainResult, resultsOf } from "@/lib/aim.ts";
import { can } from "@/lib/auth/roles.ts";
import { cardsOf } from "@/lib/cards.ts";
import { sortingText } from "@/lib/core/rules.ts";
import { isOpenDemo } from "@/lib/demo/open.ts";
import { plural } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { count, money } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { adsUnsplit, earnedEarly } from "@/lib/meanings.ts";
import { NEXT_PLACES } from "@/lib/next-post.ts";
import { later, narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { costsCannot, spendIn } from "@/lib/query/attribution.ts";
import { accountTotals, allSilent, productTotals, silentAccounts } from "@/lib/query/accounts.ts";
import { filterLabel } from "@/lib/query/filters.ts";
import { known } from "@/lib/query/known.ts";
import { boardOf, METRICS } from "@/lib/query/board.ts";
import { broughtBy, choiceRows, outcomes, ratedOf, sinceText } from "@/lib/query/outcomes.ts";
import { recurringTotals } from "@/lib/query/recurring.ts";
import { webOverview } from "@/lib/query/web.ts";
import { toldBy } from "@/lib/history/read.ts";
import { gapsOf, linesOf, turnPoints, undrawnPoints } from "@/lib/history/words.ts";
import { before, chartPeriod, isoDate } from "@/lib/query/range.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { fill } from "@/lib/remember.ts";
import { NotedBoard } from "@/components/notes/noted-board";
import { marks } from "@/lib/query/marks.ts";
import { unusualDays } from "@/lib/query/unusual.ts";
import { placesShown } from "@/lib/places/credit.ts";
import { KeepOverview } from "@/components/app/keep-overview";
import { PlacesCredit } from "@/components/app/places-credit";
import { RenewalsNote, WithoutRenewals } from "@/components/app/renewals";
import { withRenewals } from "@/lib/query/money.ts";
import { readable } from "@/lib/core/website.ts";
import { setupState } from "@/lib/setup.ts";
import { STEPS, stepsDone } from "@/lib/setup-steps.ts";

export const metadata: Metadata = { title: "Overview" };

const together = new Intl.ListFormat("en-GB", { type: "conjunction" });

export default async function Overview({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const page = await openPage(params, searchParams), { site, member, query, range, view } = page, nouns = plural(site.account_noun);
  const [any, origin, credit] = await Promise.all([setupState(site), requestOrigin(), placesShown()]), editable = can(member.role, "manage"), setup = { siteId: site.id, origin, noun: site.account_noun, nouns, signup: site.signup_event, state: any, hosts: site.joined, domains: site.hostnames.map(readable) };
  if (!any.events && !any.past) return <Page narrow title="Overview" lead={`Nothing has been recorded for ${site.name} yet.`}>{editable ? <SetupList {...setup} /> : <p className={ui.hint}>Somebody is still setting this up.</p>}</Page>;

  fill(page, "goal", view.goal);
  const goal = goalIn(text(query.goal), site.aim), results = resultsOf(any, nouns, goal, await titles(site.id)), aim = results.find(({ key }) => key === view.aim)?.key ?? mainResult(results, site.aim), held = range.versus !== "none", seen = any.visit || any.past, sorting = any.visit && sortingText(site);
  // The visits and what they brought follow everything. How the accounts stand follows only what an account keeps, so with anything else it is left out.
  const [{ filters, bar, viewer, any: only }, own] = await Promise.all([narrowed(site, member, query, "money"), narrowed(site, member, query, "accounts")]), stands = any.account && !own.left.length, silent = only && stands ? await silentAccounts(site, own.filters) : null, unsaid = allSilent(silent);
  // The list of the open tab comes with the page: the first one, or what somebody had open the last time. The others are asked for when somebody opens them.
  const cards = cardsOf(!!credit).map(card => ({ ...card, open: (card.tabs.find(({ key }) => key === view.tabs?.[card.name]) ?? card.tabs[0]).key })), open = cards.map(card => card.open);
  const write = (value: number) => money(Math.round(value), site.currency), renewals = withRenewals(query), brought = results.length ? broughtBy(site, range, { by: seen ? open : [], filters, goal, renewals, ads: any.paid }) : null;
  const cannot = costsCannot(filters), none = [null, null] as const, figures = Promise.all([
    webOverview(site, range, filters), brought?.figures.then(async came => [came, await ratedOf(site, range, { filters, goal, renewals, ads: any.paid }, came)] as const) ?? none, results.length && held ? outcomes(site, before(range), { filters, goal, renewals, ads: any.paid }).then(async came => [came, await ratedOf(site, before(range), { filters, goal, renewals, ads: any.paid }, came)] as const) : none,
    only ? stands ? accountTotals(site, range.from, range.to, own.filters) : null : productTotals(site, range.from, range.to), only ? stands ? accountTotals(site, range.previousFrom, range.previousTo, own.filters) : null : productTotals(site, range.previousFrom, range.previousTo),
    any.recurring && stands ? recurringTotals(site, range, own.filters) : null, known(site.id), Promise.all([toldBy(site, range, { filters }), held ? toldBy(site, before(range), { filters }) : null]), marks(site, range, viewer), cannot && any.paid ? spendIn(site, range, "channel") : null,
  ]);
  // On a large site looking for unusual days can take longer than the figures, and then their marks come afterwards.
  const strange = seen && !only ? unusualDays(site, range).catch(() => []) : [];
  // The lists take longest. They wait in line behind the figures, and each comes into its card when it is there.
  const lists = seen ? open.map(key => later(page, choiceRows(site, range, key, { filters, limit: 11, results: results.length > 0, goal, renewals, brought: brought?.lists, viewer }))) : [];
  const [web, [came, part], [past, pastPart], product, earlier, recurring, names, [told, was], noted, costs] = await figures, there = await Promise.race([strange, null]), ads = part ? part.ads : came?.ads;
  const lines = linesOf({ now: told, was, filters, per: range.bucket, noun: site.account_noun });
  const board = {
    ...boardOf(range, web, came, past, { came: part, past: pastPart, unknown: undrawnPoints(range, site, told, was) }), turns: turnPoints(range, site, told), since: sinceText(part, web.totals.visitors, site.timezone), period: chartPeriod(range, site.timezone), currency: site.currency,
    tools: <>{any.paid && (!renewals || !!came?.totals.repeat || !!past?.totals.repeat) && <WithoutRenewals on={!renewals} />}{names.events.length > 0 && <GoalPicker events={names.events} goal={goal} first={aimEvent(site.aim)} />}</>,
    notes: { siteId: site.id, timezone: site.timezone, currency: site.currency, editable: can(member.role, "notes"), marks: noted, unusual: there ?? strange, filtered: only, today: isoDate(new Date(), site.timezone) },
  }, shared = { siteId: site.id, results, aim, currency: site.currency, added: range.added, gaps: gapsOf(told, cards.flatMap(({ tabs }) => tabs.map(({ key }) => key)), filters) };
  const posts = Object.fromEntries(NEXT_PLACES.map(({ place }) => [place, `${carry(`/${site.id}/sources`, query, { view: "links", place })}#builder`]));
  return <Page title="Overview" actions={<>{can(member.role, "share") && <LinkButton href={carry(`/${site.id}/settings`, query, { tab: "sharing" })} variant="secondary">Share</LinkButton>}<FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    {editable && !site.setup_hidden && stepsDone(any) < STEPS.length && <SetupList {...setup} compact />}
    <ShieldLine site={site} editable={editable} />
    {/* The page says at its end where places are from. */}
    <FilterBar {...bar} places={null} />
    {!renewals && any.paid && <RenewalsNote aside={came?.aside} currency={site.currency} />}
    {sorting && <Sorting siteId={site.id} text={sorting} />}
    {seen && !only && !isOpenDemo(site.id) && <KeepOverview person={member.id} site={{ id: site.id, name: site.name }} period={range.label} at={Date.now()}
      figures={[{ label: "Visitors", value: count(web.totals.visitors) }, { label: "Visits", value: count(web.totals.visits) }, ...(any.paid && came ? [{ label: renewals ? "Revenue" : "Revenue without renewals", value: write(came.totals.revenue) }] : [])]} />}
    {seen && only && !told.missing.length && !told.unplaced && !web.totals.visitors && !Object.values(came?.totals ?? {}).some(Boolean) && <NothingFits site={site} range={range} query={query} path={`/${site.id}`} filters={filters} sums none="No visits in this period." />}
    {seen ? <>
      <Section title={results.length ? "Visits and what they brought" : "Website"}>
        <NotedBoard {...board} label={results.length ? "Visits and what they brought" : "Website"} metrics={METRICS} results={results} aim={aim} remembers />
        {lines.map(({ text, byDay }) => <p key={text} className={ui.hint}>{text}{byDay && range.buckets.includes("day") && <> <Link className={ui.link} href={withQuery(`/${site.id}`, query, { per: "day" })}>Show by day</Link></>}</p>)}
        <CostsSince site={site} early={ads?.before && earnedEarly(write(ads.before))} />
        {cannot && costs && <p className={ui.hint}>{adsUnsplit(filterLabel(cannot, site.account_noun))}</p>}
        {any.paid && <MoneyApart site={site} range={range} member={member} filtered={only} />}
      </Section>
      <BreakdownGrid>
        {cards.map(({ open, ...card }, i) => <BreakdownCard key={card.name} {...shared} {...card} by={open} first={lists[i]} posts={card.name === "where" ? posts : undefined} />)}
      </BreakdownGrid>
      {results.length > 0 && <p className={ui.hint}>Whatever came of visits stands with the first visit of whoever did it, even when that was before this period. <Link className={ui.link} href={carry(`/${site.id}/sources`, query)}>Sources</Link> can share it out in other ways.</p>}
      <PlacesCredit />
      {came?.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
    </> : <>
      {results.length > 0 && <Section title="What happened"><NotedBoard {...board} label="What happened" metrics={results.map(({ key, label, unit, hint }) => ({ key, label, unit, hint }))} />{any.paid && <MoneyApart site={site} range={range} member={member} filtered={only} />}</Section>}
      <p className={ui.hint}>Website visits show up here once <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "install" })}>the script is on your site</Link>. Events from your servers and database already count.</p>
    </>}
    {/* How things stand now comes last, because the first screen belongs to what happened. */}
    {any.account && only && !stands && <p className={ui.hint}>How many {nouns} are active or pay cannot be told with {together.format(new Set(own.left.map(({ key, segment }) => `“${filterLabel(key, site.account_noun)}”${segment ? " of the segment" : ""}`)))}. {own.left[0].why}</p>}
    <UnknownAccounts silent={silent} noun={site.account_noun} so="how many are active or pay cannot be told" />
    {product && earlier && !unsaid && <Section title="As things stand"><Stats>
      <Stat label={`Active ${nouns}`} value={count(product.active)} delta={<Delta range={range} value={product.active} previous={earlier.active} />} />
      {recurring ? <><Stat label={`Paying ${nouns}`} value={count(recurring.totals.payers)} delta={<Delta range={range} value={recurring.totals.payers} previous={recurring.totals.openingPayers} before="At the start" />} /><Stat label="Recurring revenue a month" value={write(recurring.totals.closing)} delta={<Delta range={range} value={recurring.totals.closing} previous={recurring.totals.opening} before="At the start" format={write} />} /></>
        : any.paid && <Stat label={`Paying ${nouns}`} value={count(product.paying)} delta={<Delta range={range} value={product.paying} previous={earlier.paying} />} />}
    </Stats></Section>}
  </Page>;
}
