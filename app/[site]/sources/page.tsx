import { AskAdmin } from "@/components/app/ask-admin";
import { SearchTerms } from "@/components/search/terms";
import type { Metadata } from "next";
import type { ComponentProps } from "react";
import Link from "next/link";
import { SignpostIcon } from "@hugeicons/core-free-icons";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { CampaignName } from "@/components/app/campaign-name";
import { QuerySelect, QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkActions, LinkBuilder } from "@/components/app/link-builder";
import { LinkButton } from "@/components/app/link-button";
import { LineTicks, NoLines } from "@/components/app/line-ticks";
import { MoneyApart } from "@/components/app/money-apart";
import { NothingFits } from "@/components/app/nothing-fits";
import { RuleEditor, type Unsorted } from "@/components/app/rule-editor";
import { SeenBefore, UnknownVisit } from "@/components/app/seen-before";
import { SeriesChart } from "@/components/app/series-chart";
import { Sorting } from "@/components/app/sorting";
import { Behind, SourceName } from "@/components/app/source-name";
import { Conversions } from "@/components/app/conversions";
import { AdSource, CostScript, MetaAds, NameOffer, PartNames, type MetaRow } from "@/components/app/ad-sources";
import { PlacesCredit } from "@/components/app/places-credit";
import { RenewalsNote, WithoutRenewals } from "@/components/app/renewals";
import { withRenewals } from "@/lib/query/money.ts";
import { RemoveSpend, SpendForm, SpendImport } from "@/components/app/spend-forms";
import { cx, Delta, Download, NothingEarlier, Page, Section, Stat, Stats, Table, ui, type Head } from "@/components/app/ui";
import { CostsSince, VisitsSince } from "@/components/app/visits-since";
import { goalIn } from "@/lib/aim.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { sortingText } from "@/lib/core/rules.ts";
import { ask, askOne } from "@/lib/query/ask.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { count, money, part, percent, pointLabels, several, times } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { listCampaigns, numberIn } from "@/lib/ingest/campaign.ts";
import { CHANNELS } from "@/lib/ingest/channel.ts";
import { valueLabel } from "@/lib/labels.ts";
import { PLACES, type Tag } from "@/lib/links.ts";
import { narrow, rowAlone, rowFilters } from "@/lib/narrow.ts";
import { nextPost } from "@/lib/next-post.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { narrowed, openPage, rangeProps, text, type Query, type Search } from "@/lib/page.ts";
import { adsUnsplit, earnedEarly } from "@/lib/meanings.ts";
import { isModel, MODELS, UNKNOWN } from "@/lib/query/attribution-math.ts";
import { countClickIds } from "@/lib/ads/conversions.ts";
import { lastDays } from "@/lib/ads/taking.ts";
import { tagOrigin } from "@/lib/domain/names.ts";
import { anythingIn, costsCannot, isSourceBy, LINES, SOURCE_BY, sourceReport, spendIn, type Followed, type SourceFigures, type SourceRow } from "@/lib/query/attribution.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { DIMENSIONS, filterLabel, type Filters } from "@/lib/query/filters.ts";
import { known } from "@/lib/query/known.ts";
import type { New } from "@/lib/query/newcomers.ts";
import { before, isoDate, isRunning, type Range } from "@/lib/query/range.ts";
import { readLink } from "@/lib/query/whole-link.ts";
import { CHOOSES, countMetaCosts, metaState } from "@/lib/ads/meta.ts";
import { differentNames, joinedNames, WHY } from "@/lib/ads/names.ts";
import { costSources, type CostSource } from "@/lib/ads/quiet.ts";
import { dayText } from "@/lib/history/plan.ts";
import { asLeft, fill } from "@/lib/remember.ts";
import { OWN_NAME, scriptTag } from "@/lib/snippet.ts";
import { listSpend } from "@/lib/spend.ts";
import { headings, inOrder, type Column } from "@/lib/tables/order.ts";

export const metadata: Metadata = { title: "Sources" };
const VIEWS = [{ value: "sources", label: "Sources" }, { value: "search", label: "Search terms" }, { value: "links", label: "Campaign links" }, { value: "spend", label: "Ad spend" }, { value: "rules", label: "Channel rules" }];
const CREDIT = Object.entries(MODELS).map(([value, { label }]) => ({ value, label }));
const BY = Object.entries(SOURCE_BY).map(([value, { label }]) => ({ value, label }));

