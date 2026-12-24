import Link from "next/link";
import { Suspense } from "react";
import { MetricBoard } from "@/components/arc-pro/analytics/metric-board";
import { QueryTabs } from "@/components/app/controls";
import { FilterBar } from "@/components/app/filter-bar";
import { cx, Section, Table, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, count, date, money, percent, pointLabels } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { valueLabel } from "@/lib/labels.ts";
import { text, type BarProps, type Query } from "@/lib/page.ts";
import { testsOf, type Filters } from "@/lib/query/filters.ts";
import { chartPeriod, type Range, wholeDays } from "@/lib/query/range.ts";
import { searchState } from "@/lib/search/connection.ts";
import { isSearchProblem, SEARCH_SAID, type SearchWhy } from "@/lib/search/google.ts";
import { isSearchList, SEARCH_LISTS, searchReport, type SearchNumbers, type SearchReport } from "@/lib/search/terms.ts";
import { withRenewals } from "@/lib/query/money.ts";
import { searchWorth, withWorth, type Worth } from "@/lib/search/worth.ts";
import { ConnectSearch, SearchConnection } from "./connect";

const MANY = 50, AGAIN: SearchWhy[] = ["ended", "partly", "stale", "key"];
const METRICS = [
  { key: "clicks", label: "Clicks", unit: "count" as const }, { key: "shown", label: "Times shown", unit: "count" as const },
  { key: "rate", label: "Click rate", unit: "percent" as const, hint: "Clicks, for every hundred times that Google showed the site" }, { key: "position", label: "Position", unit: "number" as const, lowerIsBetter: true, hint: "The average place among the answers. 1 is the first. On a day when Google did not show the site it is 0." },
];
const place = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10), values = (numbers: SearchNumbers) => ({ clicks: numbers.clicks, shown: numbers.shown, rate: numbers.rate ?? 0, position: place(numbers.position) ?? 0 });

/** What people typed at Google, and what it earned. Google is asked when somebody looks, and nothing of it is stored for longer than a day. */
export async function SearchTerms({ site, member, range: asked, query, filters, bar }: { site: Site; member: Insider; range: Range; query: Query; filters: Filters; bar: BarProps }) {
  const state = await searchState(site.id), connects = can(member.role, "share"), why = text(query.search), said = why && Object.hasOwn(SEARCH_SAID, why) ? SEARCH_SAID[why as SearchWhy] : null;
  if (!state.connected) return <>
    <FilterBar {...bar} />
    {said && connects && <Alert tone="warning" title={said} />}
    <Section title="See what people typed at Google" hint="With Google Search Console connected, this page shows the words that brought people, on which place you stand, and an estimate of what each one earned.">
      {connects ? <ConnectSearch siteId={site.id} hosts={site.hostnames} signIn={state.signIn} back={state.returnAddress} hosted={hosted()} /> : <p className={ui.hint}>Search Console is not connected. An editor or an admin can do that here.</p>}
    </Section></>;

  const range = wholeDays(asked, site.timezone), given = text(query.by), by = isSearchList(given) ? given : "query", term = text(query.term)?.slice(0, 2_000) || null;
  let report: SearchReport | undefined, problem: string | null = null;
  try { report = await searchReport(site, range, { by, term, filters }); } catch (error) { if (!isSearchProblem(error)) throw error; problem = error.message; }
  const now = Date.now(), days = report?.days.filter(day => day.clicks !== null) ?? [], many = text(query.all) === "1" ? 1_000 : MANY, props = report && { report, query, path: `/${site.id}/sources`, many, currency: site.currency };
  return <>
    <FilterBar {...bar} besides={testsOf(filters).filter(({ key }) => report?.left.includes(key)).map(({ name, key, segment }) => ({ name, key, segment, why: "Google cannot filter by this." }))} />
    {term && <p><Link className={ui.link} href={withQuery(`/${site.id}/sources`, query, { term: null, by: null })}>Back to all terms</Link> Only people who typed <strong>{term}</strong>.</p>}
    {!connects && (problem ?? state.problem?.text) && <Alert tone="info" title={problem ?? state.problem!.text} />}
    {props && <Section title="From Google's search" hint={[...(range !== asked ? [`Google counts by the day, so this is ${range.label}.`] : []), ...props.report.notes].join(" ") || undefined}>
      {days.length > 0 && <MetricBoard label="From Google's search" metrics={METRICS} totals={values(props.report.total)} previousTotals={props.report.before ? values(props.report.before) : {}} canCompare={false} currency={site.currency} openFrom={null}
        points={days.map(day => ({ ...pointLabels(`${day.day}T00:00`, "day"), day: day.day, values: values({ clicks: day.clicks!, shown: day.shown ?? 0, rate: day.rate, position: day.position }), previous: {} }))}
        period={{ ...chartPeriod(range, site.timezone), bucket: "day", buckets: ["day"], running: false }} />}
      <div className={ui.tableScroll}><QueryTabs name="by" label="List" fallback="query" value={by} options={Object.entries(SEARCH_LISTS).map(([value, { label }]) => ({ value, label }))} /></div>
      {/* Google has to be asked once more for the estimate, and nobody should wait for that to see the list. */}
      {member.role && (by === "query" || by === "page") && !term ? <Suspense fallback={<Rows {...props} />}><Earned {...props} site={site} range={range} filters={filters} /></Suspense> : <Rows {...props} />}
    </Section>}
    {connects && <Section title="Connection">{said && <Alert tone="warning" title={said} />}<SearchConnection siteId={site.id} now={{
      property: state.property?.name ?? null, siteUrl: state.property?.siteUrl ?? null, key: state.address, signIn: state.signIn && state.kind === "person",
      problem: state.problem || problem ? { text: state.problem?.text ?? problem!, link: state.problem?.link ?? null, choose: state.problem?.why === "choose", again: state.problem ? AGAIN.includes(state.problem.why) : false } : null,
      text: `${state.part ? `Only the terms of ${new Intl.ListFormat("en-GB").format(state.part)} are shown here. ` : ""}${state.by ? `Connected by ${state.by.email}${state.kind === "key" ? " with a key. " : ". It ends when they can no longer open this site. "}` : state.kind === "key" ? "Connected with a key. " : ""}${state.okAt ? `Google last answered ${ago(state.okAt, now).toLowerCase()}.` : ""}${state.until ? ` The permission ends on ${date(state.until, site.timezone)}.` : ""}`,
      mine: state.by?.id === member.id, by: state.by?.email ?? null, later: state.later, out: state.doors.api, lets: state.kind === "key" || state.by?.id === member.id,
    }} /></Section>}
  </>;
}

