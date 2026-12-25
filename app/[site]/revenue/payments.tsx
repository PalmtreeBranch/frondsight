import Link from "next/link";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { takesOut } from "@/components/app/ask-admin";
import { QuerySelect } from "@/components/app/controls";
import { MoneyApart } from "@/components/app/money-apart";
import { NothingFits } from "@/components/app/nothing-fits";
import { Bars, cx, Delta, Download, Section, Stat, Stats, Table, ui, type Head } from "@/components/app/ui";
import { PayerLink } from "@/components/app/payer";
import { PlacesCredit } from "@/components/app/places-credit";
import { RenewalsNote, WithoutRenewals } from "@/components/app/renewals";
import { SourceName } from "@/components/app/source-name";
import { StepMenu } from "@/components/app/step-menu";
import { CostsSince } from "@/components/app/visits-since";
import { resultsOf } from "@/lib/aim.ts";
import type { Role } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { titles } from "@/lib/event-names.ts";
import { dateTime, money, part, percent, times } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import type { Tag } from "@/lib/links.ts";
import { accountName } from "@/lib/names.ts";
import { earnedEarly, MEANINGS, PAYMENTS } from "@/lib/meanings.ts";
import { narrow } from "@/lib/narrow.ts";
import { text, type Query } from "@/lib/page.ts";
import { withPayers } from "@/lib/payments/payer.ts";
import { doubled } from "@/lib/payments/twice.ts";
import { twiceWords } from "@/lib/payments/words.ts";
import { propKeys } from "@/lib/query/accounts.ts";
import { isModel, MODELS, type Model } from "@/lib/query/attribution-math.ts";
import { isSourceBy, moneyReport, SOURCE_BY, type MoneyBy } from "@/lib/query/attribution.ts";
import { boardOf } from "@/lib/query/board.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { asksVisit, type Filters } from "@/lib/query/filters.ts";
import { isListed, LISTED, PAID_FOR, REVENUE_PARTS, withRenewals } from "@/lib/query/money.ts";
import { outcomes, ratedOf, sinceText } from "@/lib/query/outcomes.ts";
import { before, chartPeriod, type Range } from "@/lib/query/range.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { webOverview } from "@/lib/query/web.ts";
import { readLink } from "@/lib/query/whole-link.ts";
import { headings, inOrder, type Column } from "@/lib/tables/order.ts";

const days = (value: number | null) => (value === null ? "Unknown" : value < 1 ? "The same day" : `${Math.round(value)} ${Math.round(value) === 1 ? "day" : "days"}`);

