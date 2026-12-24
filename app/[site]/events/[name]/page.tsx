import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { MetricBoard, type BoardMetric } from "@/components/arc-pro/analytics/metric-board";
import { QuerySelect, RangePicker } from "@/components/app/controls";
import { EventAlert } from "@/components/app/event/alert";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { LinkButton } from "@/components/app/link-button";
import { NothingFits } from "@/components/app/nothing-fits";
import { Part } from "@/components/app/part";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Download, Page, Section, Table, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, dateTime, decimal, money, percent, pointLabels } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { ORIGINS } from "@/lib/labels.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { fromAddress, narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { propKeys } from "@/lib/query/accounts.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { eventAccounts, eventReport, latestEvents, silentEvents, splitEvent, splitLabel, splitsOf, whoOf, type EventTotals } from "@/lib/query/events.ts";
import { knownProps } from "@/lib/query/known.ts";
import { chartPeriod } from "@/lib/query/range.ts";
import { notSingly } from "@/lib/query/singly.ts";

type Params = Promise<{ site: string; name: string }>;
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> { return { title: humanEvent((await params).name) }; }
const PLACE = { browser: "your website", server: "your server", sync: "your database", stripe: "Stripe" };
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export default async function EventPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { address, site, member, range, query } = await openPage(params, searchParams), name = fromAddress((await params).name);
  if (name === "$pageview") redirect(carry(`/${site.id}`, query));
  const { filters, bar, any } = await narrowed(site, member, query, "events"), hidden = notSingly(filters), [report, who, props, theirs] = await Promise.all([eventReport(site, range, name, filters), whoOf(site.id, name), knownProps(site.id, name), propKeys(site.id)]);
  if (!report) notFound();
  const { totals, previous, origins } = report, nouns = plural(site.account_noun), path = `/${site.id}/events/${encodeURIComponent(name)}`, human = humanEvent(name), now = Date.now(), people = who === "account" ? nouns : "visitors";
  const splits = splitsOf({ props: props.map(prop => prop.key), accountProps: who === "account" ? theirs : [], origins, noun: site.account_noun }), by = splits.find(split => split.value === text(query.by))?.value ?? splits[0].value;
  const silent = await silentEvents(site, range, filters, name), money$ = (value: number) => money(value, site.currency);
  const metrics: BoardMetric[] = [{ key: "count", label: "Times", unit: "count" }, ...(totals.accounts || previous.accounts ? [{ key: "accounts", label: capital(nouns), unit: "count" } as BoardMetric] : []), ...(totals.visitors || previous.visitors ? [{ key: "visitors", label: "Visitors", unit: "count" } as BoardMetric] : []), ...(totals.revenue || previous.revenue ? [{ key: "revenue", label: "Revenue", unit: "money" } as BoardMetric] : [])];
  const values = (row?: EventTotals): Record<string, number> => ({ count: row?.count ?? 0, accounts: row?.accounts ?? 0, visitors: row?.visitors ?? 0, revenue: row?.revenue ?? 0 });
  const nothing = !totals.count && <NothingFits site={site} range={range} query={query} path={path} filters={filters} of="events" event={name} none="It did not happen in this period. Choose a longer one to see more." silent={silent} />;
  return <Page title={human} back={{ href: carry(`/${site.id}/events`, query), label: "Events" }}
    lead={<span className={ui.row} style={{ gap: 4 }}><span className={ui.code}>{name}</span><CopyButton value={name} label="Copy name" iconOnly variant="plain" /><span>{origins.length > 0 && `Sent from ${origins.map(origin => PLACE[origin]).join(" and ")}. `}Last seen {ago(report.last, now).toLowerCase()}.</span></span>}
    actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} />
      <LinkButton variant="secondary" href={carry(`/${site.id}/journeys`, query, { unit: who === "account" ? "account" : null, show: "events", start: name })}>See what follows</LinkButton>
      {can(member.role, "manage") && <LinkButton variant="secondary" href={carry(`/${site.id}/funnels/new`, query, { start: name })}>Make a funnel</LinkButton>}
      <EventAlert site={site} role={member.role} name={name} query={query} /></>}>
    <FilterBar {...bar} />
    <UnknownAccounts silent={silent} noun="event" empty={!totals.count} />
    {any && nothing}
    {!(any && nothing && !previous.count) && <MetricBoard label={human} metrics={metrics} totals={values(totals)} previousTotals={values(previous)} currency={site.currency} period={chartPeriod(range, site.timezone)}
      points={report.points.map((point, i) => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: values(point), previous: report.previousPoints[i] ? values(report.previousPoints[i]) : {} }))} />}
    {nothing ? !any && nothing : <Part key={carry(path, query)} address={address} instead={busy => <Section title="In more detail">{busy ? <p className={ui.hint}>{busy}</p> : <div className={ui.card}><Skeleton label="Loading the details" lines={6} /></div>}</Section>}>{async () => {
      const [split, accounts, latest] = await Promise.all([splitEvent(site, range, name, by, who, 100, filters), who === "account" && !hidden ? eventAccounts(site, range, name, 10, filters) : [], hidden ? [] : latestEvents(site, range, name, 20, filters)]), { numbers } = split, amount = (value: number) => decimal(value);
      return <>
      <Section title="In more detail" hint={numbers && <>Half of them were {amount(numbers.middle)} or less. The average is {amount(numbers.mean)}, the lowest {amount(numbers.low)}, the highest {amount(numbers.high)}, and together they make {amount(numbers.sum)}.</>} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "event", name, by })} />}>
        <div className={ui.picks}><QuerySelect name="by" label="Split by" fallback={splits[0].value} value={by} options={splits} /></div>
        {by === "channel" && who === "account" && <p className={ui.hint}>This is the channel that brought each {site.account_noun}. The visit in which it happened can have another one.</p>}
        <Table label={`Split by ${splits.find(item => item.value === by)!.label}`} head={[{ label: splits.find(item => item.value === by)!.label }, { label: "Share" }, { label: "Times", num: true }, { label: capital(people), num: true }]}>{split.rows.slice(0, 25).map(row => <tr key={row.value ?? ""}>
          <td>{row.value === null ? <span className={ui.muted}>{splitLabel(by, null)}</span> : splitLabel(by, row.value)}</td>
          <td><span className={ui.share}><span className={ui.track} aria-hidden="true"><i style={{ width: `${(row.count / totals.count) * 100}%` }} /></span>{percent(row.count / totals.count)}</span></td><td className={ui.num}>{count(row.count)}</td><td className={ui.num}>{row.people ? count(row.people) : ""}</td>
        </tr>)}</Table>
        {split.values > 25 && !numbers && <p className={ui.hint}>The 25 most common of {count(split.values)} are shown. The file has {split.values > 5000 ? "the first 5,000" : "all of them"}.</p>}
        <PlacesCredit by={by} />
      </Section>
      <div className={accounts.length ? ui.split : undefined}>
        <Section title="Latest" hint={hidden ? undefined : "As they came in, so you can check that everything arrives."} action={!hidden && site.single_visits && <LinkButton variant="secondary" href={carry(`/${site.id}/visits`, query, origins.includes("browser") ? { event: name } : { reached: name })}>{origins.includes("browser") ? "Every visit with it" : "Visits of everybody who did it"}</LinkButton>}><div className={ui.card}>{hidden ?? <ul className={ui.timeline}>{latest.map(event => <li key={event.id} className={cx(ui.event, ui.dated)}>
          <time dateTime={new Date(event.ts).toISOString()}>{dateTime(event.ts, site.timezone)}</time>
          <div>{event.account_id ? <Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(event.account_id)}`, query)}>{accountName(site, event.account_id, event.account_props)}</Link> : event.session_id && site.single_visits ? <Link className={ui.rowLink} href={carry(`/${site.id}/visits/${event.session_id}`, query)}>Visitor without an account</Link> : event.user_id && site.single_visits ? <Link className={ui.rowLink} href={carry(`/${site.id}/visits`, query, { user: event.user_id, range: "all", from: null, to: null }, "time")}>User {shortId(event.user_id)}</Link> : <span className={ui.muted}>{event.path ? "Visitor without an account" : `No ${site.account_noun} given`}</span>}{event.revenue !== null && event.currency && <> {money(Number(event.revenue), event.currency)}</>}
            {(event.path || Object.keys(event.props).length > 0) && <p className={ui.props}>{event.path && <span>on <b>{event.path}</b></span>}{Object.entries(event.props).map(([key, value]) => <span key={key}>{key} <b>{String(value)}</b></span>)}</p>}</div>
          <span className={cx(ui.muted, ui.small)}>{ORIGINS[event.source as keyof typeof ORIGINS] ?? event.source}</span>
        </li>)}</ul>}</div></Section>
        {accounts.length > 0 && <Section title="Who did it most" hint={totals.accounts > accounts.length ? `The first ${accounts.length} of ${count(totals.accounts)}.` : "Everyone in this period."} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "event_accounts", name, by: null })} />}><div className={ui.card}><ul className={ui.list}>{accounts.map(row => <li key={row.id}>
          <span className={ui.itemText}><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.id)}`, query)}>{accountName(site, row.id, row.props)}</Link><span className={ui.cellSub}>Last {ago(row.last, now).toLowerCase()}{row.revenue ? `, ${money$(row.revenue)}` : ""}</span></span><span>{count(row.count)}</span></li>)}</ul></div></Section>}
      </div>
      </>;
    }}</Part>}
  </Page>;
}