interface Shown { report: SearchReport; query: Query; path: string; many: number; currency: string; worth?: ReturnType<typeof withWorth>; problem?: string | null }
async function Earned({ site, range, filters, ...shown }: Shown & { site: Site; range: Range; filters: Filters }) {
  const worth = await searchWorth(site, range, { filters, renewals: withRenewals(shown.query) }).catch(error => { if (!isSearchProblem(error)) throw error; return null; });
  return <Rows {...shown} worth={worth && !worth.problem ? withWorth(shown.report, worth) : undefined} problem={worth?.problem} />;
}
function Rows({ report, query, path, many, currency, worth, problem }: Shown) {
  const { by } = report, guess = worth?.estimate ? "Estimated " : "", name = (value: string | null) => (value === null ? "Unknown" : by === "query" ? value : valueLabel(by === "page" ? "page" : by, value));
  const open = (value: string | null) => (value === null ? null : by === "query" ? withQuery(path, query, { term: value, by: "page", all: null }) : by === "page" && value.startsWith("/") ? withQuery(path, query, { page: value, by: null, all: null }) : null);
  const cells = (row: SearchNumbers & { before?: SearchNumbers | null }, earned?: Worth | null) => <>
    <td className={ui.num}>{count(row.clicks)}</td><td className={cx(ui.num, ui.muted)}>{row.before ? (row.clicks === row.before.clicks ? "0" : `${row.clicks > row.before.clicks ? "+" : "−"}${count(Math.abs(row.clicks - row.before.clicks))}`) : ""}</td>
    <td className={ui.num}>{count(row.shown)}</td><td className={ui.num}>{row.rate === null ? "" : percent(row.rate, 1)}</td><td className={ui.num}>{place(row.position) ?? ""}</td>
    {worth && <><td className={ui.num}>{earned && earned.customers ? earned.customers.toLocaleString("en", { maximumFractionDigits: 1 }) : ""}</td><td className={ui.num}>{earned && Math.round(earned.revenue) ? money(Math.round(earned.revenue), currency) : ""}</td></>}
  </>;
  const head = [{ label: SEARCH_LISTS[by].label }, { label: "Clicks", num: true }, { label: "Change", num: true }, { label: "Times shown", num: true }, { label: "Click rate", num: true }, { label: "Position", num: true }, ...(worth ? [{ label: `${guess}${guess ? "paying" : "New paying"}`, num: true }, { label: `${guess}${guess ? "revenue" : "Revenue"}`, num: true }] : [])];
  const rows = (worth?.rows ?? report.rows).slice(0, many), line = (value: string | null) => { const href = open(value); return href ? <Link className={ui.rowLink} href={href}>{name(value)}</Link> : name(value); };
  return <>
    {rows.length || report.rest ? <Table label={SEARCH_LISTS[by].label} head={head}>
      {rows.map(row => <tr key={row.value ?? ""}><td className={ui.breakAll}>{line(row.value)}</td>{cells(row, "worth" in row ? (row.worth as Worth | null) : null)}</tr>)}
      {report.rest && <tr><td className={ui.muted}>{SEARCH_LISTS[by].rest}</td>{cells(report.rest, worth?.rest)}</tr>}
    </Table> : <p className={ui.hint}>Nobody clicked on this site in Google's answers in this period.</p>}
    {report.rows.length > rows.length && <p><Link className={ui.link} href={withQuery(path, query, { all: "1" })} scroll={false}>Show all {count(report.rows.length)}</Link></p>}
    {worth?.estimate && <p className={ui.hint}>What visitors from Google brought to a page is shared out over the terms by their clicks there. Google tells nobody who typed what, so this is an estimate.</p>}
    {problem && <p className={ui.hint}>{problem}</p>}
    {report.unclicked.length > 0 && <details><summary className={ui.link}>Shown, but nobody clicked: {count(report.unclicked.length)}</summary><div style={{ marginTop: 12 }}>
      <Table label="Shown, but nobody clicked" head={[{ label: SEARCH_LISTS[by].label }, { label: "Times shown", num: true }, { label: "Position", num: true }]}>{report.unclicked.slice(0, MANY).map(row => <tr key={row.value ?? ""}><td className={ui.breakAll}>{name(row.value)}</td><td className={ui.num}>{count(row.shown)}</td><td className={ui.num}>{place(row.position) ?? ""}</td></tr>)}</Table></div></details>}
  </>;
}