export default async function Sources({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const page = await openPage(params, searchParams), { site, member, range, query } = page, view = VIEWS.find(item => item.value === text(query.view))?.value ?? "sources", editable = can(member.role, "manage"), sorting = sortingText(site), { filters, bar } = await narrowed(site, member, query, view === "search" ? "search" : "money"), counts = view === "sources" || view === "search" || view === "links";
  if (view === "sources") { asLeft(page, "sources"); fill(page, "goal", page.view.goal); }
  return <Page title="Sources" lead="Where visitors come from, and which of those places bring customers." actions={view === "rules" ? undefined : <>{counts && <FilterButton {...bar} />}<RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <div className={ui.tableScroll}><QueryTabs name="view" label="View" fallback="sources" value={view} options={VIEWS} /></div>
    {sorting && <Sorting siteId={site.id} text={sorting} />}
    {counts && view !== "search" && <><FilterBar {...bar} /><VisitsSince site={site} range={range} /></>}
    {counts && view !== "sources" && !withRenewals(query) && <RenewalsNote />}
    {view === "sources" ? <Report site={site} member={member} range={range} query={query} filters={filters} /> : view === "search" ? <SearchTerms site={site} member={member} range={range} query={query} filters={filters} bar={bar} /> : view === "links" ? <Links site={site} range={range} query={query} filters={filters} editable={editable} /> : view === "spend" ? <Spend site={site} member={member} query={query} editable={can(member.role, "spend")} connects={can(member.role, "share")} joins={editable} /> : <Rules site={site} editable={editable} />}
  </Page>;
}

/** What is drawn when the table is sorted by a column. Of a share it is the number that the share is made of. */
const DRAWN: Record<string, Followed> = { visitors: "visitors", leads: "leads", goals: "goals", signups: "signups", rate: "signups", customers: "customers", paid: "customers", perNew: "customers", payments: "payments", revenue: "revenue", each: "revenue", cost: "revenue", return: "revenue", recurring: "recurring" };

async function Report({ site, member, range, query, filters }: { site: Site; member: Insider; range: Range; query: Query; filters: Filters }) {
  const by = isSourceBy(query.by) ? query.by : "channel", model = isModel(query.credit) ? query.credit : "first", goal = goalIn(text(query.goal), null), path = `/${site.id}/sources`;
  const called = await titles(site.id), [has, names, links] = await Promise.all([
    askOne(site.id, "select exists (select 1 from frondsight.sessions where site_id = $1) as visits, exists (select 1 from frondsight.accounts where site_id = $1 and created_at is not null) as accounts, exists (select 1 from frondsight.events where site_id = $1 and revenue is not null) as money, exists (select 1 from frondsight.subscriptions where site_id = $1) as recurring, exists (select 1 from frondsight.leads where site_id = $1) as leads", [site.id]),
    known(site.id), sql<{ id: string; name: string } & Record<Tag, string | null>>("select id, name, utm_source, utm_medium, utm_campaign, utm_content, utm_term from frondsight.links where site_id = $1", [site.id]),
  ]);
  if (!has!.visits && !has!.accounts) return <EmptyState icon={<Icon icon={SignpostIcon} size={20} />} title="No visits recorded yet" description="Put the script on your site, and every visit shows up here with the place it came from." action={<LinkButton href={carry(`/${site.id}/settings`, query, { tab: "install" })}>Add the script</LinkButton>} />;
  const paying = has!.money || has!.recurring, able: Record<Followed, boolean> = { visitors: true, leads: has!.leads, goals: goal !== null, signups: has!.accounts, customers: paying, payments: has!.money, revenue: has!.money, recurring: has!.recurring };
  // Without a column of their own the rows are in the order of what they brought.
  const sorted = DRAWN[text(query.sort) ?? ""], of = sorted && able[sorted] ? sorted : (["revenue", "customers", "signups"] as const).find(key => able[key]) ?? "visitors", ticked = [...new Set([query.line ?? []].flat())].filter(value => !value.includes("\0")).slice(0, 20);
  const renewals = withRenewals(query), wanted = { by, model, goal, filters, renewals }, [report, earlier] = await Promise.all([sourceReport(site, range, { ...wanted, known: true, lines: { of, values: ticked } }), sourceReport(site, before(range), wanted)]);
  const cannot = costsCannot(filters), unsplit = cannot && has!.money && await spendIn(site, range, "channel") ? cannot : null;
  const compared = anythingIn(earlier), Change = (of: Omit<ComponentProps<typeof Delta>, "range">) => (compared ? <Delta range={range} {...of} /> : <NothingEarlier range={range} />);
  const { totals } = report, past = earlier.totals, write = (value: number) => money(value, site.currency), nouns = plural(site.account_noun), linkNames = Object.fromEntries(links.map(link => [link.id, link.name])), spent = report.rows.some(row => row.cost);

  const whole = (value: number | null) => (value === null ? "" : write(Math.round(value))), rate = (value: number | null) => (value === null ? "" : percent(value)), figure = (key: "leads" | "goals" | "signups" | "customers", label: string): Column<SourceFigures> => ({ key, label, cell: row => part(row[key]), value: row => row[key] });
  const share = (of: (row: SourceFigures) => number) => (row: SourceFigures) => (row.visitors && of(row) <= row.visitors ? of(row) / row.visitors : null), signedUp = share(row => row.signups), each = (row: SourceFigures) => (row.visitors && row.revenue > 0 ? row.revenue / row.visitors : null), paid = share(row => row.customers), perNew = ({ cost, against }: SourceRow) => (cost && against!.customers >= .05 ? cost / against!.customers : null), back = ({ cost, against }: SourceRow) => (cost ? against!.revenue / cost : null);
  const columns: Column<SourceRow>[] = [
    { key: "visitors", label: "Visitors", cell: row => count(row.visitors), value: row => row.visitors },
    ...(has!.leads ? [figure("leads", "Leads")] : []),
    ...(goal ? [figure("goals", eventTitle(goal, called))] : []),
    ...(has!.accounts ? [figure("signups", `New ${nouns}`), { key: "rate", label: "Signed up", cell: (row: SourceRow) => rate(signedUp(row)), value: signedUp, of: (row: SourceRow) => row.visitors }] : []),
    ...(paying ? [figure("customers", "New paying"), { key: "paid", label: "Paid", cell: (row: SourceRow) => rate(paid(row)), value: paid, of: (row: SourceRow) => row.visitors }] : []),
    ...(has!.money ? [{ key: "payments", label: "Payments", cell: (row: SourceRow) => part(row.payments), value: (row: SourceRow) => row.payments }, { key: "revenue", label: "Revenue", cell: (row: SourceRow) => write(row.revenue), value: (row: SourceRow) => row.revenue }, { key: "each", label: "Per visitor", cell: (row: SourceRow) => { const amount = each(row); return amount === null ? "" : write(Math.round(amount * 100) / 100); }, value: each, of: (row: SourceRow) => row.visitors }] : []),
    ...(has!.recurring ? [{ key: "recurring", label: "New recurring", cell: (row: SourceRow) => whole(row.recurring || null), value: (row: SourceRow) => row.recurring }] : []),
    ...(spent ? [{ key: "cost", label: "Ad spend", cell: (row: SourceRow) => whole(row.cost || null), value: (row: SourceRow) => row.cost || null }, { key: "perNew", label: "Cost per new paying", cell: (row: SourceRow) => whole(perNew(row)), value: perNew }, { key: "return", label: "Return", cell: (row: SourceRow) => { const amount = back(row); return amount === null ? "" : times(amount); }, value: back }] : []),
  ];
  const { rows, sort } = inOrder(report.rows, columns, text(query.sort)), shown = rows.slice(0, 200), head: Head[] = [{ label: SOURCE_BY[by].label }, ...headings(columns, sort, "sources", path, query)];
  const every = { saved: links, whole: by === "whole_link" ? report.rows.flatMap(row => readLink(row.value) ?? []) : [] }, into = (value: string) => { const step = narrow(by, value, filters, every); return step && withQuery(path, query, { ...step, line: null }); };
  // The accounts behind a number. A row that filters can say brings them along, and any other is named by itself.
  const accounts = (what: New, own: Record<string, string | string[] | null>) => carry(`/${site.id}/accounts`, query, { ...own, new: what, credit: model === "first" ? null : model }), behind = (what: New, value: string) => accounts(what, (rowAlone(by, value, every) && rowFilters(by, value, every)) || { by, row: value });
  const listed: Record<string, [New, [string, string]]> = { signups: ["signed_up", [`new ${site.account_noun}`, `new ${nouns}`]], customers: ["paid", ["new customer", "new customers"]] }, placed = new Set<string>();
  const post = (value: string) => { const place = nextPost(by, value)?.place; if (!place || placed.has(place)) return undefined; placed.add(place); return `${carry(path, query, { view: "links", place })}#builder`; };
  const goals = [...new Set([...(goal ? [goal] : []), ...names.events])].slice(0, 100), script = carry(`/${site.id}/settings`, query, { tab: "install" }), payments = paying ? carry(`/${site.id}/settings`, query, { tab: "payments" }) : undefined;
  const there = new Set(report.rows.map(row => row.value)), gone = ticked.filter(value => !there.has(value)), follows = (report.lines?.values.flatMap((value, k) => (there.has(value) ? [{ value, k }] : [])) ?? []).slice(0, LINES), drawn = columns.find(column => column.key === of)!.label;
  // A row of zeros says less than the sentence about what is in the way.
  const blank = Object.keys(filters).length > 0 && !report.rows.length && !earlier.rows.length;
  return <>
    {!renewals && <RenewalsNote aside={report.aside} currency={site.currency} />}
    {!blank && <Stats>
      <Stat label="Visitors" value={count(totals.visitors)} delta={<Change value={totals.visitors} previous={past.visitors} />} />
      {has!.leads && <Stat label="Leads" value={part(totals.leads)} delta={<Change value={totals.leads} previous={past.leads} format={part} />} />}
      {goal && <Stat label={eventTitle(goal, called)} value={part(totals.goals)} delta={<Change value={totals.goals} previous={past.goals} format={part} />} />}
      {has!.accounts && <Stat label={`New ${nouns}`} value={part(totals.signups)} delta={<Change value={totals.signups} previous={past.signups} format={part} />} />}
      {paying && <Stat label={`New paying ${nouns}`} value={part(totals.customers)} delta={<Change value={totals.customers} previous={past.customers} format={part} />} />}
      {has!.recurring && <Stat label="New recurring" value={write(Math.round(totals.recurring))} delta={<Change value={totals.recurring} previous={past.recurring} format={value => write(Math.round(value))} />} />}
      {has!.money && <Stat label="Revenue" value={write(Math.round(totals.revenue))} delta={<Change value={totals.revenue} previous={past.revenue} format={value => write(Math.round(value))} />} />}
      {report.ads && <Stat label="Return on ad spend" value={times(report.ads.earned / report.ads.spent)} delta={earlier.ads ? <Change value={report.ads.earned / report.ads.spent} previous={earlier.ads.earned / earlier.ads.spent} format={times} /> : !compared && <NothingEarlier range={range} />} note={`${write(Math.round(report.ads.earned))} from ${write(Math.round(report.ads.spent))}`} />}
    </Stats>}
    {has!.money && <MoneyApart site={site} range={range} member={member} filtered={Object.keys(filters).length > 0} />}
    <Section title="From visit to customer" hint={has!.accounts || paying || goal ? MODELS[model].hint : undefined} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "sources", view: null })} />}>
      <div className={ui.picks}>
        <QuerySelect name="by" label="Split by" fallback="channel" value={by} options={BY} keep={{ tabs: "sources" }} />
        {(has!.accounts || paying || goal) && <QuerySelect name="credit" label="Give the credit to" fallback="first" value={model} options={CREDIT} />}
        {goals.length > 0 && <QuerySelect name="goal" label="Also count" fallback="none" keep="goal" value={goal ?? "none"} options={[{ value: "none", label: "No other event" }, ...goals.map(name => ({ value: name, label: eventTitle(name, called) }))]} />}
        {has!.money && (!renewals || totals.payments > totals.customers || past.payments > past.customers) && <WithoutRenewals on={!renewals} />}
      </div>
      {report.known && <SeenBefore script={script} payments={payments} known={report.known} noun={site.account_noun} accounts={!!has!.accounts} paying={!!paying} to={(what, seen) => accounts(what, seen ? { seen: seen.join() } : {})} />}
      {!shown.length ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} none="No visits in this period." /> : <LineTicks most={LINES} gone={gone}>
        {follows.length > 0 ? <section className={cx(ui.card, ui.stack)} aria-label={`${drawn} over time`}>
          <div className={cx(ui.row, ui.between)}><div><h3 className={ui.cardTitle}>{drawn} over time{follows.length === 1 && `, ${valueLabel(by, follows[0].value, linkNames)}`}</h3>{sort && sort !== of ? <p className={ui.hint}>{sort === "cost" ? "What ads cost is often known for several days at once, so the lines show what they brought." : `"${columns.find(column => column.key === sort)!.label}" would jump from point to point, so the lines show the number behind it.`}</p> : of === "visitors" && <p className={ui.hint}>Whoever comes back later counts there as well.</p>}</div><NoLines /></div>
          <SeriesChart key={of} kind="lines" label={drawn} unit={of === "revenue" || of === "recurring" ? "money" : "number"} currency={site.currency} openFrom={isRunning(range) ? report.lines!.points.length - 1 : undefined}
            series={follows.map(({ value }) => ({ key: value, name: valueLabel(by, value, linkNames) }))} points={report.lines!.points.map(({ at, values }) => ({ ...pointLabels(at, range.bucket), values: follows.map(({ k }) => values[k]) }))} />
        </section> : shown.length > 1 && <p className={ui.hint}>Tick up to {LINES} rows to see them over time.</p>}
        <Table label="Sources" head={head} names>
          {shown.map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} names={linkNames} href={into(row.value)} next={post(row.value)} tick={shown.length > 1}>{row.value === UNKNOWN && <UnknownVisit script={script} payments={payments} by={by} />}</SourceName></td>{columns.map(column => <td key={column.key} className={ui.num}>{listed[column.key] ? <Behind href={behind(listed[column.key][0], row.value)} what={listed[column.key][1]} where={`from ${valueLabel(by, row.value, linkNames)}`}>{column.cell(row)}</Behind> : column.cell(row)}</td>)}</tr>)}
        </Table>
      </LineTicks>}
      {has!.leads && shown.some(row => row.leads >= .05) && <p className={ui.hint}><Link className={ui.link} href={carry(`/${site.id}/leads`, query, { by, credit: text(query.credit) })}>What became of the leads</Link>, and what one costs.</p>}
      {has!.money && <CostsSince site={site} since={report.costsSince} early={report.ads?.before && earnedEarly(write(Math.round(report.ads.before)))} />}
      {unsplit && <p className={ui.hint}>{adsUnsplit(filterLabel(unsplit, site.account_noun))}</p>}
      {has!.recurring && shown.some(row => row.recurring) && <p className={ui.hint}>New recurring is what the new customers pay a month. <Link className={ui.link} href={carry(`/${site.id}/revenue`, query, { view: "recurring", split: by, credit: text(query.credit) })}>See what became of all customers from a source</Link>.</p>}
      {rows.length > shown.length && <p className={ui.hint}>The first {shown.length} of {count(rows.length)} are shown. The download has all of them.</p>}
      {by === "utm_campaign" && shown.some(row => numberIn(row.value)) && <p className={ui.hint}>An ad that says only the number of its campaign is listed by that number. <Link className={ui.link} href={`${carry(path, query, { view: "links" })}#campaigns`}>Give it a name</Link>, or bring in what the ads cost with the column Campaign ID.</p>}
      {shown.length > 0 && <PlacesCredit by={by} />}
      {report.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
      {!Object.keys(filters).length && totals.visitors >= 20 && report.direct / totals.visitors > .4 && <p className={ui.hint}>{count(report.direct)} of {count(totals.visitors)} visitors came without saying from where. Links in emails, apps and documents often lose it. <Link className={ui.link} href={carry(path, query, { view: "links" })}>Give those links tags</Link> to see them here.</p>}
    </Section>
  </>;
}

