import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AskAdmin } from "@/components/app/ask-admin";
import { MetricBoard, type BoardPoint } from "@/components/arc-pro/analytics/metric-board";
import { QuerySelect, QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LeadActions } from "@/components/app/lead-actions";
import { LeadSetup } from "@/components/app/lead-setup";
import { NothingFits } from "@/components/app/nothing-fits";
import { Pager } from "@/components/app/pager";
import { PlacesCredit } from "@/components/app/places-credit";
import { SourceName } from "@/components/app/source-name";
import { cx, Delta, Download, Page, Section, Stat, Stats, Table, ui, type Head } from "@/components/app/ui";
import { CostsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { askOne } from "@/lib/query/ask.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { an, count, dateTime, money, part, percent, pointLabels } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import type { Tag } from "@/lib/links.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { givenId } from "@/lib/ingest/leads.ts";
import { narrow } from "@/lib/narrow.ts";
import { tagOrigin } from "@/lib/domain/names.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { narrowed, openPage, pageNumber, rangeProps, text, type Query, type Search } from "@/lib/page.ts";
import { isModel, MODELS } from "@/lib/query/attribution-math.ts";
import { isSourceBy, SOURCE_BY } from "@/lib/query/attribution.ts";
import type { Filters } from "@/lib/query/filters.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { readLink } from "@/lib/query/whole-link.ts";
import { leadsEarly } from "@/lib/meanings.ts";
import { hasLeads, LEAD_BY, leadKeys, leadKinds, leadReport, leadRows, type Became, type LeadBy } from "@/lib/query/leads.ts";
import { chartPeriod, type Range } from "@/lib/query/range.ts";
import { asLeft } from "@/lib/remember.ts";
import { headings, inOrder, type Column } from "@/lib/tables/order.ts";

export const metadata: Metadata = { title: "Leads" };
const VIEWS = [{ value: "leads", label: "Leads" }, { value: "setup", label: "Set up" }], PER_PAGE = 25;

export default async function Leads({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const page = await openPage(params, searchParams), { site, member, range, query } = page, any = await hasLeads(site.id), setup = !any || text(query.view) === "setup", origin = await requestOrigin(), { filters, bar } = await narrowed(site, member, query, "money");
  if (!setup) asLeft(page, "leads");
  return <Page title="Leads" lead={any ? "Everyone who raised a hand, and what became of them." : "Somebody who fills in a form, books a demo or taps your phone number is a lead. Mark those places once, and you see which visits bring them and which of them become customers."} actions={setup ? undefined : <><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} /></>}>
    {any && <div className={ui.tableScroll}><QueryTabs name="view" label="View" fallback="leads" value={setup ? "setup" : "leads"} options={VIEWS} /></div>}
    {setup ? <LeadSetup siteId={site.id} origin={origin} from={await tagOrigin(site.id, origin)} noun={site.account_noun} waiting={!any} /> : <><FilterBar {...bar} /><Report site={site} range={range} query={query} filters={filters} editable={can(member.role, "manage")} ask={can(member.role, "erase") ? undefined : <AskAdmin workspace={site.workspace_id} gone />} /></>}
  </Page>;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const days = (value: number) => (value < 1 ? "The same day" : `${Math.round(value)} ${Math.round(value) === 1 ? "day" : "days"}`);

async function Report({ site, range, query, filters, editable, ask }: { site: Site; range: Range; query: Query; filters: Filters; editable: boolean; ask: ReactNode }) {
  const path = `/${site.id}/leads`, noun = site.account_noun, nouns = plural(noun), page = pageNumber(query.p);
  const [kinds, keys, links, has] = await Promise.all([
    leadKinds(site.id), leadKeys(site.id), sql<{ id: string; name: string } & Record<Tag, string | null>>("select id, name, utm_source, utm_medium, utm_campaign, utm_content, utm_term from frondsight.links where site_id = $1", [site.id]),
    askOne(site.id, "select exists (select 1 from frondsight.events where site_id = $1 and revenue is not null) as money, exists (select 1 from frondsight.subscriptions where site_id = $1) as recurring", [site.id]),
  ]);
  const kind = kinds.find(item => item.key === text(query.kind))?.key ?? null, names = Object.fromEntries([...links.map(link => [link.id, link.name]), ...kinds.map(item => [item.key, item.label])]);
  const options = [...Object.entries(SOURCE_BY).map(([value, { label }]) => ({ value, label })), ...Object.entries(LEAD_BY).filter(([value]) => value !== "kind" || (kinds.length > 1 && !kind)).map(([value, label]) => ({ value, label })), ...keys.map(key => ({ value: `prop:${key}`, label: key }))];
  const by = (options.find(option => option.value === text(query.by))?.value ?? "channel") as LeadBy, label = options.find(option => option.value === by)!.label, credited = isSourceBy(by), model = isModel(query.credit) ? query.credit : "first";
  const report = await leadReport(site, range, { by, model, filters, kind }), { totals, previous, ads } = report, paying = has!.money || has!.recurring, write = (value: number) => money(Math.round(value), site.currency);
  const hidden = notSingly(filters), listed = hidden ? [] : await leadRows(site.id, report.listed.slice((page - 1) * PER_PAGE, page * PER_PAGE));

  type Row = (typeof report.rows)[number];
  const people = (key: string, label: string, value: (row: Row) => number): Column<Row> => ({ key, label, cell: row => (value(row) >= .05 ? part(value(row)) : ""), value }), amount = (key: string, label: string, value: (row: Row) => number | null): Column<Row> => ({ key, label, cell: row => { const is = value(row); return is ? write(is) : ""; }, value });
  const won = (row: Row) => (row.leads >= .05 && row.customers >= .05 ? row.customers / row.leads : null), columns: Column<Row>[] = [
    { key: "leads", label: "Leads", cell: row => part(row.leads), value: row => row.leads }, people("accounts", "Signed up", row => row.accounts),
    ...(paying ? [people("customers", "Customers", row => row.customers), { key: "rate", label: "Of the leads", cell: (row: Row) => { const is = won(row); return is === null ? "" : percent(is); }, value: won, of: (row: Row) => row.leads }] : []),
    ...(has!.recurring ? [amount("recurring", "New recurring", row => row.recurring)] : []), ...(has!.money ? [amount("revenue", "Revenue", row => row.revenue)] : []),
    ...(report.rows.some(row => row.cost) ? [amount("cost", "Ad spend", row => row.cost || null), amount("perLead", "Cost per lead", ({ cost, against }) => (cost && against.leads >= .05 ? cost / against.leads : null)), ...(paying ? [amount("perNew", "Cost per customer", ({ cost, against }) => (cost && against.customers >= .05 ? cost / against.customers : null))] : [])] : []),
  ];
  const { rows, sort } = inOrder(report.rows, columns, text(query.sort)), shown = rows.slice(0, 200), head: Head[] = [{ label }, ...headings(columns, sort, "leads", path, query)];
  const into = (value: string) => { const step = isSourceBy(by) ? narrow(by, value, filters, { saved: links, whole: by === "whole_link" ? report.rows.flatMap(row => readLink(row.value) ?? []) : [] }) : by === "kind" ? { kind: value, by: "channel" } : null; return step && withQuery(path, query, { ...step, p: null }); };
  const points: BoardPoint[] = report.points.map(point => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: { leads: point.leads, customers: point.customers }, previous: point.before ? { leads: point.before.leads, customers: point.before.customers } as Record<string, number> : {} }));
  // A row of zeros says less than the sentence about what is in the way.
  const blank = Object.keys(filters).length > 0 && !shown.length && !previous.leads;
  return <>
    {kinds.length > 1 && <div className={ui.picks}><QuerySelect name="kind" label="Kind of lead" fallback="all" value={kind ?? "all"} options={[{ value: "all", label: "All kinds" }, ...kinds.map(item => ({ value: item.key, label: item.label }))]} /></div>}
    {!blank && <><MetricBoard label="Leads over time" metrics={[{ key: "leads", label: "Leads", unit: "count" }, ...(paying ? [{ key: "customers", label: "Became customers", unit: "count" as const }] : [])]} totals={{ leads: totals.leads, customers: totals.customers }} previousTotals={{ leads: previous.leads, customers: previous.customers }} points={points} period={chartPeriod(range, site.timezone)} />
    <Stats>
      <Stat label="Signed up" value={part(totals.accounts)} delta={<Delta range={range} value={totals.accounts} previous={previous.accounts} format={part} />} note={totals.leads ? `${percent(totals.accounts / totals.leads)} of the leads` : undefined} />
      {paying && <Stat label="Leads that became customers" value={totals.leads ? percent(totals.customers / totals.leads) : "None"} delta={totals.leads && previous.leads >= 10 ? <Delta range={range} value={totals.customers / totals.leads} previous={previous.customers / previous.leads} share /> : undefined} note={totals.leads ? `${part(totals.customers)} of ${part(totals.leads)}` : undefined} />}
      {paying && <Stat label="From lead to customer" value={totals.days === null ? "Unknown" : days(totals.days)} note={totals.days === null ? "Nobody has paid yet" : totals.customers >= 3 ? "Half of them took less" : undefined} />}
      {has!.recurring && <Stat label="New recurring" value={write(totals.recurring)} delta={<Delta range={range} value={totals.recurring} previous={previous.recurring} format={write} />} />}
      {has!.money && <Stat label="Revenue from them" value={write(totals.revenue)} delta={<Delta range={range} value={totals.revenue} previous={previous.revenue} format={write} />} />}
      {ads && <Stat label="Cost per lead from ads" value={ads.leads >= .05 ? write(ads.spent / ads.leads) : "No leads"} note={`${write(ads.spent)} for ${part(ads.leads)}`} />}
    </Stats><CostsSince site={site} since={report.costsSince} early={ads?.before && leadsEarly(`${part(ads.before)} ${ads.before === 1 ? "lead" : "leads"}`, ads.before === 1)} /></>}
    <Section title="What became of them" hint={credited ? MODELS[model].hint : undefined} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "leads", view: null, p: null })} />}>
      <div className={ui.picks}><QuerySelect name="by" label="Split by" fallback="channel" value={by} options={options} keep={{ tabs: "leads" }} />{credited && <QuerySelect name="credit" label="Give the credit to" fallback="first" value={model} options={Object.entries(MODELS).map(([value, item]) => ({ value, label: item.label }))} />}</div>
      {!shown.length ? <NothingFits site={site} range={range} query={query} path={path} filters={filters} none="No leads in this period." /> : <Table label={`Leads by ${label.toLowerCase()}`} head={head} names>
        {shown.map(row => <tr key={row.value}><td><SourceName by={by} value={row.value} names={names} href={into(row.value)} /></td>{columns.map(column => <td key={column.label} className={ui.num}>{column.cell(row)}</td>)}</tr>)}
      </Table>}
      {shown.length > 0 && <PlacesCredit by={by} />}
      <p className={ui.hint}>{capital(an(noun))} with several leads counts once, and they share it. Everything is counted up to today, also for a period that has passed.</p>
      {totals.already > 0 && <p className={ui.hint}>{count(totals.already)} {totals.already === 1 ? "lead" : "leads"} came from {nouns} that paid already. They count as leads, and not as new customers.</p>}
      {!paying && <p className={ui.hint}><Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "payments" })}>Connect Stripe or another payment provider</Link>, or <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "database" })}>read your subscriptions from your database</Link>, to see which leads become customers.</p>}
      {rows.length > shown.length && <p className={ui.hint}>The first {shown.length} of {count(rows.length)} are shown. The download has all of them.</p>}
      {report.truncated && <p className={ui.hint}>This period has more leads than one report can follow, so the latest 50,000 are counted.</p>}
    </Section>
    {hidden && report.listed.length > 0 && <Section title="Latest leads"><p className={ui.card}>{hidden}</p></Section>}
    {listed.length > 0 && <Section title="Latest leads" hint="No names, and nothing that somebody wrote in a form." action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "lead_list", view: null, p: null })} />}>
      <Table label="Latest leads" head={[{ label: "When and where" }, { label: "What" }, { label: "From" }, { label: "Status" }, { label: capital(noun) }, ...(editable ? [{ label: "", num: true }] : [])]}>
        {listed.map(lead => <tr key={lead.id}>
          <td><span className={cx(ui.itemText, ui.slim)}><span className={ui.nowrap}>{dateTime(lead.at, site.timezone)}</span>{lead.page && <span className={ui.cellSub}>{lead.page}</span>}</span></td>
          <td><span className={ui.itemText}><span>{names[lead.kindKey] ?? lead.kind}</span><About id={givenId(lead.id)} props={lead.props} /></span></td>
          <td>{lead.channel ? <span className={cx(ui.itemText, ui.slim)}><span>{lead.channel}</span>{(lead.source ?? lead.campaign ?? lead.referrer) && <span className={ui.cellSub}>{[lead.source ?? lead.referrer, lead.campaign].filter(Boolean).join(", ")}</span>}</span> : <span className={ui.muted}>Unknown</span>}</td>
          <td className={ui.nowrap}>{lead.status ?? <span className={ui.muted}>None yet</span>}</td>
          <td><Who site={site} query={query} lead={lead} became={report.became.get(lead.id)} /></td>
          {editable && <td className={ui.num}><LeadActions siteId={site.id} id={lead.id} name={`${names[lead.kindKey] ?? lead.kind}, ${dateTime(lead.at, site.timezone)}`} noun={noun} accountId={lead.accountId} tied={lead.tied} timezone={site.timezone} ask={ask} /></td>}
        </tr>)}
      </Table>
      <Pager page={page} perPage={PER_PAGE} total={report.listed.length} />
      {listed.some(lead => !lead.accountId) && <p className={ui.hint}>Not every lead says by itself which {noun} it became. <Link className={ui.link} href={`${carry(path, query, { view: "setup" })}#trail`}>How to follow a lead to the customer</Link>.</p>}
    </Section>}
  </>;
}

function Who({ site, query, lead, became }: { site: Site; query: Query; lead: { accountId: string | null; accountProps: Record<string, unknown> | null }; became?: Became }) {
  const said = became === "already" ? "Was a customer already" : became ? (became.days < 1 ? "Customer on the same day" : `Customer after ${days(became.days)}`) : null;
  if (!lead.accountId) return <span className={ui.muted}>{said ?? "Not known yet"}</span>;
  return <span className={cx(ui.itemText, ui.slim)}><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(lead.accountId)}`, query)}>{accountName(site, lead.accountId, lead.accountProps)}</Link>{said && <span className={ui.cellSub}>{said}</span>}</span>;
}

/** The start of the id it has in your own system, and what came along. */
function About({ id, props }: { id: string | null | undefined; props: Record<string, unknown> }) {
  const said = [...(id ? [`id ${shortId(id)}`] : []), ...Object.entries(props).map(([key, value]) => `${key}: ${value}`)];
  return said.length > 0 && <span className={ui.cellSub} title={id && shortId(id) !== id ? id : undefined}>{said.join(", ")}</span>;
}
