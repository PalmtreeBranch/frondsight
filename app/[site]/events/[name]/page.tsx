import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { MetricBoard, type BoardMetric } from "@/components/arc-pro/analytics/metric-board";
import { AskAdmin } from "@/components/app/ask-admin";
import { EventActions } from "@/components/app/event-actions";
import lines from "@/components/app/event-lines.module.css";
import { Face } from "@/components/app/face";
import { QuerySelect, RangePicker } from "@/components/app/controls";
import { EventAlert } from "@/components/app/event/alert";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { NothingFits } from "@/components/app/nothing-fits";
import { Part } from "@/components/app/part";
import { PlacesCredit } from "@/components/app/places-credit";
import { cx, Download, Page, Section, Table, ui } from "@/components/app/ui";
import { UnknownAccounts } from "@/components/app/unknown-accounts";
import { VisitsSince } from "@/components/app/visits-since";
import { can } from "@/lib/auth/roles.ts";
import { plural } from "@/lib/core/sites.ts";
import { aimEvent } from "@/lib/aim.ts";
import { nameOfEvent, titles } from "@/lib/event-names.ts";
import { ago, count, dateTime, decimal, duration, money, percent, pointLabels, several } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { deletable } from "@/lib/ingest/remove.ts";
import { ORIGINS } from "@/lib/labels.ts";
import { accountName, shortId } from "@/lib/names.ts";
import { fromAddress, itemTitle, narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { isProvider } from "@/lib/payments/names.ts";
import { propKeys } from "@/lib/query/accounts.ts";
import { eventTitle, humanEvent } from "@/lib/query/conditions.ts";
import { eventAccounts, eventProps, eventReport, everybody, isEventBy, latestEvents, shareOf, silentEvents, splitEvent, splitLabel, splitsOf, whoOf, type EventTotals } from "@/lib/query/events.ts";
import { knownProps } from "@/lib/query/known.ts";
import { HIDDEN } from "@/lib/query/live.ts";
import { aboutMoney, isWord } from "@/lib/query/meaning.ts";
import { chartPeriod, isoDate } from "@/lib/query/range.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { lengthOf, listVisits, toIt } from "@/lib/query/visits.ts";

type Params = Promise<{ site: string; name: string }>;
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { site, name } = await params, asked = fromAddress(name);
  return itemTitle(site, async () => eventTitle(asked, await titles(site)), humanEvent(asked));
}
const PLACE = { ...ORIGINS, browser: "your website", server: "your server", sync: "your database" }, LIST = new Intl.ListFormat("en-GB");
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export default async function EventPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { address, site, member, range, query } = await openPage(params, searchParams), name = fromAddress((await params).name);
  if (name === "$pageview") redirect(carry(`/${site.id}`, query));
  const { filters, bar, any, viewer } = await narrowed(site, member, query, "events"), hidden = notSingly(filters), [report, who, known, theirs, named, names, all] = await Promise.all([eventReport(site, range, name, filters), whoOf(site.id, name), knownProps(site.id, name), propKeys(site.id), nameOfEvent(site.id, name), titles(site.id), everybody(site, range, filters)]);
  if (!report) notFound();
  const { totals, previous, origins } = report, nouns = plural(site.account_noun), path = `/${site.id}/events/${encodeURIComponent(name)}`, human = eventTitle(name, names), now = Date.now(), people = who === "account" ? nouns : "visitors";
  // The ids that a payment company gives are another one each time, and how its visit was found is a note of our own: neither is worth a list.
  const paid = origins.some(isProvider), telling = <P extends { key: string }>(list: P[]) => list.filter(({ key }) => !paid || !HIDDEN.has(key)), props = telling(known);
  // A property that only events of long ago had is not among the known ones, and yet stands in the list of this period.
  const asked = text(query.by), splits = splitsOf({ props: [...new Set([...props.map(prop => prop.key), ...(isEventBy(asked) && asked.startsWith("prop:") ? [asked.slice(5)] : [])])], accountProps: who === "account" ? theirs : [], origins, noun: site.account_noun }), usual = (splits.find(split => !split.value.startsWith("prop:")) ?? splits[0]).value, by = splits.find(split => split.value === asked)?.value ?? usual, whole = text(query.values) === "all";
  const silent = await silentEvents(site, range, filters, name), money$ = (value: number) => money(value, site.currency);
  const part = (share: number | null, of: string) => (share === null ? "" : `, ${percent(share)} ${of}`), fits = any ? " that fit your filters" : "";
  const told = [...(totals.visitors ? [`${several(totals.visitors, "visitor")} did this${part(shareOf(totals.visitors, all.visitors), `of all${fits}`)}.`] : []), ...(totals.accounts ? [`${several(totals.accounts, site.account_noun, nouns)} did this${part(report.activity ? shareOf(totals.accounts, all.accounts) : null, `of the active ones${fits}`)}.`] : [])].join(" ");
  // A word such as "paid" means more than the event of that name, so that one cannot be asked for by what somebody ever did.
  const seen = report.origins.includes("browser") || !totals.count, reaches = !isWord(name) || aboutMoney(name);
  const ways = [
    ...(viewer.visits && site.single_visits && !hidden && (seen || reaches) ? [{ label: "Everybody who did this", href: carry(`/${site.id}/visits`, query, seen ? { event: name } : { reached: name }) }] : []),
    ...(reaches ? [{ label: "Filter by this", href: carry(`/${site.id}`, query, { reached: name }) }] : []),
    ...([["What came before", "end"], ["What came after", "start"]] as const).map(([label, at]) => ({ label, href: carry(`/${site.id}/journeys`, query, { unit: who === "account" ? "account" : null, show: "events", [at]: name }) })),
    ...(can(member.role, "manage") ? [{ label: "Start a funnel here", href: carry(`/${site.id}/funnels/new`, query, { start: name }) }] : []),
  ];
  const metrics: BoardMetric[] = [{ key: "count", label: "Times", unit: "count" }, ...(totals.accounts || previous.accounts ? [{ key: "accounts", label: capital(nouns), unit: "count" } as BoardMetric] : []), ...(totals.visitors || previous.visitors ? [{ key: "visitors", label: "Visitors", unit: "count" } as BoardMetric] : []), ...(totals.revenue || previous.revenue ? [{ key: "revenue", label: "Revenue", unit: "money" } as BoardMetric] : [])];
  const values = (row?: EventTotals): Record<string, number> => ({ count: row?.count ?? 0, accounts: row?.accounts ?? 0, visitors: row?.visitors ?? 0, revenue: row?.revenue ?? 0 });
  const nothing = !totals.count && <NothingFits site={site} range={range} query={query} path={path} filters={filters} of="events" event={name} none="It did not happen in this period. Choose a longer one to see more." silent={silent} />;
  return <Page title={human} back={{ href: carry(`/${site.id}/events`, query), label: "Events" }}
    lead={<span className={ui.row} style={{ gap: 4 }}><span className={ui.code}>{name}</span><CopyButton value={name} label="Copy name" iconOnly variant="plain" /><span>{origins.length > 0 && `Sent from ${LIST.format(origins.map(origin => PLACE[origin]))}. `}Last seen {ago(report.last, now).toLowerCase()}.</span></span>}
    actions={<><FilterButton {...bar} /><RangePicker {...rangeProps(range, site.timezone)} />
      <EventAlert site={site} role={member.role} name={name} query={query} />
      <EventActions siteId={site.id} event={named} ways={ways} manages={can(member.role, "manage")} aimed={aimEvent(site.aim) === name}
        remove={can(member.role, "manage") && deletable(name) && origins.some(origin => origin === "browser" || origin === "server") ? { days: { from: isoDate(range.from, site.timezone), to: isoDate(new Date(range.to.getTime() - 1), site.timezone) }, ask: can(member.role, "delete") ? undefined : <AskAdmin workspace={site.workspace_id} gone /> } : undefined} /></>}>
    {named.note && <p className={lines.told}>{named.note}</p>}
    {named.hidden && <p className={ui.hint}>This event is hidden from lists, menus and charts. It is still counted.</p>}
    <FilterBar {...bar} />
    <VisitsSince site={site} range={range} />
    <UnknownAccounts silent={silent} noun="event" empty={!totals.count} />
    {told && <p className={lines.told}>{told}</p>}
    {any && nothing}
    {!(any && nothing && !previous.count) && <MetricBoard label={human} metrics={metrics} totals={values(totals)} previousTotals={values(previous)} currency={site.currency} period={chartPeriod(range, site.timezone)}
      points={report.points.map((point, i) => ({ ...pointLabels(point.at, range.bucket), day: point.at.slice(0, 10), values: values(point), previous: report.previousPoints[i] ? values(report.previousPoints[i]) : {} }))} />}
    {nothing ? !any && nothing : <Part key={carry(path, query)} address={address} instead={busy => <Section title="In more detail">{busy ? <p className={ui.hint}>{busy}</p> : <div className={ui.card}><Skeleton label="Loading the details" lines={6} /></div>}</Section>}>{async () => {
      const [split, everything, visits, accounts, latest] = await Promise.all([splitEvent(site, range, name, by, who, whole ? 1_000 : 100, filters), eventProps(site, range, name, who, filters), hidden ? null : listVisits(site, viewer, range, { ...filters, event: name }, { limit: 8 }), who === "account" && !hidden ? eventAccounts(site, range, name, 10, filters) : [], hidden ? [] : latestEvents(site, range, name, 20, filters)]), { numbers } = split, amount = (value: number) => decimal(value), came = telling(everything.props);
      return <>
      {came.length > 0 && <Section title="What it came with" hint={everything.more ? `From the latest ${count(everything.read)} events.` : undefined}><div className={lines.props}>{came.map(prop => <section key={prop.key} className={cx(ui.card, lines.prop)} aria-label={prop.key}>
        <header><h3>{prop.key}</h3><Link className={cx(ui.link, ui.small)} href={`${withQuery(path, query, { by: `prop:${prop.key}`, values: null })}#split`} aria-label={`${prop.key} in more detail`}>{prop.values > prop.top.length ? `${count(prop.values)} values` : "Details"}</Link></header>
        <ul>{prop.top.map(({ value, count: times }) => <li key={value}><span title={value ?? undefined}>{value === "" ? "Empty" : value}</span><span>{count(times)}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${(times / everything.read) * 100}%` }} /></span></li>)}</ul>
      </section>)}</div></Section>}
      <Section id="split" title="In more detail" hint={numbers && <>Half of them were {amount(numbers.middle)} or less. The average is {amount(numbers.mean)}, the lowest {amount(numbers.low)}, the highest {amount(numbers.high)}, and together they make {amount(numbers.sum)}.</>} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "event", name, by })} />}>
        <div className={ui.picks}><QuerySelect name="by" label="Split by" fallback={usual} value={by} options={splits} /></div>
        {by === "channel" && who === "account" && <p className={ui.hint}>This is the channel that brought each {site.account_noun}. The visit in which it happened can have another one.</p>}
        <Table label={`Split by ${splits.find(item => item.value === by)!.label}`} head={[{ label: splits.find(item => item.value === by)!.label }, { label: "Share" }, { label: "Times", num: true }, { label: capital(people), num: true }]}>{split.rows.slice(0, whole ? 1_000 : 25).map(row => <tr key={row.value ?? ""}>
          <td>{row.value === null ? <span className={ui.muted}>{splitLabel(by, null)}</span> : splitLabel(by, row.value)}</td>
          <td><span className={ui.share}><span className={ui.track} aria-hidden="true"><i style={{ width: `${(row.count / totals.count) * 100}%` }} /></span>{percent(row.count / totals.count)}</span></td><td className={ui.num}>{count(row.count)}</td><td className={ui.num}>{row.people ? count(row.people) : ""}</td>
        </tr>)}</Table>
        {split.values > 25 && !numbers && <p className={ui.hint}>{whole ? (split.values > 1_000 ? `The 1,000 most common of ${count(split.values)} are shown. The file has ${split.values > 5_000 ? "the first 5,000" : "all of them"}.` : `All ${count(split.values)} are shown.`) : `The 25 most common of ${count(split.values)} are shown.`} <Link className={ui.link} href={withQuery(path, query, { values: whole ? null : "all" })} scroll={false}>{whole ? "Show fewer" : split.values > 1_000 ? "Show 1,000" : "Show all"}</Link></p>}
        <PlacesCredit by={by} />
      </Section>
      {visits?.visits && visits.visits.length > 0 && <Section title="Visits" hint="The latest in which it happened." action={ways[0].label === "Everybody who did this" && <Link className={ui.link} href={carry(`/${site.id}/visits`, query, { event: name })}>All visits with it</Link>}>
        <Table label="Visits in which it happened" head={[{ label: "Visitor" }, { label: "Came from" }, { label: "First page" }, { label: "Time to it", num: true }, { label: "Done at" }, { label: "Length", num: true }]}>{visits.visits.map(visit => { const length = lengthOf(visit, now); return <tr key={visit.id}>
          <td><span className={ui.row} style={{ gap: 10, flexWrap: "nowrap" }}><Face look={visit.look} size={24} /><Link className={ui.rowLink} href={carry(`/${site.id}/visits/${visit.id}`, query)}>{visit.account?.name ?? visit.name}</Link></span></td>
          <td>{visit.source ?? visit.channel}</td><td className={ui.breakAll}>{visit.entry ?? "No page"}</td><td className={ui.num}>{toIt(visit)}</td><td className={ui.nowrap}>{visit.doneAt && dateTime(visit.doneAt, site.timezone)}</td><td className={ui.num}>{length === null ? "Here now" : duration(length)}</td>
        </tr>; })}</Table>
      </Section>}
      <div className={accounts.length ? ui.split : undefined}>
        <Section title="Latest" hint={hidden ? undefined : "As they came in, so you can check that everything arrives."}><div className={ui.card}>{hidden ?? <ul className={ui.timeline}>{latest.map(event => <li key={event.id} className={cx(ui.event, ui.dated)}>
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