async function Links({ site, range, query, filters, editable }: { site: Site; range: Range; query: Query; filters: Filters; editable: boolean }) {
  const links = await sql<{ id: string; name: string; url: string }>("select id, name, url from frondsight.links where site_id = $1 order by created_at desc", [site.id]);
  const [report, campaigns] = await Promise.all([links.length ? sourceReport(site, range, { by: "link", model: "last_known", filters, renewals: withRenewals(query) }) : null, listCampaigns(site.id, new Date(Date.now() - 90 * 86_400_000))]), of = new Map(report?.rows.map(row => [row.value, row])), place = PLACES.find(({ value }) => value === text(query.place))?.value;
  const behind = (what: New, id: string) => carry(`/${site.id}/accounts`, query, { new: what, by: "link", row: id, credit: "last_known" });
  return <>
    <Section id="builder" title="Make a link" hint="An address with tags tells this page where a visitor came from, also when the browser does not."><LinkBuilder key={place} place={place} siteId={site.id} home={site.hostnames[0] ? `https://${site.hostnames[0]}/` : ""} rules={site.channel_rules} editable={editable} /></Section>
    <Section title="Saved links" hint={links.length ? "Credit goes to the last visit that came from somewhere." : undefined}>{links.length ? <Table label="Saved links" head={[{ label: "Link" }, { label: "Visitors", num: true }, { label: `New ${plural(site.account_noun)}`, num: true }, { label: "New paying", num: true }, { label: "Revenue", num: true }, { label: "", num: true }]}>
      {links.map(link => { const row = of.get(link.id); return <tr key={link.id}><td><span className={ui.itemText}><strong>{link.name}</strong><span className={cx(ui.hint, ui.truncate)} title={link.url}>{link.url.replace(/^https?:\/\//, "")}</span></span></td><td className={ui.num}>{count(row?.visitors ?? 0)}</td><td className={ui.num}><Behind href={behind("signed_up", link.id)} what={[`new ${site.account_noun}`, `new ${plural(site.account_noun)}`]} where={`through ${link.name}`}>{part(row?.signups ?? 0)}</Behind></td><td className={ui.num}><Behind href={behind("paid", link.id)} what={["new customer", "new customers"]} where={`through ${link.name}`}>{part(row?.customers ?? 0)}</Behind></td><td className={ui.num}>{money(row?.revenue ?? 0, site.currency)}</td><td className={ui.num}><LinkActions siteId={site.id} id={link.id} name={link.name} url={link.url} editable={editable} /></td></tr>; })}
    </Table> : <p className={ui.card}>No links saved yet. A link works without being saved. Saving it adds it to this list, with what it brought.</p>}</Section>
    {campaigns.length > 0 && <Section id="campaigns" title="Campaigns from ads" hint={`Many ads say only the number of their campaign. Costs with the column Campaign ID bring the names along, and you can give a name yourself.${Object.keys(filters).length ? " Visitors are counted here without your filters." : ""}`}><Table label="Campaigns with their names" head={[{ label: "Campaign" }, { label: "In the ad account" }, { label: "Visitors in 90 days", num: true }, ...(editable ? [{ label: "", num: true }] : [])]}>
      {campaigns.map(({ id, title, name, source, visitors, tagged }) => <tr key={id}><td>{name ?? <span className={ui.muted}>No name yet</span>}</td><td><span className={ui.itemText}>{title && <span>{title}</span>}<span className={ui.hint}>{[source, id].filter(Boolean).join(", ")}</span></span></td><td className={ui.num}>{count(visitors)}</td>{editable && <td className={ui.num}>{tagged ? <span className={ui.hint}>Named on the link</span> : <CampaignName siteId={site.id} id={id} label={`campaign ${title ?? id}`} name={name} />}</td>}</tr>)}
    </Table></Section>}
  </>;
}

/** The three whose costs can come by themselves, and what stands there before the first ones came. */
const BY_ITSELF = [["google", "Google Ads", "A script in your ad account can send its costs every day."], ["microsoft", "Microsoft Advertising", "A script in your ad account can send its costs every day."], ["meta", "Meta (Facebook and Instagram)", "Its costs can come every night, with a token that you make at Meta."]] as const;
async function Spend({ site, member, query, editable, connects, joins }: { site: Site; member: Insider; query: Query; /** Costs are theirs to write down. */ editable: boolean; /** They may connect an ad account. */ connects: boolean; /** They say which names mean the same. */ joins: boolean }) {
  const [groups, origin, sources, meta, amounts, { offers }, joined] = await Promise.all([listSpend(site.id), requestOrigin(), costSources(site), metaState(site.id, member), countMetaCosts(site.id), differentNames(site.id), joinedNames(site.id)]);
  const today = isoDate(new Date(), site.timezone), channels = [...new Set(["Paid search", "Paid social", ...CHANNELS.filter(name => name !== "Direct"), ...site.channel_rules.map(rule => rule.channel)])], write = (amount: number) => money(amount, site.currency);
  const how = (one: CostSource | undefined, never: string) => (!one ? never : one.last ? `Costs until ${dayText(one.last)}. ${write(one.amount)} in the last 30 days${one.campaigns ? `, for ${several(one.campaigns, "campaign")}` : ""}.` : "Nothing was spent so far."), /* Facebook and Instagram are both Meta, and somebody may have written down the one by hand. What comes by itself says how the connection stands. */ ofPlatform = (platform: string) => ["us", "program", "hand"].flatMap(by => sources.filter(one => one.platform === platform && one.by === by))[0], others = sources.filter(one => one.by === "program" && !BY_ITSELF.some(([platform]) => platform === one.platform)), together = joined.filter(({ kept }) => !kept), seen = groups.some(group => group.clicks !== null || group.impressions !== null);
  const row: MetaRow = { label: meta.label, connected: meta.connected, accounts: meta.accounts.map(({ id, name, currency, chosen, last }) => ({ id, name, currency, chosen, last: last && dayText(last) })), problem: meta.problem?.text ?? null, reading: meta.reading, rest: meta.rest && `The campaigns add up to less than the account on ${several(meta.rest.days, "day")}. The rest, ${write(meta.rest.amount)}, stands as a cost without a campaign.`, doubled: meta.doubled.map(one => `${[one.channel, one.source, one.campaign].filter(Boolean).join(", ")}: ${one.amount === null ? "" : `${write(one.amount)}, `}${one.from === one.to ? dayText(one.from) : `${dayText(one.from)} to ${dayText(one.to)}`}`), costs: amounts, campaigns: meta.campaigns, every: meta.every };
  const takes = can(member.role, "export"), [clicks, tag] = editable && takes && site.keep_click_ids ? await Promise.all([countClickIds(site.id), tagOrigin(site.id, origin)]) : [0, origin];
  return <>
    <Section title="Costs that come by themselves" hint="What ads cost stands beside what they brought when both have the same campaign." action={<Link className={ui.link} href={carry(`/${site.id}/sources`, query, { view: "links" })}>The line for your ads</Link>}><div className={ui.group}>
      {BY_ITSELF.map(([platform, name, never]) => { const one = ofPlatform(platform), on = platform === "meta" && meta.connected; return <AdSource key={platform} siteId={site.id} name={name} source={one?.source ?? null} said={on && meta.reading ? "Reading the costs. This takes a few minutes." : how(one, on ? "Connected. Nothing was spent so far." : never)} quiet={one?.quiet ?? null} waited={joins && one?.by === "program"} open={(platform === "meta" ? connects : editable) ? (on ? "Manage" : "Set up") : undefined}>
        {(platform === "meta" ? connects : editable) && (platform === "meta" ? <MetaAds key={[row.every, ...[...row.accounts, ...row.campaigns].map(({ id, chosen }) => `${id}${chosen}`)].join()} siteId={site.id} row={row} ask={!meta.connected || meta.chooses ? null : <>{CHOOSES} <AskAdmin workspace={site.workspace_id} /></>} /> : <CostScript siteId={site.id} platform={platform} name={name} origin={origin} />)}</AdSource>; })}
      {others.map(one => <AdSource key={one.source ?? ""} siteId={site.id} name={one.label} source={one.source} said={how(one, "")} quiet={one.quiet} waited={joins} />)}
    </div></Section>
    {joins && offers.length > 0 && <Section title="Costs and visits with different names" hint="What an ad cost stands in one line, and what it brought in another. Nothing is joined before you say so.">
      <div className={ui.group}>{offers.slice(0, 10).map(offer => <NameOffer key={JSON.stringify([offer.kind, offer.source, offer.says])} siteId={site.id} offer={{ kind: offer.kind, says: offer.says, source: offer.source, cost: `${write(offer.amount)}${offer.kind === "campaign" && offer.source ? ` at ${offer.source}` : ""}, ${offer.from === offer.to ? dayText(offer.from) : `${dayText(offer.from)} to ${dayText(offer.to)}`}.`, names: offer.visits.slice(0, 20).map(({ name, visitors, why }) => ({ name, said: `${several(visitors, "visitor")} came with ${name}. ${WHY[why]}` })) }} />)}</div>
      {offers.length > 10 && <p className={ui.hint}>The most expensive 10 of {count(offers.length)} are shown.</p>}</Section>}
    {editable && <Section title="Bring in a file" hint={`What you download at an ad platform, or a table of your own. Amounts are in ${site.currency}.`} action={<SpendForm siteId={site.id} currency={site.currency} channels={channels} today={today} />}><SpendImport siteId={site.id} currency={site.currency} channels={channels} today={today} /></Section>}
    <Section title="Saved">{groups.length ? <Table label="Ad spend" head={[{ label: "Channel" }, { label: "Source" }, { label: "Campaign" }, { label: "Days" }, ...(seen ? [{ label: "Shown", num: true }, { label: "Clicks", num: true }, { label: "Per click", num: true }] : []), { label: "Amount", num: true }, { label: "", num: true }]}>
      {groups.map(group => <tr key={JSON.stringify([group.channel, group.source, group.campaign])}><td>{group.channel}</td><td>{group.source ?? <span className={ui.muted}>None</span>}</td><td><span className={ui.itemText}><span className={ui.truncate}>{group.campaign ?? <span className={ui.muted}>None</span>}</span>{group.title && <span className={ui.hint}>{group.title} in the ad account</span>}</span></td><td className={ui.nowrap}>{group.from === group.to ? group.from : `${group.from} to ${group.to}`}</td>{seen && <><td className={ui.num}>{group.impressions !== null && count(group.impressions)}</td><td className={ui.num}>{group.clicks !== null && count(group.clicks)}</td><td className={ui.num}>{!!group.clicks && write(group.clicked / group.clicks)}</td></>}<td className={ui.num}>{write(group.amount)}</td><td className={ui.num}>{editable && <RemoveSpend siteId={site.id} group={{ channel: group.channel, source: group.source, campaign: group.campaign }} />}</td></tr>)}
    </Table> : <p className={ui.card}>No ad spend yet.{editable ? "" : " An editor or an admin can add it."}</p>}</Section>
    {joins && together.length > 0 && <Section title="Joined names" hint="These costs are called what your visits are called."><div className={ui.group}>{together.map(({ id, says, name }) => <div key={id} className={ui.item}><span className={ui.itemText}>{says} counts as {name}</span><PartNames siteId={site.id} id={id} label={`${says} counts as ${name}`} /></div>)}</div></Section>}
    {editable && <Conversions siteId={site.id} on={site.keep_click_ids} kept={clicks} days={lastDays(site)} line={scriptTag(tag, site.id, `${tag === origin ? "" : ` ${OWN_NAME[0]}="${OWN_NAME[1]}"`} data-click-ids="true"`)} ask={takes ? undefined : <AskAdmin workspace={site.workspace_id} right="export" />} />}
    {editable && <Section title="Send it from a program of your own" hint="With a key from Settings, API and assistants. The same day and campaign sent again replaces the amount, and 0 takes it away."><CodeBlock language="bash" filename="Terminal" code={`curl ${origin}/api/v1/spend \\\n  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \\\n  -d '{"rows":[{"date":"${today}","source":"google","campaign":"spring-launch","amount":250,"clicks":120,"impressions":4100}]}'`} /></Section>}
  </>;
}

async function Rules({ site, editable }: { site: Site; editable: boolean }) {
  const since = new Date(Date.now() - 90 * 86_400_000);
  const unsorted = await ask<Unsorted>(site.id,
    `select * from (select 'utm_source' as field, utm_source as value, count(distinct visitor_id)::int as visitors, min(channel) as channel from frondsight.sessions where site_id = $1 and started_at > $2 and channel = 'Other campaign' and utm_source is not null group by 2
     union all select 'referrer_host', referrer_host, count(distinct visitor_id)::int, min(channel) from frondsight.sessions where site_id = $1 and started_at > $2 and channel = 'Referral' and referrer_host is not null and utm_source is null group by 2) x order by visitors desc, value limit 8`, [site.id, since]);
  return <Section title="Channel rules" hint={`Visits are sorted into channels such as ${CHANNELS.slice(1, 3).map(name => name.toLowerCase()).join(", ")} and ${CHANNELS[3].toLowerCase()} on their own. Add a rule for what only you know, such as a podcast you sponsor. Rules are tried from the top, and also change visits from before.`}>
    {editable ? <RuleEditor key={JSON.stringify(site.channel_rules)} siteId={site.id} rules={site.channel_rules} channels={[...new Set([...CHANNELS, ...site.channel_rules.map(rule => rule.channel)])]} unsorted={unsorted} /> : site.channel_rules.length ? <Table label="Channel rules" head={[{ label: "When" }, { label: "Value" }, { label: "Counts as" }]}>{site.channel_rules.map(rule => <tr key={rule.id}><td>{DIMENSIONS[({ referrer_host: "referrer", landing_path: "entry" } as Record<string, "referrer" | "entry">)[rule.field] ?? (rule.field as "utm_source")].label}</td><td>{rule.value}</td><td>{rule.channel}</td></tr>)}</Table> : <p className={ui.card}>There are no rules. An editor or an admin can add them.</p>}
  </Section>;
}