/** What was paid, and the visits that led to it. */
export async function Payments({ site, range, query, filters, member }: { site: Site; range: Range; query: Query; filters: Filters; member: { id: string; role: Role } }) {
  const nouns = plural(site.account_noun), noun = site.account_noun, path = `/${site.id}/revenue`, takes = takesOut(site, member.role);
  const [keys, links] = await Promise.all([propKeys(site.id), sql<{ id: string; name: string } & Record<Tag, string | null>>("select id, name, utm_source, utm_medium, utm_campaign, utm_content, utm_term from frondsight.links where site_id = $1", [site.id])]), linkNames = Object.fromEntries(links.map(link => [link.id, link.name]));
  const options = [...Object.entries(SOURCE_BY).map(([value, { label }]) => ({ value, label })), ...keys.map(key => ({ value: `prop:${key}`, label: key }))], by = (options.find(option => option.value === text(query.by))?.value ?? "channel") as MoneyBy, model = isModel(query.credit) ? query.credit : "first", owned = by.startsWith("prop:"), renewals = withRenewals(query), asks = text(query.for), only = isListed(asks) ? asks : undefined;
  const [report, twice, called] = await Promise.all([moneyReport(site, range, { by, model, filters, renewals, only, latest: 50 }), doubled(site.id), titles(site.id)]), hidden = notSingly(filters), { totals, previous, timing } = report, latest = await withPayers(site.id, report.recent.map(row => ({ ...row, whose: row.props, props: { customer: row.customer, payment: row.payment } }))), paged = latest.some(row => row.payer), write = (value: number) => money(Math.round(value), site.currency);
  // The same figures as on the overview, so the two pages never say something else about the same days.
  const asked = { filters, model, renewals }, earlier = before(range), rated = async (range: Range) => { const wanted = { ...asked, ads: true }, came = await outcomes(site, range, wanted); return { came, part: await ratedOf(site, range, wanted, came) }; };
  const [web, now, past] = await Promise.all([webOverview(site, range, filters), rated(range), range.versus === "none" ? null : rated(earlier)]), visited = web.totals.visitors > 0 || web.previous.visitors > 0;
  const results = resultsOf({ account: false, lead: null, paid: true, recurring: false }, nouns, null).reverse(), board = boardOf(range, web, { ...now.came, ads: null }, past && { ...past.came, ads: null }, { came: now.part && { ...now.part, ads: null }, past: past?.part && { ...past.part, ads: null } }), adsBefore = past && (past.part ? past.part.ads : past.came.ads);
  const positive = report.rows.reduce((sum, row) => sum + Math.max(0, row.revenue), 0), names = Object.keys(MODELS) as Model[], spent = report.rows.some(row => row.cost);
  type Row = (typeof report.rows)[number];
  const some = (value: number | null, text: (value: number) => string) => (value === null ? "" : text(value)), perNew = ({ cost, against }: Row) => (cost && against!.customers >= .05 ? cost / against!.customers : null), back = ({ cost, against }: Row) => (cost ? against!.revenue / cost : null);
  const columns: Column<Row>[] = [
    { key: "revenue", label: "Revenue", cell: row => write(row.revenue), value: row => row.revenue }, { key: "share", label: "Share", cell: row => (positive && row.revenue > 0 ? percent(row.revenue / positive) : ""), value: row => row.revenue }, { key: "customers", label: `New paying ${nouns}`, cell: row => (row.customers ? part(row.customers) : ""), value: row => row.customers },
    ...(spent ? [{ key: "cost", label: "Ad spend", cell: (row: Row) => some(row.cost || null, write), value: (row: Row) => row.cost || null }, { key: "perNew", label: "Cost per new paying", cell: (row: Row) => some(perNew(row), write), value: perNew }, { key: "return", label: "Return", cell: (row: Row) => some(back(row), times), value: back }] : []),
  ];
  const { rows, sort } = inOrder(report.rows, columns, text(query.sort)), shown = rows.slice(0, 100), head: Head[] = [{ label: options.find(option => option.value === by)!.label }, ...headings(columns, sort, "revenue", path, query)];
  const into = (value: string) => { const step = isSourceBy(by) ? narrow(by, value, filters, { saved: links, whole: by === "whole_link" ? report.rows.flatMap(row => readLink(row.value) ?? []) : [] }) : null; return step && withQuery(path, query, step); };
  // A row of zeros says less than the sentence about what is in the way.
  const blank = Object.keys(filters).length > 0 && !shown.length && !totals.payers && !previous.payers && !totals.revenue && !previous.revenue;
  return <>
    {!blank && <>{!renewals && <RenewalsNote aside={totals.aside} currency={site.currency} />}<MetricBoard label="Revenue over time" apart results={visited ? results : results.slice(0, 1)} metrics={[{ key: "payments", label: "Payments", unit: "count", hint: PAYMENTS }, ...(visited ? [{ key: "visitors", label: "Visitors", unit: "count", hint: MEANINGS.visitors } as const] : [])]} {...board} since={sinceText(now.part, web.totals.visitors, site.timezone)} currency={site.currency} period={chartPeriod(range, site.timezone)} tools={(!renewals || totals.repeat > 0 || previous.repeat > 0) && <WithoutRenewals on={!renewals} />} />
    <Stats>
      {REVENUE_PARTS.map(({ key, label }) => (key === "refunds" || (!totals[key] && !previous[key] && key !== "fresh") ? null : <Stat key={key} label={label} value={write(totals[key])} delta={<Delta range={range} value={totals[key]} previous={previous[key]} format={write} />} />))}
      <Stat label="Refunds" value={write(Math.abs(totals.refunds))} delta={<Delta range={range} value={-totals.refunds} previous={-previous.refunds} lowerIsBetter format={write} />} />
      {!visited && <Stat label={`New paying ${nouns}`} value={part(totals.customers)} delta={<Delta range={range} value={totals.customers} previous={previous.customers} format={part} />} />}
      <Stat label={`Paying ${nouns}`} value={part(totals.payers)} delta={<Delta range={range} value={totals.payers} previous={previous.payers} format={part} />} />
      {renewals && <Stat label={`Per paying ${noun}`} value={totals.payers >= .05 ? write((totals.revenue - totals.unlinked) / totals.payers) : "None"} />}
      {report.ads && <Stat label="Return on ad spend" value={times(report.ads.earned / report.ads.spent)} delta={adsBefore && <Delta range={range} value={report.ads.earned / report.ads.spent} previous={adsBefore.earned / adsBefore.spent} format={times} />} note={`${write(report.ads.earned)} from ${write(report.ads.spent)}`} />}
    </Stats><CostsSince site={site} since={report.costsSince} early={report.ads?.before && earnedEarly(write(report.ads.before))} /></>}
    <MoneyApart site={site} range={range} member={member} filtered={Object.keys(filters).length > 0} asks />
    <Section title="Where the money comes from" hint={owned ? `By what each ${noun} has as its ${by.slice(5)} now.` : MODELS[model].hint} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "revenue" })} />}>
      <div className={ui.picks}><QuerySelect name="by" label="Split by" fallback="channel" value={by} options={options} keep={{ tabs: "revenue" }} />{!owned && <QuerySelect name="credit" label="Give the credit to" fallback="first" value={model} options={names.map(value => ({ value, label: MODELS[value].label }))} />}</div>
      {!shown.length ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} none="No payments in this period." /> : <Table label="Revenue by source" head={head} names>
        {shown.map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} names={linkNames} href={into(row.value)} /></td>{columns.map(column => <td key={column.key} className={ui.num}>{column.cell(row)}</td>)}</tr>)}
      </Table>}
      {shown.length > 0 && <PlacesCredit by={by} />}
      {!owned && report.unknown - totals.unlinked >= .5 && <p className={ui.hint}>{write(report.unknown - totals.unlinked)} came from {nouns} without a recorded visit. That is normal for {nouns} from before the script was added. If newer ones are missing too, <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "install" })}>let the page say who is signed in</Link>, and <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>let every payment carry its visit</Link>.</p>}
      {report.untold >= .5 && <p className={ui.hint}>{write(report.untold)} more came without a recorded visit. Nobody knows whether that fits your filters, so it is left out.</p>}
      {totals.unlinked >= .5 && <p className={ui.hint}>{write(totals.unlinked)} came in payments that do not say which {noun} paid. Unless the provider says what they were for, they count as other payments. <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>Tie payments to {nouns}</Link>.</p>}
      {twice && <p className={ui.hint}>{twiceWords(twice).title}. {twiceWords(twice).text} <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>Say which of the two counts</Link>.</p>}
      {!report.ads && !owned && <p className={ui.hint}><Link className={ui.link} href={carry(`/${site.id}/sources`, query, { view: "spend" })}>Add what you spend on ads</Link> to see what a new {noun} costs and what you get back.</p>}
      {report.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow. Choose a shorter one for exact numbers.</p>}
    </Section>
    {!owned && shown.length > 1 && <Section title="The same money, credited in every way" hint="A source that earns much more under First visit introduces people. One that earns more under Last visit closes them. If a row hardly changes, you can trust it either way.">
      <Table label="Revenue under every way to give credit" head={[{ label: SOURCE_BY[by as keyof typeof SOURCE_BY].label }, ...names.map(name => ({ label: MODELS[name].label, num: true, href: withQuery(path, query, { credit: name === "first" ? null : name }), chosen: name === model }))]} names>
        {shown.slice(0, 12).map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} names={linkNames} /></td>{names.map(name => <td key={name} className={ui.num} data-chosen={name === model ? "" : undefined}>{write(row.models[name])}</td>)}</tr>)}
      </Table>
    </Section>}
    {report.paths.length > 0 && <Section title="The way to a first payment" hint={`Every visit of the ${nouns} that paid in this period, up to the first payment.`}>
      <div className={cx(ui.card)}><ol className={ui.paths}>{report.paths.map(route => <li key={route.steps.join()}><span className={ui.pathSteps}>{route.steps.map((step, i) => <span key={i}>{i > 0 && <i aria-hidden="true">→ </i>}{step}</span>)}</span><span className={ui.muted}>{route.customers >= .05 ? `${part(route.customers)} new, ${days(route.days).toLowerCase()}, ` : ""}{write(route.revenue).replace(" ", "\u00a0")}</span></li>)}</ol></div>
      {timing.known > 0 && <div className={ui.columns}>
        <section className={cx(ui.card, ui.stack)} aria-label="Time to the first payment"><div><h3 className={ui.cardTitle}>From the first visit to the first payment</h3><p className={ui.hint}>Usually {days(timing.days).toLowerCase()}.</p></div><Bars rows={timing.byDays.map(row => ({ label: row.label, value: row.customers }))} /></section>
        <section className={cx(ui.card, ui.stack)} aria-label="Visits before the first payment"><div><h3 className={ui.cardTitle}>Visits before the first payment</h3><p className={ui.hint}>Usually {Math.round(timing.visits ?? 0)}. Later direct visits are not counted, because those are people using the product.</p></div><Bars rows={timing.byVisits.map(row => ({ label: row.label, value: row.customers }))} /></section>
      </div>}
    </Section>}
    {hidden && (report.recent.length > 0 || only) && <Section title="Latest payments"><p className={ui.card}>{hidden}</p></Section>}
    {!hidden && (latest.length > 0 || only) && <Section title="Latest payments"><div className={ui.picks}><QuerySelect name="for" label="Show" fallback="all" value={only ?? "all"} options={[{ value: "all", label: "All payments" }, ...Object.entries(LISTED).map(([value, { label }]) => ({ value, label }))]} /></div>{!latest.length ? <p className={ui.card}>None of these in this period.</p> : <Table label="Payments, the latest first" head={[{ label: "When" }, { label: noun.charAt(0).toUpperCase() + noun.slice(1) }, { label: "What for" }, { label: "Event" }, { label: "Channel" }, { label: "Amount", num: true }, ...(paged ? [{ label: "Who paid" }] : []), ...(takes ? [{ label: "" }] : [])]}>
      {latest.map(row => <tr key={row.id}><td className={ui.nowrap}>{dateTime(row.ts, site.timezone)}</td><td>{row.account_id ? <Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`, query)}>{accountName(site, row.account_id, row.whose)}</Link> : <span className={ui.muted}>Not linked</span>}</td><td className={ui.nowrap}>{PAID_FOR[row.kind]}{row.plan && <span className={ui.cellSub}>{row.plan}</span>}</td><td>{eventTitle(row.name, called)}</td><td>{row.channel ?? <span className={ui.muted}>{row.visited ? "Unknown" : "No known visit"}</span>}</td><td className={ui.num} title={row.was_currency && row.was !== null ? `Paid as ${money(row.was, row.was_currency)}, and counted by the rate of its day.` : undefined}>{money(row.revenue, site.currency)}{row.was_currency && row.was !== null && <span className={ui.muted}> from {money(row.was, row.was_currency)}</span>}</td>{paged && <td className={ui.nowrap}>{row.payer && <PayerLink payer={row.payer} />}</td>}{takes && <td className={ui.num}><StepMenu siteId={site.id} step={{ id: row.id, name: row.name, title: `${eventTitle(row.name, called)}, ${money(row.revenue, site.currency)}`, path: null, source: row.source, amount: row.revenue, currency: site.currency }} singles funnels takes={takes} /></td>}</tr>)}
    </Table>}</Section>}
  </>;
}
